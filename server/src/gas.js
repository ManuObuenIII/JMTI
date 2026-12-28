'use strict';
// Apps Script services for Code.gs running in Node. Only what Code.gs uses is here; unknown chainable
// formatting calls (setFontWeight, setBackground…) are accepted and ignored.
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { entered } = require('./values');

const TZ = 'Asia/Manila';

// ---------- A1 notation ----------
function colNum(s) { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function colName(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function parseA1(a1, sheet) {
  a1 = String(a1).replace(/\$/g, '');
  const bang = a1.lastIndexOf('!');
  if (bang >= 0) a1 = a1.slice(bang + 1);
  const parts = a1.split(':');
  const one = p => { const m = /^([A-Za-z]*)(\d*)$/.exec(p); if (!m) throw new Error('Range not found'); return { c: m[1] ? colNum(m[1]) : null, r: m[2] ? +m[2] : null }; };
  const a = one(parts[0]), b = parts[1] !== undefined ? one(parts[1]) : a;
  const r1 = a.r || 1, c1 = a.c || 1;
  const r2 = b.r || (a.r && parts[1] === undefined ? a.r : sheet.maxRows), c2 = b.c || (a.c && parts[1] === undefined ? a.c : sheet.maxCols);
  return [r1, c1, r2 - r1 + 1, c2 - c1 + 1];
}

// ---------- signed byte arrays (Apps Script byte[]) ----------
const toSigned = buf => Array.from(buf, b => (b > 127 ? b - 256 : b));
const toBuf = data => {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (Array.isArray(data) || ArrayBuffer.isView(data)) return Buffer.from(Array.from(data, b => b & 255));
  if (data && data.__blob) return data.__buf;
  return Buffer.from(String(data == null ? '' : data), 'utf8');
};

// ---------- Blob ----------
class Blob {
  constructor(buf, type, name) { this.__blob = true; this.__buf = buf || Buffer.alloc(0); this.__type = type || null; this.__name = name || null; }
  getBytes() { return toSigned(this.__buf); }
  getDataAsString(cs) { return this.__buf.toString(cs && /latin|iso-8859/i.test(cs) ? 'latin1' : 'utf8'); }
  getContentType() { return this.__type; }
  setContentType(t) { this.__type = t; return this; }
  getName() { return this.__name; }
  setName(n) { this.__name = n; return this; }
  setDataFromString(s) { this.__buf = Buffer.from(String(s), 'utf8'); return this; }
  setBytes(b) { this.__buf = toBuf(b); return this; }
  copyBlob() { return new Blob(Buffer.from(this.__buf), this.__type, this.__name); }
  getBlob() { return this; }
  getAs(t) { return new Blob(this.__buf, t, this.__name); }
  isGoogleType() { return false; }
}

// ---------- Utilities.formatDate (Java SimpleDateFormat) ----------
const DFMT = {};
function zoned(date, tz) {
  tz = tz || TZ;
  let f = DFMT[tz];
  if (!f) {
    let zone = tz;
    const m = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(tz);
    if (m) zone = 'Etc/GMT' + (m[1] === '+' ? '-' : '+') + (+m[2]);   // Etc/GMT sign is reversed
    if (tz === 'GMT' || tz === 'UTC') zone = 'UTC';
    f = DFMT[tz] = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
  }
  const p = {}; for (const x of f.formatToParts(date)) p[x.type] = x.value;
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute, s = +p.second;
  const off = Math.round((Date.UTC(y, mo - 1, d, h, mi, s) - Math.floor(date.getTime() / 1000) * 1000) / 60000);
  return { y, mo, d, h, mi, s, ms: date.getTime() % 1000 < 0 ? 1000 + date.getTime() % 1000 : date.getTime() % 1000, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), off };
}
const MON_L = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_L = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function formatDate(date, tz, fmt) {
  if (!(date instanceof Date)) { if (date && typeof date.getTime === 'function') date = new Date(date.getTime()); else throw new Error('Cannot call Utilities.formatDate with a non-date'); }
  if (isNaN(date.getTime())) throw new Error('Invalid argument: date');
  const z = zoned(date, tz);
  const pad = (n, w) => String(n).padStart(w, '0');
  let out = '', i = 0;
  while (i < fmt.length) {
    const ch = fmt[i];
    if (ch === "'") {
      let j = i + 1, lit = '';
      if (fmt[j] === "'") { out += "'"; i += 2; continue; }
      while (j < fmt.length) { if (fmt[j] === "'") { if (fmt[j + 1] === "'") { lit += "'"; j += 2; continue; } break; } lit += fmt[j++]; }
      out += lit; i = j + 1; continue;
    }
    if (!/[A-Za-z]/.test(ch)) { out += ch; i++; continue; }
    let n = 1; while (fmt[i + n] === ch) n++;
    i += n;
    switch (ch) {
      case 'y': case 'Y': case 'u': out += n === 2 ? pad(z.y % 100, 2) : pad(z.y, n); break;
      case 'M': case 'L': out += n >= 4 ? MON_L[z.mo - 1] : n === 3 ? MON_L[z.mo - 1].slice(0, 3) : pad(z.mo, n); break;
      case 'd': out += pad(z.d, n); break;
      case 'D': { const doy = Math.round((Date.UTC(z.y, z.mo - 1, z.d) - Date.UTC(z.y, 0, 1)) / 864e5) + 1; out += pad(doy, n); break; }
      case 'E': out += n >= 4 ? DAY_L[z.wd] : DAY_L[z.wd].slice(0, 3); break;
      case 'F': out += pad(Math.ceil(z.d / 7), n); break;
      case 'H': out += pad(z.h, n); break;
      case 'k': out += pad(z.h === 0 ? 24 : z.h, n); break;
      case 'K': out += pad(z.h % 12, n); break;
      case 'h': out += pad(z.h % 12 === 0 ? 12 : z.h % 12, n); break;
      case 'm': out += pad(z.mi, n); break;
      case 's': out += pad(z.s, n); break;
      case 'S': out += pad(z.ms, 3).slice(0, Math.max(n, 3)).padEnd(n, '0'); break;
      case 'a': out += z.h < 12 ? 'AM' : 'PM'; break;
      case 'Z': { const o = z.off, sg = o < 0 ? '-' : '+', a = Math.abs(o); out += sg + pad(Math.floor(a / 60), 2) + pad(a % 60, 2); break; }
      case 'X': case 'x': { const o = z.off, sg = o < 0 ? '-' : '+', a = Math.abs(o); out += (o === 0 && ch === 'X') ? 'Z' : sg + pad(Math.floor(a / 60), 2) + (n >= 2 ? (n === 3 ? ':' : '') + pad(a % 60, 2) : ''); break; }
      case 'z': out += n >= 4 ? (tz || TZ) : (z.off === 480 ? 'PHT' : 'GMT' + (z.off >= 0 ? '+' : '-') + pad(Math.floor(Math.abs(z.off) / 60), 2) + ':' + pad(Math.abs(z.off) % 60, 2)); break;
      case 'w': { const t = new Date(Date.UTC(z.y, z.mo - 1, z.d)); const dn = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - dn + 3); const fy = new Date(Date.UTC(t.getUTCFullYear(), 0, 4)); out += pad(1 + Math.round(((t - fy) / 864e5 - 3 + ((fy.getUTCDay() + 6) % 7)) / 7), n); break; }
      default: throw new Error('Illegal pattern character \'' + ch + '\'');
    }
  }
  return out;
}

