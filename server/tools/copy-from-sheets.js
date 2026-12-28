'use strict';
// Copies GENERAL DATABASE and the Change Log from Google Sheets into Postgres (run with the server stopped,
// or restart it after). Safe to run again: each run replaces the server copy with what the Sheets hold now.
// Also imports Script Properties from the PROPS EXPORT tab (made by exportProps in Apps Script), skipping
// sign-in sessions and the October sync keys.
//   node tools/copy-from-sheets.js            -> copy everything
//   node tools/copy-from-sheets.js --check    -> only compare row counts and trip totals, change nothing
process.env.TZ = 'Asia/Manila';
const { Pool } = require('pg');
const cfg = require('../src/config');
const { Store } = require('../src/store');
const G = require('../src/gas');

const BOOKS = [
  { key: 'ops', id: cfg.mainSheetId, name: 'GENERAL DATABASE', skip: ['PROPS EXPORT'] },
  { key: 'changelog', id: '1pigBgsuHifwyrFsD5sCCzt1EkMV-UzmLBcX3WdGMhy0', name: 'Change Log', skip: [] },
];
const API = process.env.SHEETS_API || 'https://sheets.googleapis.com';
const TOKEN_URL = process.env.OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const SKIP_PROPS = /^(sess:|OCT_SYNC|OCT_TRIG|OCT_SEEN|BACKUP_FOLDER$)/;

