const base = 'http://localhost:8080';
async function call(fn, ...args) { const t0 = Date.now(); const r = await fetch(base + '/exec', { method: 'POST', body: JSON.stringify({ fn, args }) }); const j = await r.json(); console.log((j.ok ? 'ok  ' : 'FAIL') + ' ' + fn.padEnd(16) + String(Date.now() - t0).padStart(6) + 'ms ' + (j.ok ? '' : j.error)); return j.v; }
(async () => {
  const tk = (await call('login', 'claudetest', 'Test-1234', {})).token;
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const lists = await call('getClientLists', tk);
  const dests = Object.keys(lists).slice(0, 3);
  console.log('client list keys', dests, JSON.stringify(lists).slice(0, 300));
  const add = await call('dispatchAddTrip', tk, { date: today, truckNo: '3', customer: 'Coca Cola Canlubang Plant', destination: 'CCBPI | Coca Cola Antipolo Sales Office', status: 'clip board', shipmentNo: '99999901', remarks: 'TEST 1/2' });
  console.log(JSON.stringify(add).slice(0, 800));
  if (!add) return;
  const ref = add.tripId || add.row;
  const p1 = await call('encodeTrip', tk, add.tripId ? { tripId: add.tripId, row: add.row } : add.row, { status: 'Truck In Source', srcArrive: 'DEC 26 - 9:05AM' });
  console.log(JSON.stringify(p1).slice(0, 600));
})();
