'use strict';
// Fake Google Sheets with writes, for testing tools/writeback.js. Starts from an "old" copy of the test
// database (GENERAL short by 200 rows + junk below, TASKS tab missing, junk column in USERS), then
// GET /dump returns what the old app would read back (numbers in date-formatted cells as dates).
process.env.TZ = 'Asia/Manila';
const http = require('http'); const { Pool } = require('pg');
const pool = new Pool({ connectionString: 'postgres://jmti:jmti@localhost/jmti' });
const colNum = s => s.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const books = {};   // ss -> [{title, sheetId, rows: [[{v,f}]], rowCount, colCount}]
const serial = ms => (ms + 8 * 3600000) / 864e5 + 25569;
async function init() {
  const sh = (await pool.query('select * from ss_sheets order by ss, idx')).rows;
  for (const s of sh) {
    if (s.name === 'TASKS') continue;
    const rows = (await pool.query('select r, v from ss_rows where ss=$1 and name=$2 order by r', [s.ss, s.name])).rows;
    let last = rows.length ? rows[rows.length - 1].r : 0; if (s.name === 'GENERAL') last -= 200;
    const grid = [];
    const textCols = new Set(); for (const f of s.fmt || []) if (f[4] === '@') textCols.add(f[1] - 1);
    for (const x of rows) { if (x.r > last) continue; grid[x.r - 1] = x.v.map((v, c) => {
      const f = textCols.has(c) ? { type: 'TEXT' } : (v && typeof v === 'object' && 'd' in v) ? { type: 'DATE_TIME', pattern: 'm/d/yyyy h:mm:ss' } : null;
      return { v: (v && typeof v === 'object' && 'd' in v) ? serial(v.d) : v, f };
    }); }
    if (s.name === 'GENERAL') for (let i = 0; i < 5; i++) grid[last + 3 + i] = [{ v: 'JUNK' }, { v: 42 }];
    if (s.name === 'USERS') { for (let c = grid[0].length; c < 15; c++) grid[0][c] = { v: '' }; grid[0][15] = { v: 'OLD JUNK COL' }; }
    books[s.ss] = books[s.ss] || [];
    books[s.ss].push({ title: s.name, sheetId: Number(s.sheet_id), rows: grid, rowCount: Math.max(s.max_rows - (s.name === 'GENERAL' ? 300 : 0), grid.length), colCount: Math.max(s.max_cols, 16) });
  }
}
function rng(b, a1) {
  const m = a1.match(/^'(.*)'!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/); const t = b.find(x => x.title === m[1].replace(/''/g, "'"));
  return { t, c0: colNum(m[2]) - 1, r0: (m[3] ? +m[3] : 1) - 1, c1: m[4] ? colNum(m[4]) - 1 : colNum(m[2]) - 1, r1: m[5] ? +m[5] - 1 : 1e9 };
}
http.createServer((req, res) => {
  const bufs = []; req.on('data', c => bufs.push(c)); req.on('end', () => { const body = Buffer.concat(bufs).toString('utf8');
    const u = new URL(req.url, 'http://x'); const out = (c, j) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    try {
      if (u.pathname === '/token') return out(200, { access_token: 'fake', expires_in: 3600 });
      if (u.pathname === '/dump') {   // what Apps Script getValues would see
        const o = {}; for (const ss in books) for (const t of books[ss]) o[ss + '|' + t.title] = t.rows.map(r => (r || []).map(c => {
          if (!c || c.v === '' || c.v === undefined) return '';
          if (typeof c.v === 'number' && c.f && /DATE|TIME/.test(c.f.type || '')) return { d: Math.round((c.v - 25569) * 864e5 - 8 * 3600000) };
          return c.v; }));
        return out(200, o);
      }
      const m = u.pathname.match(/^\/v4\/spreadsheets\/([^/:]+)(?::batchUpdate|\/values:(batchUpdate|batchClear))?$/);
      const b = books[m[1]], j = body ? JSON.parse(body) : {};
      if (req.method === 'GET' && !u.searchParams.get('includeGridData')) return out(200, { sheets: b.map(t => ({ properties: { sheetId: t.sheetId, title: t.title, gridProperties: { rowCount: t.rowCount, columnCount: t.colCount } } })) });
      if (req.method === 'GET') { const r = rng(b, u.searchParams.get('ranges')); const row = r.t.rows[r.r0] || []; return out(200, { sheets: [{ data: [{ rowData: [{ values: row.slice(r.c0, r.c1 + 1).map(c => c && c.f ? { userEnteredFormat: { numberFormat: c.f } } : {}) }] }] }] }); }
      if (u.pathname.endsWith(':batchUpdate') && !m[2]) {
        const replies = [];
        for (const q of j.requests) {
          if (q.addSheet) { const t = { title: q.addSheet.properties.title, sheetId: 900000 + b.length, rows: [], rowCount: q.addSheet.properties.gridProperties.rowCount, colCount: q.addSheet.properties.gridProperties.columnCount }; b.push(t); replies.push({ addSheet: { properties: { sheetId: t.sheetId, title: t.title, gridProperties: { rowCount: t.rowCount, columnCount: t.colCount } } } }); }
          else if (q.appendDimension) { const t = b.find(x => x.sheetId === q.appendDimension.sheetId); if (q.appendDimension.dimension === 'ROWS') t.rowCount += q.appendDimension.length; else t.colCount += q.appendDimension.length; replies.push({}); }
          else if (q.repeatCell) { const g = q.repeatCell.range, t = b.find(x => x.sheetId === g.sheetId); for (let r = g.startRowIndex; r < g.endRowIndex; r++) for (let c = g.startColumnIndex; c < g.endColumnIndex; c++) { t.rows[r] = t.rows[r] || []; t.rows[r][c] = Object.assign({ v: '' }, t.rows[r][c], { f: q.repeatCell.cell.userEnteredFormat.numberFormat }); } replies.push({}); }
          else throw new Error('unknown request ' + Object.keys(q));
        }
        return out(200, { replies });
      }
      if (m[2] === 'batchUpdate') { for (const d of j.data) { const r = rng(b, d.range); if (r.r0 + d.values.length > r.t.rowCount || r.c1 + 1 > r.t.colCount) return out(400, { error: 'exceeds grid ' + d.range }); d.values.forEach((row, i) => { const R = r.t.rows[r.r0 + i] = r.t.rows[r.r0 + i] || []; row.forEach((v, k) => { R[r.c0 + k] = Object.assign({}, R[r.c0 + k], { v }); }); }); } return out(200, {}); }
      if (m[2] === 'batchClear') { for (const a of j.ranges) { const r = rng(b, a); for (let i = r.r0; i < Math.min(r.t.rows.length, r.r1 + 1); i++) { const R = r.t.rows[i]; if (!R) continue; for (let c = r.c0; c <= Math.min(R.length - 1, r.c1); c++) if (R[c]) R[c] = Object.assign({}, R[c], { v: '' }); } } return out(200, {}); }
      out(404, {});
    } catch (e) { console.error(e); out(500, { error: String(e.stack) }); }
  });
}).listen(8098, () => console.log('fake sheets (writes) on 8098'));
init().then(() => console.log('ready'));