// ---------- display value (for getDisplayValues) ----------
function sheetsPattern(v, pat) {
  if (!(v instanceof Date)) return null;
  if (!pat) return formatDate(v, TZ, 'M/d/yyyy H:mm:ss');
  // Sheets patterns: mm is month unless next to h/s
  let p = pat.replace(/AM\/PM/gi, 'a');
  p = p.replace(/(h+)(:)(m+)/gi, (all, h, c, m) => h + c + m.replace(/m/g, 'n')).replace(/(m+)(:)(s+)/gi, (all, m, c, s) => m.replace(/m/g, 'n') + c + s);
  p = p.replace(/m/g, 'M').replace(/n/g, 'm').replace(/D/g, 'd').replace(/Y/g, 'y');
  if (/a/.test(p)) p = p.replace(/H/g, 'h'); else p = p.replace(/h/g, 'H');
  try { return formatDate(v, TZ, p); } catch (e) { return formatDate(v, TZ, 'M/d/yyyy H:mm:ss'); }
}
function display(v, pat) {
  if (v instanceof Date) return sheetsPattern(v, pat);
  if (v === true) return 'TRUE'; if (v === false) return 'FALSE';
  if (typeof v === 'number') {
    if (pat && /#,##0/.test(pat)) { const dec = (/\.(0+)/.exec(pat) || ['', ''])[1].length; return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
    return String(Math.round(v * 1e10) / 1e10);
  }
  return String(v === null || v === undefined ? '' : v);
}

// ---------- chainable no-op proxy ----------
const IGNORED = new Set();
function chain(target) {
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol' || k === 'then' || k === 'toJSON') return undefined;
      if (/^(set|add|remove|clear|auto|merge|break|protect|hide|show|insertCheckboxes|activate|sort|apply|copy|trim|create)/.test(k) || /^(build|requireValueInList|requireCheckbox|setAllowInvalid|setHelpText)$/.test(k)) {
        if (!IGNORED.has(k)) { IGNORED.add(k); }
        return function () { return this; };
      }
      return undefined;
    }
  });
}

