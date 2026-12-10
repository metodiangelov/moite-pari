'use strict';
// One small async interface over two databases: a local SQLite file, or Turso over HTTP.

function local(path) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL');
  return {
    one: async (sql, ...a) => db.prepare(sql).get(...a),
    all: async (sql, ...a) => db.prepare(sql).all(...a),
    run: async (sql, ...a) => {
      const r = db.prepare(sql).run(...a);
      return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
    },
    close: () => db.close(),
  };
}

// Hrana value encoding: integers travel as strings, floats as numbers.
const encode = v => v === null || v === undefined ? { type: 'null' }
  : typeof v === 'string' ? { type: 'text', value: v }
  : Number.isSafeInteger(v) ? { type: 'integer', value: String(v) }
  : { type: 'float', value: v };
const decode = v => v.type === 'null' ? null : v.type === 'integer' || v.type === 'float' ? Number(v.value) : v.value;

function turso(url, token) {
  const endpoint = url.replace(/^(libsql|turso):\/\//, 'https://').replace(/\/$/, '') + '/v2/pipeline';
  async function execute(sql, args) {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql, args: args.map(encode) } }, { type: 'close' }] }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('Turso HTTP ' + r.status);
    const first = (await r.json()).results[0];
    if (first.type !== 'ok') throw new Error('Turso: ' + first.error?.message);
    return first.response.result;
  }
  const rows = result => result.rows.map(row => Object.fromEntries(row.map((v, i) => [result.cols[i].name, decode(v)])));
  return {
    one: async (sql, ...a) => rows(await execute(sql, a))[0],
    all: async (sql, ...a) => rows(await execute(sql, a)),
    run: async (sql, ...a) => {
      const r = await execute(sql, a);
      return { changes: r.affected_row_count, lastId: Number(r.last_insert_rowid) };
    },
    close: () => {},
  };
}

module.exports = { local, turso };
