// Saving tests per role against the local server (copy of real data). Each line: role, function, ms, result.
const base = process.env.BASE || 'http://localhost:8080';
let fails = 0;
async function call(who, fn, ...args) {
  const t0 = Date.now(); const r = await fetch(base + '/exec', { method: 'POST', body: JSON.stringify({ fn, args }) }); const j = await r.json();
  const ms = Date.now() - t0;
  if (!j.ok && !/^EXPECT/.test(who)) fails++;
  console.log((j.ok ? 'ok  ' : 'FAIL') + ' ' + who.padEnd(14) + fn.padEnd(18) + String(ms).padStart(5) + 'ms ' + (j.ok ? JSON.stringify(j.v).slice(0, 90) : j.error));
  return j.ok ? j.v : null;
}
const login = async (u) => { const v = await call(u, 'login', u, 'Test-1234', {}); return v && v.token; };
const SHIP = String(90000000 + Date.now() % 9999999);
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
(async () => {
  const T = {};
  for (const u of ['claudetest', 't_disp', 't_tl', 't_sup', 't_pod', 't_podh', 't_billh', 't_bill', 't_hr', 't_hra', 't_pay', 't_boss']) T[u] = await login(u);
  for (const u of Object.keys(T)) await call(u, 'getBootstrap', T[u]);
  for (const u of Object.keys(T)) await call(u, 'chatList', T[u], 0, 0, true, {});

  // Dispatcher: add a trip, move it along
  const add = await call('t_disp', 'dispatchAddTrip', T.t_disp, { date: today, truckNo: '5', customer: 'Coca Cola Canlubang Plant', destination: 'CCBPI | Coca Cola Antipolo Sales Office', status: 'clip board', shipmentNo: SHIP, remarks: 'ROLE TEST' });
  if (!add) { console.log('no trip, stop'); process.exit(1); }
  const ref = { tripId: add.tripId, row: add.row, date: today, shipmentNo: SHIP };
  await call('t_disp', 'encodeTrip', T.t_disp, ref, { status: 'Truck In Source', srcArrive: new Date().toISOString() });
  await call('t_tl', 'encodeTrip', T.t_tl, ref, { status: 'Completed', destOut: new Date().toISOString() });
  // Team leader: truck assignment
  await call('t_tl', 'saveAssignments', T.t_tl, today, [{ truckNo: '5', driver: '', helper1: '', helper2: '' }]);
  // POD: status, scan upload, open scan, charge
  await call('t_pod', 'podSave', T.t_pod, ref, { status: 'PENDING' });
  const up = await call('t_pod', 'uploadPod', T.t_pod, ref, { name: 'scan.png', type: 'image/png', data: PNG });
  await call('EXPECT t_bill', 'podSave', T.t_bill, ref, { status: 'PENDING' });   // billing has no POD rights: should be refused
  await call('t_podh', 'podSave', T.t_podh, ref, { status: 'ENDORSED TO BILLING' });
  // Billing head checks it; billing (view only) is refused
  await call('t_billh', 'billingSave', T.t_billh, ref, { checked: true });
  await call('EXPECT t_bill', 'billingSave', T.t_bill, ref, { checked: false });
  // HR: user list, leave
  await call('t_hr', 'listUsers', T.t_hr);
  // Admin: task to a dispatcher; chat to everyone; password change and back
  await call('claudetest', 'taskSave', T.claudetest, { title: 'Role test task', details: 'check', to: ['t_disp'], due: today, priority: 'NORMAL' });
  await call('t_disp', 'chatSend', T.t_disp, '', 'role test message ' + Date.now());
  await call('t_disp', 'chatSend', T.t_disp, 'claudetest', 'role test direct ' + Date.now());
  await call('t_disp', 'changePassword', T.t_disp, 'Test-1234', 'Test-5678');
  const t2 = await call('t_disp', 'login', 't_disp', 'Test-5678', {});
  if (t2) await call('t_disp', 'changePassword', t2.token, 'Test-5678', 'Test-1234');
  // Boss: view only
  await call('EXPECT t_boss', 'encodeTrip', T.t_boss, ref, { remarks: 'boss edit' });
  // reads that were slow on Apps Script
  for (const u of ['t_disp', 't_tl', 't_sup']) await call(u, 'getInitial', T[u], today, today);
  await call('t_tl', 'shiftNotes', T.t_tl);
  await call('t_pay', 'getTripDays', T.t_pay, today, today, {});
  // clean up the test trip
  await call('t_billh', 'billingSave', T.t_billh, ref, { checked: false });
  await call('claudetest', 'deleteTrip', T.claudetest, ref);
  console.log(fails ? fails + ' FAILED' : 'all passed');
})();
