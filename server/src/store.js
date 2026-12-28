'use strict';
// In-memory spreadsheets, saved to Postgres. Every sheet is kept whole in memory (the app's data is small:
// ~35k trip rows), so reads cost microseconds. Each changed row is written to Postgres before the request answers.
const { toJson, fromJson } = require('./values');

class Sheet {
  constructor(book, name, id, maxRows, maxCols, frozen, hidden, fmt) {
    this.book = book; this.name = name; this.id = id;
    this.rows = [];                    // rows[r-1] = array of values (Date / number / string / boolean / '')
    this.maxRows = maxRows || 1000; this.maxCols = maxCols || 26;
    this.frozen = frozen || 0; this.hidden = !!hidden;
    this.fmt = fmt || [];              // number format rules [r1, c1, r2|null, c2|null, pattern], later wins
    this.dirty = new Set(); this.full = false; this.metaDirty = false;
  }
  lastRow() {
    for (let i = this.rows.length - 1; i >= 0; i--) { const r = this.rows[i]; if (r && r.some(v => v !== '' && v !== null && v !== undefined)) return i + 1; }
    return 0;
  }
  lastCol() {
    let m = 0;
    for (const r of this.rows) if (r) for (let j = r.length - 1; j >= m; j--) if (r[j] !== '' && r[j] !== null && r[j] !== undefined) { m = j + 1; break; }
    return m;
  }
  get(r, c) { const row = this.rows[r - 1]; if (!row) return ''; const v = row[c - 1]; return v === undefined || v === null ? '' : v; }
  set(r, c, v) {
    let row = this.rows[r - 1];
    if (!row) { if (v === '') return; row = this.rows[r - 1] = []; }
    while (row.length < c - 1) row.push('');
    row[c - 1] = v;
    if (r > this.maxRows) { this.maxRows = r; this.metaDirty = true; }
    if (c > this.maxCols) { this.maxCols = c; this.metaDirty = true; }
    this.dirty.add(r); this.book.store.touch(this);
  }
  format(r, c) {
    for (let i = this.fmt.length - 1; i >= 0; i--) {
      const [r1, c1, r2, c2, f] = this.fmt[i];
      if (r >= r1 && c >= c1 && (r2 === null || r <= r2) && (c2 === null || c <= c2)) return f;
    }
    return '';
  }
  addFormat(r1, c1, r2, c2, f) {
    // drop rules fully covered by the new one, so the list stays short
    this.fmt = this.fmt.filter(([a, b, cc, dd]) => !(a >= r1 && b >= c1 && (r2 === null || (cc !== null && cc <= r2)) && (c2 === null || (dd !== null && dd <= c2))));
    this.fmt.push([r1, c1, r2, c2, f]);
    if (this.fmt.length > 3000) this.fmt = this.fmt.slice(-3000);
    this.metaDirty = true; this.book.store.touch(this);
  }
  insertRows(after, n) {   // rows after `after` move down by n
    const add = new Array(n).fill(undefined);
    if (this.rows.length > after) this.rows.splice(after, 0, ...add);
    this.maxRows += n; this.full = true; this.metaDirty = true; this.book.store.touch(this);
  }
  deleteRows(r, n) {
    this.rows.splice(r - 1, n);
    this.maxRows = Math.max(1, this.maxRows - n); this.full = true; this.metaDirty = true; this.book.store.touch(this);
  }
  insertCols(after, n) {
    for (const row of this.rows) if (row && row.length > after) row.splice(after, 0, ...new Array(n).fill(''));
    this.maxCols += n; this.full = true; this.metaDirty = true; this.book.store.touch(this);
  }
  clearAll() { this.rows = []; this.full = true; this.book.store.touch(this); }
}

class Book {
  constructor(store, id, name) { this.store = store; this.id = id; this.name = name; this.sheets = []; }
  sheet(name) { return this.sheets.find(s => s.name === name) || null; }
  addSheet(name, index) {
    if (this.sheet(name)) throw new Error('A sheet with the name "' + name + '" already exists. Please enter another name.');
    const id = Math.floor(Math.random() * 2e9);
    const sh = new Sheet(this, name, id, 1000, 26, 0, false, []);
    sh.full = true; sh.metaDirty = true;
    if (index === undefined || index === null || index > this.sheets.length) this.sheets.push(sh); else this.sheets.splice(index, 0, sh);
    this.store.touch(sh);
    return sh;
  }
  removeSheet(sh) { this.sheets = this.sheets.filter(s => s !== sh); this.store.removed.push([this.id, sh.name]); this.store.touch(sh); }
}

class Store {
  constructor(pool) { this.pool = pool; this.books = new Map(); this.touched = new Set(); this.removed = []; }
  touch(sh) { this.touched.add(sh); }
  book(id) { return this.books.get(id) || null; }

