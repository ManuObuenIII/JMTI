'use strict';
// JMTI push notifications (add-on for the JMTI server, MANU 2026-12-28 "notifications ... even if the app is in
// the background"). Sends Firebase Cloud Messaging (FCM) messages to the JMTI Android app so a phone rings for an
// incoming voice call and shows new chat messages and JMTI ALERTS while the app is closed or the phone is locked.
//   POST /push/register    {t, token}        this phone belongs to the signed-in user (called by calls.js in the app)
//   POST /push/unregister  {token}           sign-out on this phone
//   POST /push/decline     {token, id}       Decline pressed on the ringing notification (the phone's own push token
//                                            proves whose phone it is; it can only decline a call ringing for that user)
// Needs the Firebase service account key at $FIREBASE_KEY (default <data dir>/firebase.json). Without it the
// server works as before and simply sends no pushes.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const short = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; };

class Push {
  constructor(rt, cfg, pool, calls) {
    this.rt = rt; this.cfg = cfg; this.pool = pool; this.calls = calls;
    this.byUser = new Map();     // user -> Set(token)
    this.owner = new Map();      // token -> user
    this.key = null; this.tok = null; this.tokExp = 0;
    this.seen = new Set();       // chat ids already pushed (a resent message is not pushed twice)
    this.stats = { sent: 0, failed: 0 };
  }

