'use strict';
// JMTI voice calls (add-on for the JMTI server, MANU 2026-12-27 "audio call for my messaging ... on the new server").
// One-to-one browser-to-browser calls (WebRTC). This file only passes the call messages between the two people
// (signalling): the voice itself goes straight between the two phones/PCs, or through the TURN relay on this
// machine (coturn, deploy/calls-setup.sh) when a mobile network blocks a direct path.
//   GET  /call/events?t=<token>&cid=<page id>   live line to the page (Server-Sent Events)
//   POST /call/send  {t, cid, type, id, to, data}  ring | accept | decline | cancel | hangup | offer | answer | ice
//   GET  /calls.js                                  the page part (app/calls.js), added to the app page
// Every call writes one line into the one-to-one chat ("Missed voice call" / "Voice call · 3:12") through chatSend.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RING_MS = 45000;       // no answer after 45 s = missed
const GRACE_MS = 20000;      // a dropped live line may come back this long before the call ends
const PING_MS = 20000;       // keeps the live line open through Caddy and mobile networks
const AUTH_MS = 60000;       // a checked token is trusted this long before asking Code.gs again

class Calls {
  constructor(rt, cfg) {
    this.rt = rt; this.cfg = cfg;
    this.conns = new Map();      // cid -> {cid, u, n, res, token, gone}
    this.calls = new Map();      // call id -> {id, from, fromName, to, toName, fromCid, toCid, token, ringAt, answerAt, timer}
    this.auths = new Map();      // token -> {s, at}
    this.stats = { calls: 0, answered: 0 };
    this.pusher = null;          // push.js sets this: rings the Android app when it is closed or in the background
    setInterval(() => this.ping(), PING_MS).unref();
  }

  // ---------- helpers ----------
  async who(token) {
    if (!token) throw new Error('AUTH: Please sign in.');
    const c = this.auths.get(token);
    if (c && Date.now() - c.at < AUTH_MS) return c.s;
    const s = await this.rt.call('auth_', [String(token)]);
    const out = { u: String(s.u || '').trim().toLowerCase(), n: String(s.n || s.u || ''), r: s.r };
    this.auths.set(token, { s: out, at: Date.now() });
    if (this.auths.size > 500) { const old = Date.now() - AUTH_MS; for (const [k, v] of this.auths) if (v.at < old) this.auths.delete(k); }
    return out;
  }
  userConns(u) { return [...this.conns.values()].filter(c => c.u === u && !c.gone); }
  callOf(u) { for (const c of this.calls.values()) if (c.from === u || c.to === u) return c; return null; }
  push(cid, type, data) {
    const c = this.conns.get(cid);
    if (!c || c.gone) return false;
    try { c.res.write('data: ' + JSON.stringify(Object.assign({ type }, data || {})) + '\n\n'); return true; } catch (e) { return false; }
  }
  ping() { for (const c of this.conns.values()) if (!c.gone) { try { c.res.write(': ping\n\n'); } catch (e) { } } }

  /** TURN login for the page: short-lived user name + password from the shared secret (coturn use-auth-secret). */
  ice(u) {
    const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
    const secret = process.env.TURN_SECRET || '', host = process.env.TURN_HOST || process.env.DOMAIN || '';
    if (secret && host) {
      const user = Math.floor(Date.now() / 1000 + 12 * 3600) + ':' + u;
      const pass = crypto.createHmac('sha1', secret).update(user).digest('base64');
      list.unshift({ urls: ['stun:' + host + ':3478'] });
      list.push({ urls: ['turn:' + host + ':3478?transport=udp', 'turn:' + host + ':3478?transport=tcp'], username: user, credential: pass });
    }
    return list;
  }

