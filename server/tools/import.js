'use strict';
// Loads a copy of the Google Sheets (jsonl files made by grid2rows.py) into Postgres.
// usage: node tools/import.js <dataDir>   (wipes ss_sheets/ss_rows for the books it loads)
process.env.TZ = 'Asia/Manila';
const fs = require('fs'), path = require('path'), { Pool } = require('pg');
const { Store } = require('../src/store');
(async () => {
  const dataDir = process.argv[2] || path.join(__dirname, '..', 'data');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://jmti:jmti@localhost/jmti' });
  const st = new Store(pool); await st.init();
  const man = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json')));
  const textCols = JSON.parse(fs.readFileSync(path.join(dataDir, 'text-cols.json')));
  for (const [key, b] of Object.entries(man)) {
    await pool.query('delete from ss_rows where ss=$1', [b.id]); await pool.query('delete from ss_sheets where ss=$1', [b.id]);
    let idx = 0;
    for (const [name, sid, maxRows, maxCols, frozen] of b.sheets) {
      const fmt = ((textCols[key] || {})[name] || []).map(c => Array.isArray(c) ? [1, c[0], null, c[0], c[1]] : [1, c, null, c, '@']);
      await pool.query('insert into ss_sheets (ss,name,idx,sheet_id,max_rows,max_cols,frozen,hidden,fmt,book_name) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [b.id, name, idx++, sid, maxRows, maxCols, frozen, name === 'USERS', JSON.stringify(fmt), b.name]);
      const f = path.join(dataDir, key, name + '.jsonl');
      if (!fs.existsSync(f)) { console.log(key, name, 'empty'); continue; }
      const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
      for (let i = 0; i < lines.length; i += 1000) {
        const part = lines.slice(i, i + 1000);
        await pool.query('insert into ss_rows (ss,name,r,v) select $1,$2,x.r,x.v from unnest($3::int[],$4::jsonb[]) as x(r,v) on conflict (ss,name,r) do update set v=excluded.v',
          [b.id, name, part.map(p => p[0]), part.map(p => JSON.stringify(p[1]))]);
      }
      console.log(key, name, lines.length);
    }
  }
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
