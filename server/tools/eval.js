'use strict';
// node tools/eval.js "<js using Code.gs globals>"  — runs a snippet inside the app (testing), saves changes
process.env.TZ = 'Asia/Manila';
const { Pool } = require('pg'); const cfg = require('../src/config'); const { Runtime } = require('../src/runtime');
(async () => {
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  const rt = new Runtime(pool, cfg); await rt.init(); global.__rt = rt;
  global.__snip = new Function(process.argv[2]);
  try { const v = await rt.call('__snip', [], { cli: true }); if (v !== undefined) console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1).slice(0, 6000)); }
  catch (e) { console.log('ERROR', e && e.stack || e); }
  await pool.end();
})();
