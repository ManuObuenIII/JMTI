'use strict';
// node tools/run.js <function> [json args...]   runs one Code.gs function as the editor would
process.env.TZ = 'Asia/Manila';
const { Pool } = require('pg'); const cfg = require('../src/config'); const { Runtime } = require('../src/runtime');
(async () => {
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  const rt = new Runtime(pool, cfg); const t0 = Date.now(); const info = await rt.init();
  console.error('loaded', JSON.stringify(info), 'in', Date.now() - t0, 'ms');
  const [fn, ...a] = process.argv.slice(2);
  const t1 = Date.now();
  try { const v = await rt.call(fn, a.map(x => JSON.parse(x)), { cli: true }); console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1).slice(0, 4000)); }
  catch (e) { console.log('ERROR', e && e.stack || e); }
  console.error(fn, Date.now() - t1, 'ms');
  await pool.end();
})();