  // ---------- the live line ----------
  async events(req, res, url, send) {
    let s;
    try { s = await this.who(url.searchParams.get('t')); } catch (e) { return send(res, 401, JSON.stringify({ ok: false, error: String(e.message || e) })); }
    const cid = /^[\w-]{6,40}$/.test(url.searchParams.get('cid') || '') ? url.searchParams.get('cid') : crypto.randomUUID();
    const old = this.conns.get(cid);
    if (old && old.u !== s.u) return send(res, 409, JSON.stringify({ ok: false, error: 'bad page id' }));
    if (old) { clearTimeout(old.goneTimer); try { old.res.end(); } catch (e) { } }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no', 'Access-Control-Allow-Origin': '*' });
    req.socket.setKeepAlive(true); req.socket.setTimeout(0);
    const conn = { cid, u: s.u, n: s.n, res, token: url.searchParams.get('t'), gone: false };
    this.conns.set(cid, conn);
    res.write('retry: 3000\n\n');
    this.push(cid, 'hello', { cid, me: s.u, ice: this.ice(s.u) });
    const call = this.callOf(s.u);          // came back during a call or while it rings
    if (call && call.toCid === null && call.to === s.u) this.push(cid, 'ring', { id: call.id, from: call.from, fromName: call.fromName, ice: this.ice(s.u) });
    req.on('close', () => {
      if (this.conns.get(cid) !== conn) return;
      conn.gone = true;
      conn.goneTimer = setTimeout(() => {
        if (this.conns.get(cid) !== conn) return;
        this.conns.delete(cid);
        for (const c of [...this.calls.values()]) {
          if (c.fromCid === cid) this.end(c, 'lost', c.to);
          else if (c.toCid === cid) this.end(c, 'lost', c.from);
          else if (c.toCid === null && c.to === conn.u && !this.userConns(conn.u).length && !(this.pusher && this.pusher.has(conn.u))) this.end(c, 'missed', c.from);   // with the Android app the phone keeps ringing
        }
      }, GRACE_MS);
    });
  }

  // ---------- messages from a page ----------
  async message(q) {
    const s = await this.who(q.t);
    const conn = this.conns.get(String(q.cid || ''));
    if (!conn || conn.u !== s.u) return { ok: false, error: 'Calls are not connected yet. Try again in a few seconds.' };
    const type = String(q.type || '');
    if (type === 'ring') return this.ring(s, conn, q);
    const call = this.calls.get(String(q.id || ''));
    if (!call) return { ok: false, gone: true, error: 'That call has ended.' };
    const isFrom = call.from === s.u && call.fromCid === conn.cid, isTo = call.to === s.u && (call.toCid === conn.cid || call.toCid === null);
    if (!isFrom && !isTo) return { ok: false, error: 'Not your call.' };
    const other = isFrom ? call.toCid : call.fromCid;
    switch (type) {
      case 'accept':
        if (!isTo || call.toCid) return { ok: false, gone: true, error: 'The call was picked up on another device or has ended.' };
        call.toCid = conn.cid; call.answerAt = Date.now(); clearTimeout(call.timer); this.stats.answered++;
        this.push(call.fromCid, 'accept', { id: call.id });
        this.userConns(call.to).forEach(c => { if (c.cid !== conn.cid) this.push(c.cid, 'taken', { id: call.id }); });
        if (this.pusher) this.pusher.callOver(call, 'taken').catch(() => {});   // stop the ringing notification on the person's phones
        return { ok: true };
      case 'decline':
        if (!isTo) return { ok: false };
        this.end(call, 'declined', call.from); return { ok: true };
      case 'cancel': case 'hangup':
        this.end(call, call.answerAt ? 'ended' : (isFrom ? 'missed' : 'declined'), isFrom ? call.to : call.from); return { ok: true };
      case 'offer': case 'answer': case 'ice': case 'media':
        if (!call.answerAt || !other) return { ok: false, error: 'Not answered yet.' };
        this.push(other, type, { id: call.id, data: q.data });
        return { ok: true };
      default: return { ok: false, error: 'Unknown call message.' };
    }
  }

