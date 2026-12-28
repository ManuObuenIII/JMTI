// node tests/ui.js — opens the app from this server in Chrome, signs in, visits tabs, reports errors + screenshots
const { chromium } = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright');
const base = process.argv[2] || 'http://localhost:8080';
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
  const errs = [];
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 300)); });
  p.on('pageerror', e => errs.push('pageerror: ' + String(e).slice(0, 300)));
  const reqs = [];
  p.on('requestfinished', async r => { if (r.url().endsWith('/exec') && r.method() === 'POST') { try { const j = JSON.parse(r.postData()); const t = r.timing(); reqs.push(j.fn + ' ' + Math.round(t.responseEnd) + 'ms'); } catch (e) { } } });
  const t0 = Date.now();
  await p.goto(base, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: 'shots/signin.png' });
  const u = await p.$('input[autocomplete="username"], #lgUser, input[name="username"]');
  const inputs = await p.$$('#loginForm input');
  if (inputs.length >= 2) { await inputs[0].fill('claudetest'); await inputs[1].fill('Test-1234'); await inputs[1].press('Enter'); }
  else console.log('login form not found');
  const t1 = Date.now();
  await p.waitForSelector('#app:not([hidden])', { timeout: 60000 }).catch(() => console.log('app did not open'));
  console.log('signed in + app shown in', Date.now() - t1, 'ms');
  await p.waitForTimeout(6000);
  await p.screenshot({ path: 'shots/after-login.png' });
  console.log('requests:', reqs.join(', '));
  console.log('errors:', errs.length ? '\n' + errs.join('\n') : 'none');
  await b.close();
})();