// ---------- Range / Sheet / Spreadsheet ----------
function makeRange(sh, r, c, nr, nc) {
  if (!(r >= 1 && c >= 1 && nr >= 1 && nc >= 1)) {
    if (nr === 0 || nc === 0) throw new Error('The number of rows in the range must be at least 1.');
    throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
  }
  const S = sh.__s;
  const R = {
    __range: true,
    getRow: () => r, getColumn: () => c, getNumRows: () => nr, getNumColumns: () => nc,
    getLastRow: () => r + nr - 1, getLastColumn: () => c + nc - 1, getRowIndex: () => r,
    getSheet: () => sh, getA1Notation: () => (nr === 1 && nc === 1) ? colName(c) + r : colName(c) + r + ':' + colName(c + nc - 1) + (r + nr - 1),
    getValues() {
      const out = new Array(nr);
      for (let i = 0; i < nr; i++) {
        const row = S.rows[r + i - 1], o = new Array(nc);
        for (let j = 0; j < nc; j++) { const v = row ? row[c + j - 1] : undefined; o[j] = v === undefined || v === null ? '' : (v instanceof Date ? new Date(v.getTime()) : v); }
        out[i] = o;
      }
      return out;
    },
    getValue() { const v = S.get(r, c); return v instanceof Date ? new Date(v.getTime()) : v; },
    getDisplayValues() { return R.getValues().map((row, i) => row.map((v, j) => display(v, S.format(r + i, c + j)))); },
    getDisplayValue() { return display(S.get(r, c), S.format(r, c)); },
    getFormulas() { return Array.from({ length: nr }, () => new Array(nc).fill('')); },
    getFormula() { return ''; },
    getFormulasR1C1() { return R.getFormulas(); },
    setValues(vals) {
      if (!Array.isArray(vals)) throw new Error('The parameters (String) don\'t match the method signature for SpreadsheetApp.Range.setValues.');
      if (vals.length !== nr) throw new Error(`The number of rows in the data does not match the number of rows in the range. The data has ${vals.length} but the range has ${nr}.`);
      for (let i = 0; i < nr; i++) {
        const row = vals[i];
        if (!Array.isArray(row) || row.length !== nc) throw new Error(`The number of columns in the data does not match the number of columns in the range. The data has ${row ? row.length : 0} but the range has ${nc}.`);
        for (let j = 0; j < nc; j++) S.set(r + i, c + j, entered(row[j], S.format(r + i, c + j)));
      }
      return R;
    },
    setValue(v) { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) S.set(r + i, c + j, entered(v, S.format(r + i, c + j))); return R; },
    setFormula(f) { return R.setValue(String(f).replace(/^=/, "'=")); },
    setFormulas(fs2) { return R.setValues(fs2.map(row => row.map(f => String(f).replace(/^=/, "'=")))); },
    clearContent() { for (let i = 0; i < nr; i++) { const row = S.rows[r + i - 1]; if (!row) continue; for (let j = 0; j < nc; j++) if (row[c + j - 1] !== undefined && row[c + j - 1] !== '') S.set(r + i, c + j, ''); } return R; },
    clear() { return R.clearContent(); },
    clearFormat() { return R; },
    setNumberFormat(f) { S.addFormat(r, c, r + nr - 1 >= S.maxRows && nr > 900 ? null : r + nr - 1, c + nc - 1, String(f)); return R; },
    setNumberFormats(fs2) { fs2.forEach((row, i) => row.forEach((f, j) => S.addFormat(r + i, c + j, r + i, c + j, String(f)))); return R; },
    getNumberFormat() { return S.format(r, c) || 'General'; },
    getNumberFormats() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => S.format(r + i, c + j) || 'General')); },
    offset(dr, dc, nr2, nc2) { return makeRange(sh, r + dr, c + dc, nr2 || nr, nc2 || nc); },
    getCell(i, j) { return makeRange(sh, r + i - 1, c + j - 1, 1, 1); },
    getDataRegion() { return R; },
    isBlank() { return R.getValues().every(row => row.every(v => v === '')); },
    createTextFinder(text) {
      let whole = false, mcase = false;
      const tf = {
        matchEntireCell(b) { whole = !!b; return tf; }, matchCase(b) { mcase = !!b; return tf; }, useRegularExpression() { return tf; }, ignoreDiacritics() { return tf; }, matchFormulaText() { return tf; },
        findAll() {
          const out = [], q = mcase ? String(text) : String(text).toLowerCase();
          for (let i = 0; i < nr; i++) { const row = S.rows[r + i - 1]; if (!row) continue;
            for (let j = 0; j < nc; j++) { const v = row[c + j - 1]; if (v === undefined || v === '') continue; let s = display(v, S.format(r + i, c + j)); if (!mcase) s = s.toLowerCase();
              if (whole ? s === q : s.indexOf(q) >= 0) out.push(makeRange(sh, r + i, c + j, 1, 1)); } }
          return out;
        },
        findNext() { const a = tf.findAll(); return a[0] || null; }
      };
      return tf;
    },
    sort(spec) {
      const specs = (Array.isArray(spec) ? spec : [spec]).map(x => typeof x === 'number' ? { column: x, ascending: true } : x);
      const vals = R.getValues();
      vals.sort((a, b) => {
        for (const s of specs) { const k = s.column - c, x = a[k], y = b[k]; const asc = s.ascending !== false;
          if (x === y) continue; if (x === '') return 1; if (y === '') return -1;
          const cmp = (x instanceof Date ? x.getTime() : x) < (y instanceof Date ? y.getTime() : y) ? -1 : 1; return asc ? cmp : -cmp; }
        return 0;
      });
      for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) S.set(r + i, c + j, vals[i][j]);
      return R;
    },
    getMergedRanges() { return []; },
    getBackgrounds() { return Array.from({ length: nr }, () => new Array(nc).fill('#ffffff')); },
    getNotes() { return Array.from({ length: nr }, () => new Array(nc).fill('')); },
  };
  return chain(R);
}