  async ring(s, conn, q) {
    const to = String(q.to || '').trim().toLowerCase();
    try { await this.rt.call('chatTarget_', [{ u: s.u, n: s.n, r: s.r }, s.u, to]); } catch (e) { return { ok: false, error: String(e.message || e) }; }
    if (!to || to.charAt(0) === '#') return { ok: false, error: 'Calls are for one person at a time.' };
    if (this.callOf(s.u)) return { ok: false, error: 'You are already in a call.' };
    const toName = this.userConns(to)[0] ? this.userConns(to)[0].n : to.toUpperCase();
    const id = crypto.randomUUID();
    const call = { id, from: s.u, fromName: s.n, to, toName, fromCid: conn.cid, toCid: null, token: conn.token, ringAt: Date.now(), answerAt: 0, timer: null };
    this.stats.calls++;
    if (this.callOf(to)) { this.log(call, 'busy'); return { ok: false, why: 'busy', error: toName + ' is in another call.' }; }
    const targets = this.userConns(to), phone = !!(this.pusher && this.pusher.has(to));
    // nobody has the app open: with the Android app the phone still rings (push), and the call goes on when it opens
    if (!targets.length && !phone) { this.log(call, 'missed'); return { ok: false, why: 'offline', error: toName + ' does not have the app open right now. A missed call note was left in your chat.' }; }
    this.calls.set(id, call);
    targets.forEach(c => this.push(c.cid, 'ring', { id, from: s.u, fromName: s.n, ice: this.ice(to) }));
    if (phone) this.pusher.ring(call).catch(() => {});
    call.timer = setTimeout(() => this.end(call, 'missed', null, true), RING_MS);
    return { ok: true, id, toName };
  }

  /** Ends a call, tells the other side and every ringing device, writes the chat line. */
  end(call, why, tell, timeout) {
    if (!this.calls.has(call.id)) return;
    this.calls.delete(call.id); clearTimeout(call.timer);
    const sec = call.answerAt ? Math.round((Date.now() - call.answerAt) / 1000) : 0;
    const msg = { id: call.id, why, sec };
    if (timeout || tell === call.from) this.push(call.fromCid, 'end', msg);
    if (timeout || tell === call.to) { if (call.toCid) this.push(call.toCid, 'end', msg); else this.userConns(call.to).forEach(c => this.push(c.cid, 'end', msg)); }
    if (!call.answerAt && call.toCid === null) this.userConns(call.to).forEach(c => this.push(c.cid, 'end', msg));   // stop other ringing devices
    if (!call.answerAt && this.pusher) this.pusher.callOver(call, why).catch(() => {});                              // and the ringing notification
    this.log(call, call.answerAt ? 'ended' : why, sec);
  }

  log(call, why, sec) {
    const text = why === 'ended' ? '\u{1F4DE} Voice call \u00B7 ' + dur(sec) : '\u{1F4DE} Missed voice call';
    this.rt.call('chatSend', [call.token, call.to, text, 'call-' + call.id + '-' + why]).catch(e => console.log(new Date().toISOString(), 'call log', String(e && e.message || e)));
  }

  status() { return { online: new Set([...this.conns.values()].filter(c => !c.gone).map(c => c.u)).size, inCall: this.calls.size, ...this.stats }; }

  /** Serves the call routes; returns false for any other address. */
  async handle(req, res, url, p, send, readBody) {
    if (req.method === 'GET' && p === '/call/events') { await this.events(req, res, url, send); return true; }
    if (req.method === 'POST' && p === '/call/send') {
      let q; try { q = JSON.parse(await readBody(req, 256 * 1024)); } catch (e) { send(res, 400, JSON.stringify({ ok: false, error: 'bad json' })); return true; }
      let out; try { out = await this.message(q || {}); } catch (e) { out = { ok: false, error: String(e && e.message || e) }; }
      send(res, 200, JSON.stringify(out)); return true;
    }
    if (req.method === 'GET' && p === '/calls.js') {
      send(res, 200, fs.readFileSync(path.join(this.cfg.appDir, 'calls.js')), 'text/javascript; charset=utf-8'); return true;
    }
    return false;
  }
}
function dur(sec) { const m = Math.floor(sec / 60), s = sec % 60; return m >= 60 ? Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ':' + String(s).padStart(2, '0') : m + ':' + String(s).padStart(2, '0'); }

module.exports = { Calls };
