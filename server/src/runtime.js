'use strict';
// Loads Code.gs into this Node process with Apps Script services in place.
// Code.gs runs in the main realm (vm.runInThisContext) so Dates made by the shims pass `instanceof Date`.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const zlib = require('zlib');
const { Store } = require('./store');
const G = require('./gas');
const { makeDrive } = require('./drive');

class Runtime {
  constructor(pool, opts) {
    this.pool = pool; this.opts = opts || {};
    this.appDir = this.opts.appDir;            // folder with Code.gs, Index.html, Maint.html
    this.store = new Store(pool);
    this.props = new Map(); this.propsDirty = new Map();
    this.cache = new Map();                    // key -> [value, expiresAt]
    this.triggers = new Map();                 // id -> {id, fn, spec}
    this.triggersDirty = new Set();
    this.cli = false;                          // true while an admin runs a function from the command line
    this.chainP = Promise.resolve();
    this.sheetsApi = new Map();
  }

  async init() {
    await this.store.init();
    const info = await this.store.load();
    const p = await this.pool.query('select k, v from kv_props');
    p.rows.forEach(r => this.props.set(r.k, r.v));
    const t = await this.pool.query('select id, fn, spec, last_run from triggers');
    t.rows.forEach(r => this.triggers.set(r.id, { id: r.id, fn: r.fn, spec: r.spec, lastRun: r.last_run ? r.last_run.getTime() : 0 }));
    this.drive = makeDrive(this);
    await this.drive.init();
    this.install();
    this.loadCode();
    return info;
  }

  loadCode() {
    const file = path.join(this.appDir, 'Code.gs');
    const code = fs.readFileSync(file, 'utf8');
    vm.runInThisContext(code, { filename: 'Code.gs' });
    this.codeVersion = crypto.createHash('md5').update(code).digest('hex').slice(0, 8);
  }

