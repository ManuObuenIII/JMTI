'use strict';
// Copies the server's data back into the Google Sheets (GENERAL DATABASE + Change Log), so the old Apps Script
// app can be turned back on with today's data during the 2 weeks after the switch. Run nightly (jmti-writeback
// timer, only when WRITEBACK=1) or by hand: node tools/writeback.js [--dry]
// Writes every tab whole (values only, RAW: numbers stay numbers, text stays text, dates as date serials so the
// Sheet's own date formats show them), then clears what is below the last row. Formulas in the Sheet are not
// kept: the app writes plain values.
process.env.TZ = 'Asia/Manila';
const { Pool } = require('pg');
const cfg = require('../src/config');
const G = require('../src/gas');
const API = process.env.SHEETS_API || 'https://sheets.googleapis.com';
const TOKEN_URL = process.env.OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const CHUNK_CELLS = 200000;

let tok = null, tokExp = 0;
function token() {
  if (tok && Date.now() < tokExp - 60000) return tok;
  const r = G.curl(TOKEN_URL, { method: 'post', payload: { client_id: cfg.googleClientId, client_secret: cfg.googleClientSecret, refresh_token: cfg.googleRefreshToken, grant_type: 'refresh_token' }, muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}'); if (!j.access_token) throw new Error('Google sign-in failed: ' + r.getContentText());
  tok = j.access_token; tokExp = Date.now() + j.expires_in * 1000; return tok;
}
function req(method, url, body) {
  for (let i = 0; i < 6; i++) {
    const r = G.curl(url, { method, contentType: 'application/json', payload: body ? JSON.stringify(body) : undefined, headers: { Authorization: 'Bearer ' + token() }, muteHttpExceptions: true, timeout: 300 });
    const c = r.getResponseCode();
    if (c === 429 || c >= 500) { require('child_process').execSync('sleep ' + (10 * (i + 1))); continue; }
    if (c >= 400) throw new Error('Sheets API ' + c + ': ' + r.getContentText().slice(0, 300));
    return JSON.parse(r.getContentText() || '{}');
  }
  throw new Error('Sheets API kept refusing (rate limit)');
}
const serial = ms => (ms + 8 * 3600000) / 864e5 + 25569;
const cellOut = v => (v && typeof v === 'object' && 'd' in v) ? serial(v.d) : (v === null || v === undefined ? '' : v);
const q = s => `'${s.replace(/'/g, "''")}'`;

async function writeBook(pool, ss, dry) {
  const sheets = (await pool.query('select name, max_cols from ss_sheets where ss=$1 order by idx', [ss])).rows;
  if (!sheets.length) return;
  const meta = req('get', `${API}/v4/spreadsheets/${ss}?fields=sheets.properties`);
  const have = new Map(meta.sheets.map(s => [s.properties.title, s.properties]));
  for (const s of sheets) {
    const rows = (await pool.query('select r, v from ss_rows where ss=$1 and name=$2 order by r', [ss, s.name])).rows;
    const last = rows.length ? rows[rows.length - 1].r : 0;
    const width = Math.max(1, ...rows.map(x => x.v.length));
    let p = have.get(s.name);
    const needR = Math.max(last + 1, 2), needC = Math.max(width, 1);
    if (!dry) {
      const ops = [];
      if (!p) ops.push({ addSheet: { properties: { title: s.name, gridProperties: { rowCount: needR, columnCount: needC } } } });
      else {
        const g = p.gridProperties || {};
        if ((g.rowCount || 0) < needR) ops.push({ appendDimension: { sheetId: p.sheetId, dimension: 'ROWS', length: needR - g.rowCount } });
        if ((g.columnCount || 0) < needC) ops.push({ appendDimension: { sheetId: p.sheetId, dimension: 'COLUMNS', length: needC - g.columnCount } });
      }
      if (ops.length) { const r = req('post', `${API}/v4/spreadsheets/${ss}:batchUpdate`, { requests: ops }); if (!p) p = ((r.replies || [])[0] || {}).addSheet ? r.replies[0].addSheet.properties : null; }
    }
    const by = new Map(rows.map(x => [x.r, x.v]));
    // date columns: rows the server added have no date format in the Sheet yet, so give every row of a date
    // column the format its row 2 has (or a plain date/time one); then the old app reads them back as dates
    if (!dry && last >= 2 && p) {
      const g2 = req('get', `${API}/v4/spreadsheets/${ss}?includeGridData=true&ranges=${encodeURIComponent(q(s.name) + '!A2:' + G.colName(width) + '2')}&fields=sheets.data.rowData.values.userEnteredFormat.numberFormat`);
      const r2 = (((g2.sheets[0].data || [])[0] || {}).rowData || [])[0] || {};
      const f2 = (r2.values || []).map(c => c && c.userEnteredFormat && c.userEnteredFormat.numberFormat);
      const ops = [];
      for (let c = 0; c < width; c++) {
        let dates = 0, other = 0, times = 0, midnight = 0;
        for (const x of rows) { if (x.r < 2) continue; const v = x.v[c]; if (v === '' || v === null || v === undefined) continue; if (v && typeof v === 'object' && 'd' in v) { dates++; const d = new Date(v.d); if (d.getFullYear() < 1901) times++; else if (!d.getHours() && !d.getMinutes()) midnight++; } else other++; }
        if (!dates || other) continue;
        let nf = f2[c];
        if (!nf || !/DATE|TIME/.test(nf.type || '') && !nf.pattern) nf = times === dates ? { type: 'TIME', pattern: 'h:mm am/pm' } : midnight === dates ? { type: 'DATE', pattern: 'm/d/yyyy' } : { type: 'DATE_TIME', pattern: 'm/d/yyyy h:mm' };
        ops.push({ repeatCell: { range: { sheetId: p.sheetId, startRowIndex: 1, endRowIndex: last, startColumnIndex: c, endColumnIndex: c + 1 }, cell: { userEnteredFormat: { numberFormat: nf } }, fields: 'userEnteredFormat.numberFormat' } });
      }
      if (ops.length) req('post', `${API}/v4/spreadsheets/${ss}:batchUpdate`, { requests: ops });
    }
    const step = Math.max(100, Math.floor(CHUNK_CELLS / width));
    let n = 0;
    for (let r0 = 1; r0 <= last; r0 += step) {
      const r1 = Math.min(last, r0 + step - 1), values = [];
      for (let r = r0; r <= r1; r++) { const v = by.get(r) || []; const out = new Array(width); for (let c = 0; c < width; c++) out[c] = cellOut(v[c]); values.push(out); }
      if (!dry) req('post', `${API}/v4/spreadsheets/${ss}/values:batchUpdate`, { valueInputOption: 'RAW', data: [{ range: `${q(s.name)}!A${r0}:${G.colName(width)}${r1}`, majorDimension: 'ROWS', values }] });
      n += values.length;
    }
    // clear what is below the last row and right of the widest row
    const g = (p && p.gridProperties) || {};
    if (!dry) {
      const ranges = [`${q(s.name)}!A${last + 1}:${G.colName(Math.max(width, g.columnCount || width))}`];
      if ((g.columnCount || 0) > width && last) ranges.push(`${q(s.name)}!${G.colName(width + 1)}1:${G.colName(g.columnCount)}${last}`);
      req('post', `${API}/v4/spreadsheets/${ss}/values:batchClear`, { ranges });
    }
    console.log(ss.slice(0, 6), s.name, n, 'rows', width, 'cols');
  }
}

(async () => {
  if (!cfg.googleRefreshToken) throw new Error('Google is not connected.');
  const dry = process.argv.includes('--dry');
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  const books = (await pool.query('select distinct ss from ss_sheets')).rows.map(x => x.ss);
  const t0 = Date.now();
  for (const ss of books) await writeBook(pool, ss, dry);
  await pool.end();
  console.log('writeback done in', Math.round((Date.now() - t0) / 1000), 's');
})().catch(e => { console.error('WRITEBACK FAILED:', e.message); process.exit(1); });
