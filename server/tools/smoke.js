'use strict';
// node tools/smoke.js [base]  — signs in as the test admin and times the main reads
const base = process.argv[2] || 'http://localhost:8080';
async function call(fn, ...args) {
  const t0 = Date.now();
  const r = await fetch(base + '/exec', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ fn, args }) });
  const j = await r.json(); const ms = Date.now() - t0;
  const size = JSON.stringify(j.v || '').length;
  console.log((j.ok ? 'ok  ' : 'FAIL') + ' ' + fn.padEnd(18) + String(ms).padStart(6) + ' ms  server ' + String(j.ms).padStart(5) + ' ms  ' + (j.ok ? size + ' bytes' : j.error));
  return j.v;
}
(async () => {
  const lg = await call('login', 'claudetest', 'Test-1234', { device: 'smoke' });
  const tk = lg.token;
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const d7 = new Date(Date.now() + 8 * 3600e3 - 6 * 864e5).toISOString().slice(0, 10);
  await call('getBootstrap', tk);
  await call('getInitial', tk, d7, today);
  await call('getTripDays', tk, d7, today, {});
  await call('getTrips', tk, d7, today);
  await call('chatList', tk, 0, 0, true, {});
  await call('overdueTrips', tk);
  await call('longWaiting', tk);
  await call('shiftNotes', tk);
  await call('opsFund', tk);
  await call('getPlannedTrips', tk, today);
  await call('irList', tk);
  await call('getClientLists', tk);
  await call('getAssignments', tk);
  await call('leaveList', tk);
  await call('taskList', tk);
  await call('payRates', tk);
  await call('appRules', tk);
  await call('myProfile', tk);
  await call('systemAnalytics', tk);
  await call('getAccountSummary', tk, d7, today);
  await call('idleYesterday', tk);
  await call('reminders', tk);
  await call('listManpower', tk);
  await call('listFleet', tk);
  await call('listUsers', tk);
  await call('fuelMonitor', tk, d7, today);
  await call('acctData', tk);
  await call('ledgerData', tk);
  await call('chargeList', tk);
  await call('whoOnline', tk);
})();