  // ---------------- services ----------------
  install() {
    const rt = this, g = global;
    const books = new Map();
    const openBook = id => {
      let b = books.get(id);
      if (!b) {
        const book = rt.store.book(id);
        if (!book) throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp. (spreadsheet ' + id + ' is not part of this server)');
        b = G.makeSpreadsheet(book); books.set(id, b);
      }
      return b;
    };
    const dv = () => new Proxy({}, { get: (t, k) => k === 'build' ? () => ({}) : function () { return this; } });
    g.SpreadsheetApp = {
      openById: id => openBook(String(id)),
      openByUrl: url => openBook((/\/d\/([\w-]+)/.exec(url) || [])[1]),
      getActive: () => openBook(rt.opts.mainSheetId), getActiveSpreadsheet: () => openBook(rt.opts.mainSheetId),
      flush() {}, getUi() { throw new Error('Cannot call SpreadsheetApp.getUi() from this context.'); },
      newDataValidation: dv, newRichTextValue: dv, newTextStyle: dv, newConditionalFormatRule: dv,
      BorderStyle: {}, WrapStrategy: { WRAP: 'WRAP', CLIP: 'CLIP', OVERFLOW: 'OVERFLOW' }, DataValidationCriteria: {},
      create(name) { const id = 'local-' + crypto.randomUUID(); const { Book } = require('./store'); const b = new Book(rt.store, id, name); rt.store.books.set(id, b); b.addSheet('Sheet1'); return openBook(id); },
    };

    // Cache
    const cache = {
      get(k) { const e = rt.cache.get(String(k)); if (!e) return null; if (e[1] < Date.now()) { rt.cache.delete(String(k)); return null; } return e[0]; },
      getAll(keys) { const o = {}; (keys || []).forEach(k => { const v = cache.get(k); if (v !== null) o[k] = v; }); return o; },
      put(k, v, ttl) { ttl = Math.min(Math.max(Number(ttl) || 600, 1), 21600); rt.cache.set(String(k), [String(v), Date.now() + ttl * 1000]); },
      putAll(obj, ttl) { Object.keys(obj || {}).forEach(k => cache.put(k, obj[k], ttl)); },
      remove(k) { rt.cache.delete(String(k)); },
      removeAll(keys) { (keys || []).forEach(k => rt.cache.delete(String(k))); },
    };
    g.CacheService = { getScriptCache: () => cache, getUserCache: () => cache, getDocumentCache: () => cache };
    setInterval(() => { const now = Date.now(); for (const [k, e] of rt.cache) if (e[1] < now) rt.cache.delete(k); }, 60000).unref();

    // Properties
    const props = {
      getProperty: k => rt.props.has(String(k)) ? rt.props.get(String(k)) : null,
      setProperty(k, v) { k = String(k); v = String(v); rt.props.set(k, v); rt.propsDirty.set(k, v); return props; },
      deleteProperty(k) { k = String(k); rt.props.delete(k); rt.propsDirty.set(k, null); return props; },
      getProperties() { const o = {}; rt.props.forEach((v, k) => { o[k] = v; }); return o; },
      setProperties(obj, delOthers) { if (delOthers) [...rt.props.keys()].forEach(k => { if (!(k in obj)) props.deleteProperty(k); }); Object.keys(obj || {}).forEach(k => props.setProperty(k, obj[k])); return props; },
      deleteAllProperties() { [...rt.props.keys()].forEach(k => props.deleteProperty(k)); return props; },
      getKeys: () => [...rt.props.keys()],
    };
    g.PropertiesService = { getScriptProperties: () => props, getUserProperties: () => props, getDocumentProperties: () => props };

    // Lock: one request runs at a time in this process, so a lock is always free
    const lock = () => { let held = false; return { waitLock() { held = true; }, tryLock() { held = true; return true; }, releaseLock() { held = false; }, hasLock: () => held }; };
    g.LockService = { getScriptLock: lock, getUserLock: lock, getDocumentLock: lock };

    // Utilities
    const algo = { MD2: 'md5', MD5: 'md5', SHA_1: 'sha1', SHA_256: 'sha256', SHA_384: 'sha384', SHA_512: 'sha512' };
    g.Utilities = {
      DigestAlgorithm: { MD2: 'MD2', MD5: 'MD5', SHA_1: 'SHA_1', SHA_256: 'SHA_256', SHA_384: 'SHA_384', SHA_512: 'SHA_512' },
      Charset: { UTF_8: 'UTF-8', US_ASCII: 'US-ASCII' },
      MacAlgorithm: { HMAC_SHA_256: 'sha256', HMAC_SHA_1: 'sha1', HMAC_SHA_512: 'sha512', HMAC_MD5: 'md5' },
      formatDate: (d, tz, f) => G.formatDate(d, tz, f),
      formatString: (f, ...a) => { let i = 0; return String(f).replace(/%[sdif%]/g, m => m === '%%' ? '%' : String(a[i++])); },
      getUuid: () => crypto.randomUUID(),
      base64Encode: (d) => G.toBuf(d).toString('base64'),
      base64EncodeWebSafe: (d) => G.toBuf(d).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64Decode: s => G.toSigned(Buffer.from(String(s), 'base64')),
      base64DecodeWebSafe: s => G.toSigned(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: (data, type, name) => new G.Blob(data === undefined ? Buffer.alloc(0) : G.toBuf(data), type, name),
      computeDigest: (a, v) => G.toSigned(crypto.createHash(algo[a] || 'md5').update(G.toBuf(v)).digest()),
      computeHmacSha256Signature: (v, k) => G.toSigned(crypto.createHmac('sha256', G.toBuf(k)).update(G.toBuf(v)).digest()),
      computeHmacSignature: (a, v, k) => G.toSigned(crypto.createHmac(a, G.toBuf(k)).update(G.toBuf(v)).digest()),
      sleep: ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(Number(ms) || 0, 30000)); },
      gzip: (b, name) => new G.Blob(zlib.gzipSync(G.toBuf(b)), 'application/x-gzip', name || ((b && b.getName && b.getName()) ? b.getName() + '.gz' : 'archive.gz')),
      ungzip: b => new G.Blob(zlib.gunzipSync(G.toBuf(b)), null, null),
      parseCsv: s => String(s).split(/\r?\n/).filter(l => l.length).map(l => l.split(',')),
      jsonStringify: JSON.stringify, jsonParse: JSON.parse,
    };

    // Session / Logger
    const owner = rt.opts.ownerEmail || 'jmagtalastruckinginc@gmail.com';
    g.Session = {
      getActiveUser: () => ({ getEmail: () => rt.cli ? owner : '' }),
      getEffectiveUser: () => ({ getEmail: () => owner }),
      getScriptTimeZone: () => G.TZ, getTemporaryActiveUserKey: () => '',
    };
    g.Logger = { log: (...a) => { if (rt.cli || process.env.LOG_SCRIPT) console.log('[Logger]', ...a.map(x => typeof x === 'string' ? x : JSON.stringify(x))); return g.Logger; } };