  async init() {
    await this.pool.query('create table if not exists push_devices (token text primary key, u text not null, at timestamptz not null default now())');
    const r = await this.pool.query('select token, u from push_devices');
    r.rows.forEach(x => this.add(x.token, x.u));
    this.loadKey();
    this.hookChat();
    if (this.calls) this.calls.pusher = this;
  }
  loadKey() {
    const f = process.env.FIREBASE_KEY || path.join(this.cfg.dataDir, 'firebase.json');
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j.project_id && j.client_email && j.private_key) this.key = j; } catch (e) { this.key = null; }
    return !!this.key;
  }
  add(token, u) { this.drop(token); this.owner.set(token, u); if (!this.byUser.has(u)) this.byUser.set(u, new Set()); this.byUser.get(u).add(token); }
  drop(token) { const u = this.owner.get(token); if (u === undefined) return; this.owner.delete(token); const s = this.byUser.get(u); if (s) { s.delete(token); if (!s.size) this.byUser.delete(u); } }
  has(u) { return !!this.key && this.byUser.has(u); }

  // ---------- Google sign-in for the server (service account -> short-lived access token) ----------
  async access() {
    if (this.tok && Date.now() < this.tokExp - 60000) return this.tok;
    const now = Math.floor(Date.now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64u(JSON.stringify({ iss: this.key.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const sig = b64u(crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(this.key.private_key));
    const r = await fetch(process.env.OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + sig }) });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) throw new Error('Firebase sign-in failed: ' + JSON.stringify(j).slice(0, 200));
    this.tok = j.access_token; this.tokExp = Date.now() + (j.expires_in || 3600) * 1000;
    return this.tok;
  }

  /** Sends one data message to every phone of a user. Data only, high priority: the app draws the notification. */
  async send(u, data, ttlSec) {
    if (!this.has(u)) return 0;
    const d = {}; Object.keys(data).forEach(k => { d[k] = String(data[k] == null ? '' : data[k]); });
    d.api = this.cfg.publicUrl || '';
    let ok = 0, at;
    try { at = await this.access(); } catch (e) { this.stats.failed++; console.log(new Date().toISOString(), 'push', String(e.message || e)); return 0; }
    const url = (process.env.FCM_API || 'https://fcm.googleapis.com') + '/v1/projects/' + this.key.project_id + '/messages:send';
    await Promise.all([...this.byUser.get(u) || []].map(async token => {
      try {
        const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + at, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { token, data: d, android: { priority: 'HIGH', ttl: (ttlSec || 3600) + 's' } } }) });
        if (r.ok) { ok++; this.stats.sent++; return; }
        const t = await r.text();
        this.stats.failed++;
        if (r.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(t)) { this.drop(token); this.pool.query('delete from push_devices where token=$1', [token]).catch(() => {}); }
        else console.log(new Date().toISOString(), 'push', r.status, t.slice(0, 160));
      } catch (e) { this.stats.failed++; }
    }));
    return ok;
  }

  // ---------- chat messages and JMTI ALERTS ----------
  /** Code.gs writes every chat line through chatWrite_ (people) or botPost_ (JMTI ALERTS). Both are wrapped here,
   *  so Code.gs itself is not changed and still runs as it is on Apps Script. */
  hookChat() {
    const me = this, g = global;
    const lex = name => { try { return vm.runInThisContext(name); } catch (e) { return undefined; } };   // const names of Code.gs
    if (typeof g.chatWrite_ === 'function' && !g.chatWrite_.__push) {
      const orig = g.chatWrite_;
      g.chatWrite_ = function (s, meU, to, text, fileRow, ref, extra) {
        const out = orig.apply(this, arguments);
        try { if (out && out.id && !/^call-/.test(String(ref || ''))) me.chat(out, lex); } catch (e) { console.log('push hook', String(e && e.message || e)); }
        return out;
      };
      g.chatWrite_.__push = true;
    }
    if (typeof g.botPost_ === 'function' && !g.botPost_.__push) {
      const orig = g.botPost_;
      g.botPost_ = function (text) {
        const id = orig.apply(this, arguments);
        try { const bot = lex('ALERT_BOT') || { u: 'jmti-alerts', n: 'JMTI ALERTS' }; me.chat({ id, from: bot.u, fromName: bot.n, to: '', text: String(text || ''), alert: true }, lex); } catch (e) { console.log('push hook', String(e && e.message || e)); }
        return id;
      };
      g.botPost_.__push = true;
    }
  }
  /** Who should be told: the one person, the members of the group, or everyone in the team chat. Only people with a phone registered are looked at. */
  chat(m, lex) {
    if (!this.key || !this.byUser.size || this.seen.has(m.id)) return;
    this.seen.add(m.id); if (this.seen.size > 2000) this.seen = new Set([...this.seen].slice(-1000));
    const to = String(m.to || ''), from = String(m.from || '');
    let users = [];
    if (to && to.charAt(0) !== '#') users = [to];
    else {
      const portal = lex('PORTAL_ROLES') || [], groupsFor = lex('chatGroupsFor_'), all = global.readUsers_();
      for (const u of all) {
        if (u.status !== 'ACTIVE' || !this.byUser.has(u.username)) continue;
        if (to) { let gs = []; try { gs = groupsFor(u.role, u.username) || []; } catch (e) { } if (gs.indexOf(to) >= 0) users.push(u.username); }
        else if (portal.indexOf(u.role) < 0) users.push(u.username);
      }
    }
    users = users.filter(u => u !== from && this.byUser.has(u));
    if (!users.length) return;
    const body = m.text ? short(m.text, 180) : (m.file ? (/^image\//.test(m.file.m || '') ? '\u{1F4F7} Photo' : '\u{1F4CE} ' + short(m.file.n || 'File', 80)) : 'New message');
    const data = { type: m.alert ? 'alert' : 'chat', id: m.id, from, title: m.alert ? 'JMTI ALERTS' : (m.fromName || from.toUpperCase()), body, conv: to && to.charAt(0) !== '#' ? from : to, group: to && to.charAt(0) === '#' ? to : '' };
    setImmediate(() => users.forEach(u => this.send(u, data, 24 * 3600).catch(() => {})));
  }

  // ---------- voice calls (called from calls.js on the server) ----------
  ring(call) { return this.send(call.to, { type: 'call', id: call.id, from: call.from, title: call.fromName || call.from.toUpperCase(), body: 'Incoming voice call' }, 45); }
  callOver(call, why) { return this.send(call.to, { type: 'call_end', id: call.id, why: why || '', title: call.fromName || call.from.toUpperCase() }, 60); }

  status() { return { ready: !!this.key, phones: this.owner.size, users: this.byUser.size, ...this.stats }; }

  async handle(req, res, url, p, send, readBody) {
    if (req.method !== 'POST' || !p.startsWith('/push/')) return false;
    let q; try { q = JSON.parse(await readBody(req, 16 * 1024)) || {}; } catch (e) { send(res, 400, JSON.stringify({ ok: false, error: 'bad json' })); return true; }
    const token = String(q.token || '');
    let out = { ok: false, error: 'Unknown request.' };
    try {
      if (p === '/push/register') {
        if (!/^[\w:.\-]{40,4096}$/.test(token)) throw new Error('bad token');
        const s = await this.calls.who(q.t);
        this.add(token, s.u);
        await this.pool.query('insert into push_devices (token, u, at) values ($1,$2,now()) on conflict (token) do update set u=excluded.u, at=now()', [token, s.u]);
        out = { ok: true, ready: !!this.key };
      } else if (p === '/push/unregister') {
        this.drop(token); await this.pool.query('delete from push_devices where token=$1', [token]); out = { ok: true };
      } else if (p === '/push/decline') {
        const u = this.owner.get(token), call = this.calls.calls.get(String(q.id || ''));
        if (u && call && call.to === u && !call.answerAt) { this.calls.end(call, 'declined', call.from); out = { ok: true }; } else out = { ok: false, gone: true };
      }
    } catch (e) { out = { ok: false, error: String(e && e.message || e) }; }
    send(res, 200, JSON.stringify(out)); return true;
  }
}
module.exports = { Push };
