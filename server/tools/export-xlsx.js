'use strict';
// node tools/export-xlsx.js <spreadsheet id> <out.xlsx> — writes one server spreadsheet (all tabs) as an Excel file
process.env.TZ = 'Asia/Manila';
const ExcelJS = require('exceljs'); const { Pool } = require('pg'); const cfg = require('../src/config'); const { fromJson } = require('../src/values');
(async () => {
  const [id, out] = process.argv.slice(2);
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: out, useStyles: true });
  const sheets = await pool.query('select name from ss_sheets where ss=$1 order by idx', [id]);
  for (const s of sheets.rows) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    const rows = await pool.query('select r, v from ss_rows where ss=$1 and name=$2 order by r', [id, s.name]);
    let last = 0;
    for (const { r, v } of rows.rows) {
      while (last < r - 1) { ws.addRow([]).commit(); last++; }
      const row = ws.addRow(v.map(fromJson).map(x => x === '' ? null : x));
      row.eachCell(c => { if (c.value instanceof Date) { c.numFmt = 'yyyy-mm-dd hh:mm'; c.value = new Date(c.value.getTime() + 8 * 3600e3); } });   // Excel has no time zone: show Manila time
      row.commit(); last = r;
    }
    ws.commit();
  }
  await wb.commit(); await pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
