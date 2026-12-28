// node tests/tabs.js [user] [pass] — signs in, opens every tab, reports page errors and failed server calls per tab
const { chromium } = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright');
const base = process.env.BASE || 'http://localhost:8080';
const [user, pass] = [process.argv[2] || 'claudetest', process.argv[3] || 'Test-1234'];
const TABS = (process.env.TABS || 'home dashboard trips fleet assign dispatcher hardship fuel pod podstats hrstats charges analytics billing clients manpower contacts users accounting payroll ledger tasks driver drivers maintenance').split(' ');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: process.env.PHONE ? 390 : 1500, height: process.env.PHONE ? 844 : 950 } });
  const p = await ctx.newPage();
  let cur = 'signin'; const issues = {}; const add = (m) => { (issues[cur] = issues[cur] || []).push(m); };
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource.*404/.test(m.text())) add('console: ' + m.text().slice(0, 250)); });
  p.on('pageerror', e => add('pageerror: ' + String(e).slice(0, 250)));
  const times = {};
  p.on('response', async r => { if (!r.url().endsWith('/exec') || r.request().method() !== 'POST') return; try { const q = JSON.parse(r.request().postData()); const j = await r.json(); (times[cur] = times[cur] || []).push(q.fn + ':' + j.ms); if (!j.ok) add('server ' + q.fn + ': ' + j.error); } catch (e) { } });
  await p.goto(base); await p.waitForTimeout(1000);
  const inputs = await p.$$('#loginForm input'); await inputs[0].fill(user); await inputs[1].fill(pass); await inputs[1].press('Enter');
  await p.waitForSelector('#app:not([hidden])', { timeout: 60000 });
  await p.waitForTimeout(3000);
  await p.evaluate(() => { document.querySelectorAll('button').forEach(x => { if (/^Skip$/.test(x.textContent.trim())) x.click(); }); });
  for (const t of TABS) {
    cur = t;
    const ok = await p.evaluate(t => { try { if (typeof can === 'function' && !can(t)) return 'no access'; showTab(t); return 'shown'; } catch (e) { return 'ERR ' + e.message; } }, t);
    await p.waitForTimeout(3500);
    if (ok !== 'shown') { console.log(t.padEnd(12), ok); continue; }
    await p.screenshot({ path: 'shots/tab-' + t + (process.env.PHONE ? '-phone' : '') + '.png' });
    console.log(t.padEnd(12), (issues[t] || []).length ? 'ISSUES' : 'ok', (times[t] || []).join(' '));
    (issues[t] || []).forEach(m => console.log('    ', m));
  }
  await b.close();
})();