function makeSheet(ssObj, S) {
  const sh = {
    __s: S,
    getName: () => S.name, getSheetName: () => S.name, getSheetId: () => S.id, getIndex: () => S.book.sheets.indexOf(S) + 1,
    getParent: () => ssObj,
    getLastRow: () => S.lastRow(), getLastColumn: () => S.lastCol(),
    getMaxRows: () => S.maxRows, getMaxColumns: () => S.maxCols,
    getFrozenRows: () => S.frozen, setFrozenRows(n) { if (S.frozen !== n) { S.frozen = n; S.metaDirty = true; S.book.store.touch(S); } return sh; },
    getFrozenColumns: () => 0,
    getRange(a, b, cc, d) {
      if (typeof a === 'string' && b === undefined) { const [r, c, nr, nc] = parseA1(a, S); return makeRange(sh, r, c, nr, nc); }
      return makeRange(sh, Number(a), Number(b), cc === undefined ? 1 : Number(cc), d === undefined ? 1 : Number(d));
    },
    getDataRange() { const lr = Math.max(1, S.lastRow()), lc = Math.max(1, S.lastCol()); return makeRange(sh, 1, 1, lr, lc); },
    appendRow(arr) {
      const r = S.lastRow() + 1;
      arr.forEach((v, j) => S.set(r, j + 1, entered(v, S.format(r, j + 1))));
      if (!arr.length) S.dirty.add(r);
      return sh;
    },
    insertRowsAfter(after, n) { S.insertRows(after, n || 1); return sh; },
    insertRowAfter(after) { S.insertRows(after, 1); return sh; },
    insertRowBefore(before) { S.insertRows(before - 1, 1); return sh; },
    insertRowsBefore(before, n) { S.insertRows(before - 1, n || 1); return sh; },
    insertRows(before, n) { S.insertRows(before - 1, n || 1); return sh; },
    deleteRow(r) { S.deleteRows(r, 1); return sh; },
    deleteRows(r, n) { S.deleteRows(r, n); return sh; },
    insertColumnsAfter(after, n) { S.insertCols(after, n || 1); return sh; },
    insertColumnAfter(after) { S.insertCols(after, 1); return sh; },
    insertColumnsBefore(before, n) { S.insertCols(before - 1, n || 1); return sh; },
    deleteColumn() { return sh; }, deleteColumns() { return sh; },
    clear() { S.clearAll(); return sh; }, clearContents() { S.clearAll(); return sh; }, clearFormats() { return sh; },
    hideSheet() { S.hidden = true; S.metaDirty = true; S.book.store.touch(S); return sh; },
    showSheet() { S.hidden = false; S.metaDirty = true; S.book.store.touch(S); return sh; },
    isSheetHidden: () => S.hidden,
    setName(n) { const book = S.book; book.store.removed.push([book.id, S.name]); S.name = n; S.full = true; S.metaDirty = true; book.store.touch(S); return sh; },
    getDataRegion() { return sh.getDataRange(); },
    createTextFinder(t) { return sh.getDataRange().createTextFinder(t); },
    getCharts: () => [], getProtections: () => [], getNamedRanges: () => [],
    activate() { return sh; },
  };
  return chain(sh);
}

