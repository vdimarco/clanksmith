// Each Durable Object owns its SQLite database. Store one bounded record per row.
// The legacy snapshot remains available for recovery after the first migration.
// Each chunk is at most 256 KiB in UTF-8, including non-ASCII drafts.
const CHUNK_UNITS = 64 * 1024;

function chunks(doc) {
  const parts = [];
  for (let start = 0; start < doc.length;) {
    let end = Math.min(start + CHUNK_UNITS, doc.length);
    const last = doc.charCodeAt(end - 1);
    if (end < doc.length && last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(doc.slice(start, end));
    start = end;
  }
  return parts;
}

export class StateStore {
  constructor(storage, initialState, readLegacy) {
    this.storage = storage;
    this.saved = new Map();
    this.manifest = null;
    const sql = storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS state_rows (section TEXT, position TEXT, doc TEXT NOT NULL, parts INTEGER NOT NULL, PRIMARY KEY(section, position))");
    sql.exec("CREATE TABLE IF NOT EXISTS state_chunks (section TEXT, position TEXT, part INTEGER, data TEXT NOT NULL, PRIMARY KEY(section, position, part))");
    sql.exec("CREATE TABLE IF NOT EXISTS state_version (id INTEGER PRIMARY KEY, manifest TEXT NOT NULL)");
    const meta = sql.exec("SELECT manifest FROM state_version WHERE id = 1").toArray()[0];
    const rows = sql.exec("SELECT section, position, doc, parts FROM state_rows").toArray();
    if (!meta) {
      if (rows.length) throw new Error("Missing state manifest");
      this.save(readLegacy());
      return;
    }

    const state = initialState();
    const { version, counts } = JSON.parse(meta.manifest);
    if (version !== 1 || !counts) throw new Error("Invalid state manifest");
    for (const { section, position, doc: stored, parts } of rows) {
      let doc = stored;
      if (parts) {
        const pieces = sql.exec("SELECT data FROM state_chunks WHERE section = ? AND position = ? ORDER BY part", section, position).toArray();
        if (pieces.length !== parts) throw new Error("Incomplete storage record");
        doc = pieces.map(piece => piece.data).join("");
      }
      if (!Object.hasOwn(state, section)) throw new Error("Unknown storage section: " + section);
      const value = JSON.parse(doc);
      if (Array.isArray(state[section])) {
        const index = Number(position);
        if (!Number.isSafeInteger(index) || index < 0 || index >= counts[section] || String(index) !== position) throw new Error("Invalid state index");
        state[section][index] = value;
      } else if (typeof state[section] === "object") {
        Object.defineProperty(state[section], position, { value, configurable: true, enumerable: true, writable: true });
      } else {
        if (position !== "") throw new Error("Invalid scalar position");
        state[section] = value;
      }
      this.saved.set(JSON.stringify([section, position]), doc);
    }
    const actual = {};
    for (const { section } of rows) actual[section] = (actual[section] || 0) + 1;
    for (const section of Object.keys(state)) {
      if (counts[section] !== (actual[section] || 0)) throw new Error("Incomplete storage section: " + section);
    }
    this.manifest = meta.manifest;
    this.state = state;
  }

  save(state) {
    const next = new Map();
    const counts = {};
    for (const [section, value] of Object.entries(state)) {
      const entries = value && typeof value === "object" ? Object.entries(value) : [["", value]];
      counts[section] = entries.length;
      for (const [position, record] of entries) next.set(JSON.stringify([section, position]), JSON.stringify(record));
    }
    const manifest = JSON.stringify({ version: 1, counts });
    this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      if (manifest !== this.manifest) sql.exec("INSERT OR REPLACE INTO state_version VALUES (1, ?)", manifest);
      for (const [key, doc] of next) {
        if (doc === this.saved.get(key)) continue;
        const [section, position] = JSON.parse(key);
        if ((this.saved.get(key)?.length || 0) > CHUNK_UNITS)
          sql.exec("DELETE FROM state_chunks WHERE section = ? AND position = ?", section, position);
        const pieces = doc.length > CHUNK_UNITS ? chunks(doc) : [];
        sql.exec("INSERT OR REPLACE INTO state_rows VALUES (?, ?, ?, ?)", section, position, pieces.length ? "" : doc, pieces.length);
        for (const [part, data] of pieces.entries())
          sql.exec("INSERT INTO state_chunks VALUES (?, ?, ?, ?)", section, position, part, data);
      }
      for (const key of this.saved.keys()) {
        if (next.has(key)) continue;
        const args = JSON.parse(key);
        sql.exec("DELETE FROM state_rows WHERE section = ? AND position = ?", ...args);
        if (this.saved.get(key).length > CHUNK_UNITS) sql.exec("DELETE FROM state_chunks WHERE section = ? AND position = ?", ...args);
      }
    });
    this.manifest = manifest;
    this.saved = next;
    this.state = state;
  }
}