    // HtmlService / ContentService
    const html = (content) => { const o = { getContent: () => content, setTitle() { return o; }, addMetaTag() { return o; }, setXFrameOptionsMode() { return o; }, setSandboxMode() { return o; }, setFaviconUrl() { return o; }, append(s) { content += s; return o; }, getTitle: () => '' }; return o; };
    g.HtmlService = {
      createHtmlOutputFromFile: name => html(fs.readFileSync(path.join(rt.appDir, name.endsWith('.html') ? name : name + '.html'), 'utf8')),
      createHtmlOutput: s => html(String(s || '')),
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' }, SandboxMode: { IFRAME: 'IFRAME' },
    };
    g.ContentService = {
      createTextOutput: s => { const o = { content: String(s === undefined ? '' : s), mime: 'text/plain', getContent: () => o.content, setMimeType(m) { o.mime = m; return o; }, setContent(c) { o.content = c; return o; } }; return o; },
      MimeType: { JSON: 'application/json', TEXT: 'text/plain', JAVASCRIPT: 'application/javascript', CSV: 'text/csv', XML: 'application/xml' },
    };

    // UrlFetchApp
    g.UrlFetchApp = {
      fetch: (url, opt) => G.curl(String(url), opt),
      fetchAll: reqs => reqs.map(r => typeof r === 'string' ? G.curl(r, {}) : G.curl(r.url, r)),
      getRequest: (url, opt) => Object.assign({ url }, opt || {}),
    };

    // ScriptApp triggers -> this server's scheduler
    const trigObj = t => ({ getHandlerFunction: () => t.fn, getUniqueId: () => t.id, getTriggerSource: () => 'CLOCK', getEventType: () => 'CLOCK', getTriggerSourceId: () => null, __id: t.id });
    const builder = fn => {
      const spec = { fn };
      const tb = {
        everyMinutes(n) { spec.everyMinutes = n; return tb; }, everyHours(n) { spec.everyHours = n; return tb; }, everyDays(n) { spec.everyDays = n; return tb; },
        everyWeeks(n) { spec.everyWeeks = n; return tb; }, onWeekDay(d) { spec.weekDay = d; return tb; },
        atHour(h) { spec.atHour = h; return tb; }, nearMinute(m) { spec.nearMinute = m; return tb; }, inTimezone(tz) { spec.tz = tz; return tb; },
        after(ms) { spec.at = Date.now() + ms; return tb; }, at(d) { spec.at = d.getTime(); return tb; }, atDate(y, m, d) { spec.at = new Date(y, m - 1, d).getTime(); return tb; },
        create() { const id = 'T' + crypto.randomBytes(8).toString('hex'); const t = { id, fn, spec, lastRun: Date.now() }; rt.triggers.set(id, t); rt.triggersDirty.add(id); return trigObj(t); },
      };
      return { timeBased: () => tb, forSpreadsheet: () => ({ onEdit: () => ({ create: () => trigObj({ id: 'none', fn }) }), onChange: () => ({ create: () => trigObj({ id: 'none', fn }) }), onOpen: () => ({ create: () => trigObj({ id: 'none', fn }) }) }) };
    };
    g.ScriptApp = {
      getProjectTriggers: () => [...rt.triggers.values()].map(trigObj),
      newTrigger: fn => builder(String(fn)),
      deleteTrigger: t => { const id = t && (t.__id || (t.getUniqueId && t.getUniqueId())); if (id && rt.triggers.delete(id)) rt.triggersDirty.add(id); },
      getOAuthToken: () => rt.drive.token(),
      getService: () => ({ getUrl: () => rt.opts.publicUrl || '' }),
      getScriptId: () => 'jmti-node', AuthMode: { FULL: 'FULL', LIMITED: 'LIMITED', NONE: 'NONE' }, EventType: { CLOCK: 'CLOCK' },
      WeekDay: { MONDAY: 'MONDAY', TUESDAY: 'TUESDAY', WEDNESDAY: 'WEDNESDAY', THURSDAY: 'THURSDAY', FRIDAY: 'FRIDAY', SATURDAY: 'SATURDAY', SUNDAY: 'SUNDAY' },
      invalidateAuth() {},
    };