function makeSpreadsheet(book) {
  const cache = new Map();
  const wrap = S => { if (!S) return null; let w = cache.get(S); if (!w) { w = makeSheet(ss, S); cache.set(S, w); } return w; };
  const ss = {
    getId: () => book.id, getName: () => book.name, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + book.id + '/edit',
    getSheetByName: n => wrap(book.sheet(String(n))),
    getSheets: () => book.sheets.map(wrap),
    getSheetById: id => wrap(book.sheets.find(s => s.id === Number(id))),
    insertSheet(name, idx) { if (typeof name !== 'string') { idx = name; name = 'Sheet' + (book.sheets.length + 1); } return wrap(book.addSheet(name, idx)); },
    deleteSheet(sh) { book.removeSheet(sh.__s); cache.delete(sh.__s); },
    getSpreadsheetTimeZone: () => TZ, getSpreadsheetLocale: () => 'en_GB',
    getRange(a1) { const m = /^'?(.+?)'?!(.+)$/.exec(a1); if (!m) throw new Error('Range not found'); return wrap(book.sheet(m[1])).getRange(m[2]); },
    getActiveSheet: () => wrap(book.sheets[0]), getFirstSheet: () => wrap(book.sheets[0]),
    toast() {}, flush() {}, addEditor() { return ss; }, getEditors: () => [], getOwner: () => null,
  };
  return chain(ss);
}