  async init() {
    await this.pool.query(`
      create table if not exists ss_sheets (ss text not null, name text not null, idx int not null default 0, sheet_id bigint,
        max_rows int, max_cols int, frozen int default 0, hidden boolean default false, fmt jsonb default '[]', book_name text,
        primary key (ss, name));
      create table if not exists ss_rows (ss text not null, name text not null, r int not null, v jsonb not null,
        primary key (ss, name, r));
      create table if not exists kv_props (k text primary key, v text not null);
      create table if not exists triggers (id text primary key, fn text not null, spec jsonb not null, last_run timestamptz);
      create table if not exists drive_files (id text primary key, name text, mime text, folder text, bytes bytea, size int,
        created timestamptz default now(), updated timestamptz default now(), trashed boolean default false, description text, sharing text);
      create table if not exists drive_folders (id text primary key, name text, parent text, created timestamptz default now());
    `);
  }

  async load() {
    const t0 = Date.now();
    const sh = await this.pool.query('select * from ss_sheets order by ss, idx');
    for (const s of sh.rows) {
      let b = this.books.get(s.ss);
      if (!b) { b = new Book(this, s.ss, s.book_name || s.ss); this.books.set(s.ss, b); }
      b.sheets.push(new Sheet(b, s.name, Number(s.sheet_id), s.max_rows, s.max_cols, s.frozen, s.hidden, s.fmt || []));
    }
    let n = 0;
    // stream the rows sheet by sheet (keeps memory flat)
    for (const b of this.books.values()) for (const s of b.sheets) {
      const res = await this.pool.query('select r, v from ss_rows where ss = $1 and name = $2', [b.id, s.name]);
      for (const row of res.rows) { s.rows[row.r - 1] = row.v.map(fromJson); n++; }
    }
    this.touched.clear();
    return { books: this.books.size, rows: n, ms: Date.now() - t0 };
  }

  /** Writes every changed row to Postgres in one transaction. */
  async flush() {
    if (!this.touched.size && !this.removed.length) return 0;
    const list = [...this.touched]; this.touched.clear();
    const removed = this.removed; this.removed = [];
    const work = [];
    for (const s of list) {
      const meta = s.metaDirty || s.full;
      const full = s.full;
      const rows = full ? null : [...s.dirty].map(r => [r, s.rows[r - 1]]);
      const allRows = full ? s.rows.map((row, i) => [i + 1, row]).filter(x => x[1] && x[1].length) : null;
      s.dirty.clear(); s.full = false; s.metaDirty = false;
      work.push({ s, meta, full, rows, allRows, idx: s.book.sheets.indexOf(s) });
    }
    const c = await this.pool.connect();
    let n = 0;
    try {
      await c.query('begin');
      for (const [ss, name] of removed) {
        await c.query('delete from ss_rows where ss=$1 and name=$2', [ss, name]);
        await c.query('delete from ss_sheets where ss=$1 and name=$2', [ss, name]);
      }
      for (const w of work) {
        const { s } = w;
        if (w.idx < 0) continue;   // removed
        if (w.meta) {
          await c.query(`insert into ss_sheets (ss, name, idx, sheet_id, max_rows, max_cols, frozen, hidden, fmt, book_name)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (ss, name) do update set idx=excluded.idx, sheet_id=excluded.sheet_id,
            max_rows=excluded.max_rows, max_cols=excluded.max_cols, frozen=excluded.frozen, hidden=excluded.hidden, fmt=excluded.fmt`,
            [s.book.id, s.name, w.idx, s.id, s.maxRows, s.maxCols, s.frozen, s.hidden, JSON.stringify(s.fmt), s.book.name]);
        }
        let list = w.rows;
        if (w.full) { await c.query('delete from ss_rows where ss=$1 and name=$2', [s.book.id, s.name]); list = w.allRows; }
        // batch upserts / deletes, 500 rows per statement
        const ups = [], dels = [];
        for (const [r, row] of list) {
          const empty = !row || !row.some(v => v !== '' && v !== null && v !== undefined);
          if (empty) { if (!w.full) dels.push(r); } else ups.push([r, JSON.stringify(trim(row).map(toJson))]);
        }
        for (let i = 0; i < dels.length; i += 1000)
          await c.query('delete from ss_rows where ss=$1 and name=$2 and r = any($3::int[])', [s.book.id, s.name, dels.slice(i, i + 1000)]);
        for (let i = 0; i < ups.length; i += 500) {
          const part = ups.slice(i, i + 500);
          await c.query(`insert into ss_rows (ss, name, r, v) select $1, $2, x.r, x.v from unnest($3::int[], $4::jsonb[]) as x(r, v)
            on conflict (ss, name, r) do update set v = excluded.v`, [s.book.id, s.name, part.map(p => p[0]), part.map(p => p[1])]);
        }
        n += ups.length + dels.length;
      }
      await c.query('commit');
    } catch (e) {
      await c.query('rollback').catch(() => {});
      // put the work back so the next flush retries it
      for (const w of work) { w.s.full = w.s.full || w.full; w.s.metaDirty = w.s.metaDirty || w.meta; if (w.rows) w.rows.forEach(([r]) => w.s.dirty.add(r)); this.touched.add(w.s); }
      this.removed.push(...removed);
      throw e;
    } finally { c.release(); }
    return n;
  }
}
function trim(row) { let n = row.length; while (n && (row[n - 1] === '' || row[n - 1] === null || row[n - 1] === undefined)) n--; return row.slice(0, n); }

module.exports = { Store, Book, Sheet };