let tok = null, tokExp = 0;
function token(pool) {
  if (tok && Date.now() < tokExp - 60000) return tok;
  const r = G.curl(TOKEN_URL, { method: 'post', payload: { client_id: cfg.googleClientId, client_secret: cfg.googleClientSecret, refresh_token: cfg.googleRefreshToken, grant_type: 'refresh_token' }, muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  if (!j.access_token) throw new Error('Google sign-in failed: ' + r.getContentText());
  tok = j.access_token; tokExp = Date.now() + j.expires_in * 1000; return tok;
}
function get(url) {
  for (let i = 0; i < 5; i++) {
    const r = G.curl(url, { headers: { Authorization: 'Bearer ' + token() }, muteHttpExceptions: true, timeout: 300 });
    if (r.getResponseCode() === 429 || r.getResponseCode() >= 500) { G.curl('https://www.google.com/generate_204', { muteHttpExceptions: true }); require('child_process').execSync('sleep ' + (5 * (i + 1))); continue; }
    if (r.getResponseCode() >= 400) throw new Error('Sheets API ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
    return JSON.parse(r.getContentText());
  }
  throw new Error('Sheets API kept refusing (rate limit)');
}

// same rules as tools/grid2rows.py: a number shown as a date/time is a date
const NUMLIKE = /^[-+]?[\d,]*\.?\d*(E[-+]?\d+)?%?$/;
function conv(c) {
  const ev = c && c.effectiveValue; if (!ev) return '';
  if ('stringValue' in ev) return ev.stringValue;
  if ('boolValue' in ev) return ev.boolValue;
  if ('errorValue' in ev) return c.formattedValue || '#ERROR!';
  const n = ev.numberValue, f = String(c.formattedValue || '').trim();
  const t = (c.effectiveFormat && c.effectiveFormat.numberFormat && c.effectiveFormat.numberFormat.type) || '';
  if (t === 'DATE' || t === 'DATE_TIME' || t === 'TIME' || (f && !NUMLIKE.test(f.replace(/ /g, '')) && (/[\/:]/.test(f) || /[A-Za-z]{3}/.test(f)) && !/^[^\d]*[\d,.]+$/.test(f)))
    return new Date(Math.round((n - 25569) * 86400000) - 8 * 3600000);
  return n;
}

async function copyBook(pool, b, check) {
  const meta = get(`${API}/v4/spreadsheets/${b.id}?fields=properties.title,sheets.properties`);
  const out = [];
  for (const sp of meta.sheets) {
    const p = sp.properties; if (b.skip.includes(p.title)) continue;
    const g = p.gridProperties || {};
    const rows = [];
    const cols = g.columnCount || 26, maxRows = g.rowCount || 1000, step = Math.max(500, Math.floor(150000 / cols));
    let fmtRow = null;
    for (let r0 = 1; r0 <= maxRows; r0 += step) {
      const r1 = Math.min(maxRows, r0 + step - 1);
      const range = encodeURIComponent(`'${p.title.replace(/'/g, "''")}'!A${r0}:${G.colName(cols)}${r1}`);
      const j = get(`${API}/v4/spreadsheets/${b.id}?includeGridData=true&ranges=${range}&fields=sheets.data(startRow,rowData.values(effectiveValue,formattedValue,effectiveFormat.numberFormat.type,userEnteredFormat.numberFormat(type,pattern)))`);
      const blk = j.sheets[0].data[0] || {}; const start = blk.startRow || 0;
      const rd = blk.rowData || [];
      rd.forEach((row, i) => {
        const vals = (row.values || []).map(conv); while (vals.length && vals[vals.length - 1] === '') vals.pop();
        if (vals.length) rows.push([start + i + 1, vals]);
        if (start + i + 1 === 2) fmtRow = row.values || [];
      });
      if (rd.length < r1 - r0 + 1 && r1 < maxRows) { /* trailing empty rows are not sent */ }
      if (!rd.length && r0 > 1) break;
    }
    // column number formats, read from row 2 (first data row): plain text columns keep typed text as text
    const fmt = (fmtRow || []).map((c, i) => {
      const nf = c && c.userEnteredFormat && c.userEnteredFormat.numberFormat; if (!nf) return null;
      const pat = nf.type === 'TEXT' ? '@' : nf.pattern; return pat ? [1, i + 1, null, i + 1, pat] : null;
    }).filter(Boolean);
    out.push({ title: p.title, id: p.sheetId, maxRows, maxCols: cols, frozen: g.frozenRowCount || 0, hidden: !!p.hidden, rows, fmt });
    console.log(b.key, p.title, rows.length, 'rows');
  }
  if (check) return out;
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('delete from ss_rows where ss=$1', [b.id]); await c.query('delete from ss_sheets where ss=$1', [b.id]);
    let idx = 0;
    for (const s of out) {
      await c.query('insert into ss_sheets (ss,name,idx,sheet_id,max_rows,max_cols,frozen,hidden,fmt,book_name) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [b.id, s.title, idx++, s.id, s.maxRows, s.maxCols, s.frozen, s.hidden, JSON.stringify(s.fmt), b.name]);
      for (let i = 0; i < s.rows.length; i += 1000) {
        const part = s.rows.slice(i, i + 1000);
        await c.query('insert into ss_rows (ss,name,r,v) select $1,$2,x.r,x.v from unnest($3::int[],$4::jsonb[]) as x(r,v)', [b.id, s.title, part.map(x => x[0]), part.map(x => JSON.stringify(x[1].map(v => v instanceof Date ? { d: v.getTime() } : v)))]);
      }
    }
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  return out;
}

async function copyProps(pool) {
  let j;
  try { j = get(`${API}/v4/spreadsheets/${cfg.mainSheetId}/values/${encodeURIComponent("'PROPS EXPORT'!A1:B5000")}?valueRenderOption=UNFORMATTED_VALUE`); }
  catch (e) { console.log('no PROPS EXPORT tab: settings not copied (run exportProps in Apps Script first)'); return 0; }
  let n = 0;
  for (const [k, v] of (j.values || [])) {
    if (!k || SKIP_PROPS.test(k)) continue;
    await pool.query('insert into kv_props (k, v) values ($1,$2) on conflict (k) do update set v=excluded.v', [String(k), String(v === undefined ? '' : v)]); n++;
  }
  console.log('settings copied:', n);
  return n;
}

(async () => {
  if (!cfg.googleRefreshToken) throw new Error('Google is not connected (GOOGLE_REFRESH_TOKEN).');
  const check = process.argv.includes('--check');
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  const st = new Store(pool); await st.init();
  // after the switch the server is the live copy: a copy from the old Sheet would wipe newer work
  const live = (await pool.query("select v from kv_props where k='SERVER_LIVE'")).rows[0];
  if (live && !check && !process.argv.includes('--force')) throw new Error('This server went live on ' + live.v + '. Copying from the Sheet would erase newer work. (Use --force only if you are sure.)');
  for (const b of BOOKS) await copyBook(pool, b, check);
  if (!check) await copyProps(pool);
  await pool.end();
  console.log(check ? 'check done' : 'copy done');
})().catch(e => { console.error('COPY FAILED:', e.message); process.exit(1); });
