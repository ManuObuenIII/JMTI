'use strict';
// node tools/drive-backup.js <file>   uploads a database backup to Google Drive (folder JMTI SERVER BACKUPS)
// and removes copies there older than 30 days. Uses the Google sign-in made on /setup.
const fs = require('fs'), path = require('path');
const cfg = require('../src/config');
const FOLDER = 'JMTI SERVER BACKUPS', KEEP_DAYS = 30;
async function token() {
  if (!cfg.googleRefreshToken) throw new Error('Google is not connected (open the setup link)');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: cfg.googleClientId, client_secret: cfg.googleClientSecret, refresh_token: cfg.googleRefreshToken, grant_type: 'refresh_token' }) });
  const j = await r.json(); if (!j.access_token) throw new Error('token: ' + JSON.stringify(j)); return j.access_token;
}
(async () => {
  const file = process.argv[2]; const t = await token(); const H = { Authorization: 'Bearer ' + t };
  const q = async (s) => (await (await fetch('https://www.googleapis.com/drive/v3/files?' + new URLSearchParams({ q: s, fields: 'files(id,name,createdTime)', pageSize: '1000' }), { headers: H })).json()).files || [];
  let folder = (await q(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents`))[0];
  if (!folder) folder = await (await fetch('https://www.googleapis.com/drive/v3/files', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).json();
  const meta = JSON.stringify({ name: path.basename(file), parents: [folder.id] });
  const init = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream' }, body: meta });
  if (!init.ok) throw new Error('upload start ' + init.status + ' ' + await init.text());
  const up = await fetch(init.headers.get('location'), { method: 'PUT', body: fs.readFileSync(file) });
  if (!up.ok) throw new Error('upload ' + up.status + ' ' + await up.text());
  const cut = Date.now() - KEEP_DAYS * 864e5;
  for (const f of await q(`'${folder.id}' in parents and trashed=false and name contains 'jmti-'`)) if (Date.parse(f.createdTime) < cut) await fetch('https://www.googleapis.com/drive/v3/files/' + f.id, { method: 'DELETE', headers: H });
  console.log('uploaded', path.basename(file), 'to', FOLDER);
})().catch(e => { console.error(String(e && e.message || e)); process.exit(1); });
