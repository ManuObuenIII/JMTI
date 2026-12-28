'use strict';
// One-time Google connection for the server (Drive files + Sheets copy): /setup?key=<setup key>.
// MANU pastes the OAuth client id/secret from Google Cloud, signs in as the JMTI Gmail, and the refresh token is
// kept in DATA_DIR/google.json (readable only by the server). The server restarts itself after.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const G = require('./gas');
const SCOPES = ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/spreadsheets', 'openid', 'email'];
const page = (body) => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>JMTI server setup</title>
<style>body{font:16px system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#14213A}input{width:100%;padding:10px;margin:6px 0 14px;font:inherit;box-sizing:border-box}button{padding:10px 18px;font:inherit;background:#0A27B5;color:#fff;border:0;border-radius:8px}code{background:#eef;padding:2px 4px}</style></head><body>${body}</body></html>`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function setupKey(cfg) {
  const f = path.join(cfg.dataDir, 'setup-key');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { const k = crypto.randomBytes(9).toString('base64url'); fs.mkdirSync(cfg.dataDir, { recursive: true }); fs.writeFileSync(f, k, { mode: 0o600 }); return k; }
}

async function handleSetup(req, res, url, cfg, send, readBody) {
  const key = setupKey(cfg);
  const origin = (cfg.publicUrl || ('https://' + req.headers.host)).replace(/\/$/, '');
  const redirect = origin + '/setup/callback';
  const pending = path.join(cfg.dataDir, 'google-pending.json');
  if (url.pathname === '/setup' && req.method === 'GET') {
    if (url.searchParams.get('key') !== key) return send(res, 403, page('<h2>Setup key needed</h2><p>Open the link printed at the end of the install.</p>'), 'text/html');
    const connected = !!cfg.googleRefreshToken;
    return send(res, 200, page(`<h2>Connect Google to the JMTI server</h2>
<p>${connected ? '<b>Google is connected.</b> You can connect again to replace it.' : 'Google is not connected yet.'}</p>
<p>In Google Cloud (project JMTI) open <b>APIs &amp; Services &gt; Credentials</b>, make an <b>OAuth client ID</b> of type <b>Web application</b>, and add this redirect URI:</p>
<p><code>${esc(redirect)}</code></p>
<form method="post" action="/setup?key=${esc(key)}"><label>Client ID<input name="id" required></label><label>Client secret<input name="secret" required></label><button>Next: sign in as jmagtalastruckinginc@gmail.com</button></form>`), 'text/html');
  }
  if (url.pathname === '/setup' && req.method === 'POST') {
    if (url.searchParams.get('key') !== key) return send(res, 403, 'no', 'text/plain');
    const f = new URLSearchParams(await readBody(req, 10000));
    const state = crypto.randomBytes(12).toString('hex');
    fs.writeFileSync(pending, JSON.stringify({ client_id: f.get('id').trim(), client_secret: f.get('secret').trim(), state }), { mode: 0o600 });
    const auth = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: f.get('id').trim(), redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state, login_hint: cfg.ownerEmail });
    return send(res, 302, '', 'text/plain', { Location: auth });
  }
  if (url.pathname === '/setup/callback') {
    let p; try { p = JSON.parse(fs.readFileSync(pending, 'utf8')); } catch (e) { return send(res, 400, page('<p>Start again from the setup link.</p>'), 'text/html'); }
    if (url.searchParams.get('state') !== p.state) return send(res, 400, page('<p>That sign-in did not match. Start again from the setup link.</p>'), 'text/html');
    if (url.searchParams.get('error')) return send(res, 400, page('<p>Google said: ' + esc(url.searchParams.get('error')) + '. Start again.</p>'), 'text/html');
    const r = G.curl('https://oauth2.googleapis.com/token', { method: 'post', payload: { code: url.searchParams.get('code'), client_id: p.client_id, client_secret: p.client_secret, redirect_uri: redirect, grant_type: 'authorization_code' }, muteHttpExceptions: true });
    const j = JSON.parse(r.getContentText() || '{}');
    if (!j.refresh_token) return send(res, 400, page('<p>Google did not give a lasting sign-in (' + esc(j.error_description || j.error || 'no refresh token') + '). Start again.</p>'), 'text/html');
    let email = '';
    try { email = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()).email || ''; } catch (e) { }
    if (email && email.toLowerCase() !== String(cfg.ownerEmail).toLowerCase()) return send(res, 400, page('<p>You signed in as ' + esc(email) + '. Sign in as ' + esc(cfg.ownerEmail) + ' (the account that owns GENERAL DATABASE). Start again.</p>'), 'text/html');
    fs.writeFileSync(path.join(cfg.dataDir, 'google.json'), JSON.stringify({ client_id: p.client_id, client_secret: p.client_secret, refresh_token: j.refresh_token, email, at: new Date().toISOString() }), { mode: 0o600 });
    fs.unlinkSync(pending);
    send(res, 200, page('<h2>Google is connected</h2><p>Signed in as ' + esc(email || cfg.ownerEmail) + '. The server restarts now (about 5 seconds).</p>'), 'text/html');
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), 1500);
    return;
  }
  send(res, 404, 'Not found', 'text/plain');
}
module.exports = { handleSetup, setupKey };