// ---------- http via curl (synchronous, like UrlFetchApp) ----------
function curl(url, opt) {
  opt = opt || {};
  const args = ['-sS', '-L', '--max-time', String(opt.timeout || 60), '-o', '-', '-w', '\n%{http_code}', '-D', '-'];
  const method = (opt.method || (opt.payload !== undefined ? 'post' : 'get')).toUpperCase();
  if (method !== 'GET') args.push('-X', method);
  const headers = Object.assign({}, opt.headers || {});
  let body = null;
  if (opt.payload !== undefined && opt.payload !== null) {
    const p = opt.payload;
    if (p && p.__blob) { body = p.__buf; if (!opt.contentType && p.__type) headers['Content-Type'] = p.__type; }
    else if (typeof p === 'object' && !Buffer.isBuffer(p) && !Array.isArray(p)) {
      if (opt.contentType && /json/.test(opt.contentType)) body = Buffer.from(JSON.stringify(p));
      else {
        // form: blobs make it multipart
        const hasBlob = Object.values(p).some(v => v && v.__blob);
        if (hasBlob) { for (const [k, v] of Object.entries(p)) { if (v && v.__blob) { const tmp = path.join(require('os').tmpdir(), 'up-' + crypto.randomUUID()); fs.writeFileSync(tmp, v.__buf); args.push('-F', `${k}=@${tmp};type=${v.__type || 'application/octet-stream'};filename=${v.__name || 'file'}`); } else args.push('--form-string', `${k}=${v}`); } }
        else { body = Buffer.from(new URLSearchParams(p).toString()); headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded'; }
      }
    } else body = toBuf(p);
  }
  if (opt.contentType) headers['Content-Type'] = opt.contentType;
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (body !== null) args.push('--data-binary', '@-');
  if (opt.followRedirects === false) args.splice(args.indexOf('-L'), 1);
  args.push(url);
  let raw;
  try { raw = execFileSync('curl', args, { input: body || undefined, maxBuffer: 200 * 1024 * 1024 }); }
  catch (e) { const msg = (e.stderr ? e.stderr.toString() : e.message).trim(); throw new Error('Address unavailable: ' + url.split('?')[0] + (msg ? ' (' + msg.slice(0, 200) + ')' : '')); }
  // split headers (possibly several blocks after redirects) / body / code
  const tail = raw.lastIndexOf('\n');
  const code = parseInt(raw.slice(tail + 1).toString(), 10);
  let rest = raw.slice(0, tail);
  let hdrText = '';
  for (;;) {
    const idx = rest.indexOf('\r\n\r\n');
    if (idx < 0 || !/^HTTP\//.test(rest.slice(0, 8).toString())) break;
    hdrText = rest.slice(0, idx).toString(); rest = rest.slice(idx + 4);
    if (!/^HTTP\/\S+ (1\d\d|30[1278])/.test(hdrText) || opt.followRedirects === false) break;
  }
  const hdrs = {};
  hdrText.split('\r\n').slice(1).forEach(l => { const i = l.indexOf(':'); if (i > 0) hdrs[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
  const resp = {
    getResponseCode: () => code, getContentText: cs => rest.toString(cs && /latin/i.test(cs) ? 'latin1' : 'utf8'),
    getBlob: () => new Blob(rest, hdrs['Content-Type'] || hdrs['content-type'] || null, null), getAs() { return resp.getBlob(); },
    getHeaders: () => hdrs, getAllHeaders: () => hdrs, getContent: () => toSigned(rest),
  };
  if (code >= 400 && !opt.muteHttpExceptions) throw new Error('Request failed for ' + url.split('?')[0] + ' returned code ' + code + '. Truncated server response: ' + rest.toString().slice(0, 300));
  return resp;
}

module.exports = { formatDate, Blob, toBuf, toSigned, makeSpreadsheet, curl, colName, colNum, parseA1, display, IGNORED, TZ };