    g.DriveApp = rt.drive.DriveApp;
    g.Maps = rt.makeMaps();
    g.MailApp = { sendEmail() { throw new Error('Email is not set up on this server.'); }, getRemainingDailyQuota: () => 0 };
    g.Browser = { msgBox() {}, Buttons: {} };
  }

  makeMaps() {
    const key = this.opts.mapsKey;
    const need = () => { if (!key) throw new Error('Google Maps is not set up on this server yet (MAPS_API_KEY).'); };
    const qs = o => new URLSearchParams(o).toString();
    return {
      newGeocoder: () => {
        const o = { region: 'ph', language: 'en' };
        const gc = {
          setRegion(r) { o.region = r; return gc; }, setLanguage(l) { o.language = l; return gc; }, setBounds() { return gc; },
          geocode(addr) { need(); const r = G.curl('https://maps.googleapis.com/maps/api/geocode/json?' + qs({ address: addr, region: o.region, language: o.language, key }), { muteHttpExceptions: true }); return JSON.parse(r.getContentText()); },
          reverseGeocode(lat, lng) { need(); const r = G.curl('https://maps.googleapis.com/maps/api/geocode/json?' + qs({ latlng: lat + ',' + lng, key }), { muteHttpExceptions: true }); return JSON.parse(r.getContentText()); },
        };
        return gc;
      },
      newDirectionFinder: () => {
        const o = { mode: 'driving', waypoints: [] };
        const df = {
          setOrigin(x) { o.origin = x; return df; }, setDestination(x) { o.destination = x; return df; }, setMode(m) { o.mode = m; return df; },
          addWaypoint(w) { o.waypoints.push(w); return df; }, setRegion(r) { o.region = r; return df; }, setLanguage(l) { o.language = l; return df; },
          setAvoid(a) { o.avoid = a; return df; }, setDepart() { return df; }, setAlternatives() { return df; },
          getDirections() { need(); const p = { origin: o.origin, destination: o.destination, mode: o.mode, key }; if (o.region) p.region = o.region; if (o.avoid) p.avoid = o.avoid; if (o.waypoints.length) p.waypoints = o.waypoints.join('|'); const r = G.curl('https://maps.googleapis.com/maps/api/directions/json?' + qs(p), { muteHttpExceptions: true }); return JSON.parse(r.getContentText()); },
        };
        return df;
      },
      DirectionFinder: { Mode: { DRIVING: 'driving', WALKING: 'walking' }, Avoid: { TOLLS: 'tolls', HIGHWAYS: 'highways' } },
    };
  }

  // ---------------- running functions ----------------
  /** Runs fn(args) from Code.gs. Calls run one after another; changes are saved before the promise resolves. */
  call(fn, args, opts) {
    const run = async () => {
      const f = global[fn];
      if (typeof f !== 'function') throw new Error('Unknown request: ' + fn);
      let v, err;
      const prevCli = this.cli; this.cli = !!(opts && opts.cli);
      try { v = f.apply(null, args || []); } catch (e) { err = e; } finally { this.cli = prevCli; }
      await this.save();
      if (err) throw err;
      return v;
    };
    const p = this.chainP.then(run, run);
    this.chainP = p.catch(() => {});
    return p;
  }

  /** Saves changed sheet rows, properties and triggers. */
  async save() {
    await this.store.flush();
    if (this.propsDirty.size) {
      const list = [...this.propsDirty]; this.propsDirty.clear();
      for (const [k, v] of list) {
        if (v === null) await this.pool.query('delete from kv_props where k=$1', [k]);
        else await this.pool.query('insert into kv_props (k, v) values ($1,$2) on conflict (k) do update set v=excluded.v', [k, v]);
      }
    }
    if (this.triggersDirty.size) {
      const ids = [...this.triggersDirty]; this.triggersDirty.clear();
      for (const id of ids) {
        const t = this.triggers.get(id);
        if (!t) await this.pool.query('delete from triggers where id=$1', [id]);
        else await this.pool.query('insert into triggers (id, fn, spec, last_run) values ($1,$2,$3,to_timestamp($4/1000.0)) on conflict (id) do update set fn=excluded.fn, spec=excluded.spec, last_run=excluded.last_run', [id, t.fn, JSON.stringify(t.spec), t.lastRun || Date.now()]);
      }
    }
    await this.drive.save();
  }
}

module.exports = { Runtime };
