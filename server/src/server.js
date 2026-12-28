'use strict';
process.env.TZ = 'Asia/Manila';
// JMTI server: runs Code.gs on Node with Postgres. Answers the same POST {fn, args} requests the Apps Script
// web app answers, so the app page only needs the new address.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Pool } = require('pg');
const cfg = require('./config');
const { Runtime } = require('./runtime');
const { Scheduler } = require('./scheduler');
const { handleSetup, setupKey } = require('./setup');
const { Calls } = require('./calls');   // voice calls add-on
const { Push } = require('./push');     // phone notifications add-on (Android app)

const pool = new Pool({ connectionString: cfg.databaseUrl, max: 5 });
const rt = new Runtime(pool, cfg);
const calls = new Calls(rt, cfg);
const push = new Push(rt, cfg, pool, calls);
const started = Date.now();
const stats = { requests: 0, errors: 0, slow: 0 };

function send(res, code, body, type, extra) {
  const headers = Object.assign({ 'Content-Type': type || 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Cache-Control': 'no-store' }, extra || {});
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const ae = String((res.req && res.req.headers['accept-encoding']) || '');
  if (buf.length > 1024 && /gzip/.test(ae) && !headers['Content-Encoding'] && /json|text|javascript|html/.test(headers['Content-Type'])) { buf = zlib.gzipSync(buf, { level: 5 }); headers['Content-Encoding'] = 'gzip'; }
  headers['Content-Length'] = buf.length;
  res.writeHead(code, headers); res.end(buf);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function api(req, res) {
  const body = await readBody(req, 60 * 1024 * 1024);
  const t0 = Date.now();
  stats.requests++;
  let out;
  try {
    const r = await rt.call('doPost', [{ postData: { contents: body, type: 'text/plain', length: body.length }, parameter: {} }]);
    out = r && typeof r.getContent === 'function' ? r.getContent() : JSON.stringify({ ok: true, v: r });
  } catch (e) {
    stats.errors++;
    out = JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) });
  }
  const ms = Date.now() - t0;
  if (ms > 2000) { stats.slow++; let fn = ''; try { fn = JSON.parse(body).fn; } catch (e) { } console.log(new Date().toISOString(), 'slow', fn, ms + 'ms'); }
  send(res, 200, out);
}

// Owner tools on the server itself (deploy/jmti run ...): only from the machine, with the setup key.
async function adminRun(req, res) {
  const ip = String(req.socket.remoteAddress || '');
  if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(ip) || req.headers['x-forwarded-for'] || req.headers['x-admin-key'] !== setupKey(cfg)) return send(res, 403, JSON.stringify({ ok: false, error: 'forbidden' }));
  let q; try { q = JSON.parse(await readBody(req, 1024 * 1024)); } catch (e) { return send(res, 400, JSON.stringify({ ok: false, error: 'bad json' })); }
  const t0 = Date.now();
  try {
    let v;
    if (q.eval) { global.__adminSnip = new Function(q.eval); v = await rt.call('__adminSnip', [], { cli: true }); }
    else v = await rt.call(q.fn, q.args || [], { cli: true });
    if (v && typeof v.getContent === 'function') v = v.getContent();
    send(res, 200, JSON.stringify({ ok: true, ms: Date.now() - t0, v: v === undefined ? null : v }));
  } catch (e) { send(res, 200, JSON.stringify({ ok: false, ms: Date.now() - t0, error: e && e.stack || String(e) })); }
}

// The app page, served from this server: Index.html's GitHub shim (fetch to doPost) is switched on for this
// address and pointed here, so the page works exactly like the GitHub copy.
let pageCache = null;
function pageHtml() {
  const file = path.join(cfg.appDir, 'Index.html');
  const st = fs.statSync(file);
  if (pageCache && pageCache.m === st.mtimeMs) return pageCache.html;
  let html = fs.readFileSync(file, 'utf8');
  const cond = "if (!/github\\.io$/.test(location.hostname) || (window.google && google.script)) return;";
  if (html.indexOf(cond) < 0) throw new Error('Index.html: GitHub shim line not found');
  html = html.replace(cond, "if (!(/github\\.io$/.test(location.hostname) || window.JMTI_SELF) || (window.google && google.script)) return; if (window.JMTI_SELF) API = location.origin + '/exec';");
  html = html.replace('<base target="_top">\n', '').replace('<title>JMTI Operations</title>', '<title>JMTI Operations</title>\n<script>window.JMTI_SELF = 1;</script>');
  if (fs.existsSync(path.join(cfg.appDir, 'calls.js'))) html = html.replace(/<\/body>(?![\s\S]*<\/body>)/, '<script src="/calls.js?v=' + Math.round(fs.statSync(path.join(cfg.appDir, 'calls.js')).mtimeMs) + '" defer></script>\n</body>');
  pageCache = { m: st.mtimeMs, html };
  return html;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (req.method === 'POST' && (p === '/' || p === '/exec' || p === '/api')) return api(req, res);
  if ((p.startsWith('/call/') || p === '/calls.js') && await calls.handle(req, res, url, p, send, readBody)) return;
  if (p.startsWith('/push/') && await push.handle(req, res, url, p, send, readBody)) return;
  if (p === '/setup' || p.startsWith('/setup/')) return handleSetup(req, res, url, cfg, send, readBody);
  if (req.method === 'POST' && p === '/admin/run') return adminRun(req, res);
  if (req.method === 'GET' && p === '/health') {
    return send(res, 200, JSON.stringify({ ok: true, up: Math.round((Date.now() - started) / 1000), code: rt.codeVersion, drive: rt.drive.mode, triggers: rt.triggers.size, calls: calls.status(), push: push.status(), ...stats, mem: Math.round(process.memoryUsage().rss / 1048576) + 'MB' }));
  }
  if (req.method === 'GET' && p.startsWith('/drive/')) {
    const f = rt.drive.localFile(decodeURIComponent(p.slice(7)));
    if (!f) return send(res, 404, 'Not found', 'text/plain');
    return send(res, 200, fs.readFileSync(f.path), f.meta.mime || 'application/octet-stream', { 'Content-Disposition': 'inline; filename="' + encodeURIComponent(f.meta.name || 'file') + '"' });
  }
  if (req.method === 'GET' && (p === '/' || p === '/exec' || p === '/index.html')) return send(res, 200, pageHtml(), 'text/html; charset=utf-8');
  send(res, 404, 'Not found', 'text/plain');
}

(async () => {
  const t0 = Date.now();
  const info = await rt.init();
  await push.init().catch(e => console.error('push off:', e && e.message || e));
  console.log(new Date().toISOString(), 'loaded', JSON.stringify(info), 'code', rt.codeVersion, 'drive', rt.drive.mode, 'in', Date.now() - t0, 'ms');
  const server = http.createServer((req, res) => { handle(req, res).catch(e => { console.error(e); try { send(res, 500, JSON.stringify({ ok: false, error: String(e && e.message || e) })); } catch (x) { } }); });
  server.keepAliveTimeout = 65000;
  server.listen(cfg.port, () => console.log('listening on', cfg.port, '· setup link: /setup?key=' + setupKey(cfg)));
  if (cfg.runTriggers) new Scheduler(rt).start();
  const stop = async () => { console.log('stopping'); server.close(); try { await rt.chainP; await rt.save(); } catch (e) { console.error(e); } process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
})().catch(e => { console.error(e); process.exit(1); });
