'use strict';
// Fake Google Sheets API for testing tools/copy-from-sheets.js: serves the books in the test database the way
// the real API answers (effectiveValue / formattedValue / number format types), plus a token endpoint.
process.env.TZ = 'Asia/Manila';
const http = require('http'); const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.SRC_DB || 'postgres://jmti:jmti@localhost/jmti' });
const colNum = s => s.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const pad = n => String(n).padStart(2, '0');
function cell(v, pat) {
  const uf = pat ? { userEnteredFormat: { numberFormat: pat === '@' ? { type: 'TEXT' } : { type: 'DATE_TIME', pattern: pat } } } : {};
  if (v === '' || v === null || v === undefined) return Object.assign({}, uf);
  if (v && typeof v === 'object' && 'd' in v) {
    const d = new Date(v.d), serial = (v.d + 8 * 3600000) / 864e5 + 25569;
    const time = d.getFullYear() === 1899;
    return Object.assign({ effectiveValue: { numberValue: serial }, formattedValue: time ? `${d.getHours()}:${pad(d.getMinutes())}:00` : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:00`, effectiveFormat: { numberFormat: { type: time ? 'TIME' : 'DATE_TIME' } } }, uf);
  }
  if (typeof v === 'number') return Object.assign({ effectiveValue: { numberValue: v }, formattedValue: String(v) }, uf);
  if (typeof v === 'boolean') return Object.assign({ effectiveValue: { boolValue: v }, formattedValue: v ? 'TRUE' : 'FALSE' }, uf);
  return Object.assign({ effectiveValue: { stringValue: String(v) }, formattedValue: String(v) }, uf);
}
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const out = (c, j) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  try {
    if (u.pathname === '/token') return out(200, { access_token: 'fake', expires_in: 3600 });
    const m = u.pathname.match(/^\/v4\/spreadsheets\/([^/]+)(\/values\/(.*))?$/); if (!m) return out(404, { error: 'no' });
    if (m[2]) return out(400, { error: { message: 'Unable to parse range' } });
    const sh = (await pool.query('select * from ss_sheets where ss=$1 order by idx', [m[1]])).rows;
    if (!sh.length) return out(404, { error: 'no book' });
    if (!u.searchParams.get('includeGridData')) return out(200, { properties: { title: sh[0].book_name }, sheets: sh.map(s => ({ properties: { sheetId: Number(s.sheet_id), title: s.name, hidden: s.hidden || undefined, gridProperties: { rowCount: s.max_rows, columnCount: s.max_cols, frozenRowCount: s.frozen || undefined } } })) });
    const rg = u.searchParams.get('ranges').match(/^'(.*)'!([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
    const name = rg[1].replace(/''/g, "'"), r0 = +rg[3], r1 = +rg[5], c1 = colNum(rg[4]);
    const s = sh.find(x => x.name === name);
    const fmt = {}; for (const f of (s.fmt || [])) for (let c = f[1]; c <= (f[3] || s.max_cols); c++) fmt[c] = f[4];
    const rows = (await pool.query('select r, v from ss_rows where ss=$1 and name=$2 and r between $3 and $4 order by r', [m[1], name, r0, r1])).rows;
    const by = new Map(rows.map(x => [x.r, x.v]));
    const last = rows.length ? rows[rows.length - 1].r : 0;
    const rowData = [];
    for (let r = r0; r <= Math.max(last, r0 <= 2 && 2 <= r1 ? 2 : 0); r++) {
      const v = by.get(r) || []; const vals = [];
      for (let c = 1; c <= Math.min(c1, Math.max(v.length, ...Object.keys(fmt).map(Number), 0)); c++) vals.push(cell(v[c - 1], fmt[c]));
      rowData.push(vals.length ? { values: vals } : {});
    }
    out(200, { sheets: [{ data: [{ startRow: r0 - 1, rowData }] }] });
  } catch (e) { console.error(e); out(500, { error: String(e) }); }
}).listen(8099, () => console.log('fake sheets on 8099'));
