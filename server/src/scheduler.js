'use strict';
// Runs the time-driven triggers Code.gs creates with ScriptApp.newTrigger (chatAlerts, dailyBackup, vbDaily…).
const { formatDate } = require('./gas');

const TZ = 'Asia/Manila';
const NEVER = new Set(['syncOct20']);   // October sync from GENERAL DATABASE 2.0 must never run on this server

function localParts(ms) { const s = formatDate(new Date(ms), TZ, 'yyyy-MM-dd HH mm u'); const [d, h, m, wd] = s.split(' '); return { d, h: +h, m: +m, wd: +wd }; }

function nextRun(t, now) {
  const s = t.spec, last = t.lastRun || 0;
  if (s.at) return s.at;
  if (s.everyMinutes) return last + s.everyMinutes * 60000;
  if (s.everyHours && s.atHour === undefined) return last + s.everyHours * 3600000;
  if (s.everyDays || s.everyWeeks || s.atHour !== undefined) {
    // first moment after `last` that is at hour atHour (minute nearMinute) Manila time, every N days
    const h = s.atHour || 0, mi = s.nearMinute || 0;
    const step = (s.everyWeeks ? 7 * s.everyWeeks : (s.everyDays || 1));
    const day = new Date(last + 8 * 3600000); day.setUTCHours(0, 0, 0, 0);   // Manila midnight of last run (as UTC fields)
    let cand = day.getTime() - 8 * 3600000 + (h * 60 + mi) * 60000;
    while (cand <= last) cand += 86400000;
    if (step > 1) cand += (step - 1) * 86400000;
    return cand;
  }
  return Infinity;
}

class Scheduler {
  constructor(rt) { this.rt = rt; this.busy = false; }
  start() { this.timer = setInterval(() => this.tick().catch(e => console.error('scheduler', e)), 30000); setTimeout(() => this.tick().catch(() => {}), 5000); }
  async tick() {
    if (this.busy) return; this.busy = true;
    try {
      const now = Date.now();
      for (const t of [...this.rt.triggers.values()]) {
        if (NEVER.has(t.fn)) continue;
        if (!t.lastRun) { t.lastRun = now; this.rt.triggersDirty.add(t.id); continue; }
        if (now < nextRun(t, now)) continue;
        const t0 = Date.now();
        t.lastRun = now; this.rt.triggersDirty.add(t.id);
        if (t.spec.at) { this.rt.triggers.delete(t.id); }
        try { await this.rt.call(t.fn, [{ triggerUid: t.id, authMode: 'FULL' }]); console.log(new Date().toISOString(), 'trigger', t.fn, 'ok', Date.now() - t0, 'ms'); }
        catch (e) { console.log(new Date().toISOString(), 'trigger', t.fn, 'failed:', e && e.message); }
      }
      await this.rt.save();
    } finally { this.busy = false; }
  }
}

module.exports = { Scheduler, nextRun };
