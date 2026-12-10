'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { createApp } = require('./server');

// A stand-in for Turso's /v2/pipeline endpoint, backed by an in-memory SQLite database.
async function fakeTurso(t) {
  const db = new DatabaseSync(':memory:');
  const dec = v => v.type === 'null' ? null : v.type === 'integer' ? Number(v.value) : v.value;
  const enc = v => v === null ? { type: 'null' } : typeof v === 'string' ? { type: 'text', value: v }
    : Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: v };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      assert.equal(req.headers.authorization, 'Bearer test-token');
      assert.equal(req.url, '/v2/pipeline');
      const { sql, args } = JSON.parse(raw).requests[0].stmt;
      const statement = db.prepare(sql);
      const cols = statement.columns().map(c => ({ name: c.name }));
      let rows = [], info = { changes: 0, lastInsertRowid: 0 };
      if (cols.length) rows = statement.all(...args.map(dec)).map(r => cols.map(c => enc(r[c.name])));
      else info = statement.run(...args.map(dec));
      res.end(JSON.stringify({ results: [{ type: 'ok', response: { type: 'execute', result:
        { cols, rows, affected_row_count: Number(info.changes), last_insert_rowid: String(info.lastInsertRowid) } } }] }));
    });
  });
  await new Promise(ok => server.listen(0, ok));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { TURSO_DATABASE_URL: 'http://127.0.0.1:' + server.address().port, TURSO_AUTH_TOKEN: 'test-token' };
}

async function start(env = {}) {
  const server = createApp({ DB_PATH: ':memory:', CAPTCHA_BITS: '4', ...env });
  await new Promise(ok => server.listen(0, ok));
  const base = 'http://127.0.0.1:' + server.address().port;
  const client = () => {
    let cookie = '';
    const solve = async () => {
      const c = await (await fetch(base + '/api/challenge')).json();
      for (let n = 0; ; n++) {
        const hash = crypto.createHash('sha256').update(`${c.challenge}.${n}`).digest();
        if (hash.readUInt32BE(0) >>> (32 - c.bits) === 0) return { challenge: c.challenge, solution: n };
      }
    };
    return async (method, url, body, headers = { 'X-App': '1' }) => {
      if (/\/api\/(register|login)$/.test(url) && !body.challenge && !body.noCaptcha) body = { ...body, ...await solve() };
      const r = await fetch(base + url, { method, headers: { cookie, ...headers }, body: body && JSON.stringify(body) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return { status: r.status, data: await r.json() };
    };
  };
  return { server, base, client };
}
const user = { email: 'test@example.test', password: 'test-password-1' };
const acc = { name: 'Тест', type: 'Банка', cur: 'EUR', balance: 100 };

for (const [name, backend] of [['file', async () => ({})], ['turso', fakeTurso]]) {
test(name + ': register, accounts, totals and isolation between users', async t => {
  const { server, client } = await start(await backend(t));
  t.after(() => server.close());
  const a = client(), b = client();
  assert.equal((await a('GET', '/api/state')).status, 401);
  assert.equal((await a('POST', '/api/register', user)).status, 200);
  assert.equal((await b('POST', '/api/register', user)).status, 409);
  await b('POST', '/api/register', { ...user, email: 'other@example.test' });
  await a('POST', '/api/accounts', acc);
  await a('POST', '/api/accounts', { ...acc, cur: 'USD', rate: 0.5 });
  await a('POST', '/api/snapshots', {});
  const mine = (await a('GET', '/api/state')).data;
  assert.equal(mine.snapshots[0].total, 150);
  const id = mine.accounts[0].id;
  assert.equal((await b('PUT', '/api/accounts/' + id, acc)).status, 404);
  await b('DELETE', '/api/accounts/' + id);
  assert.equal((await b('GET', '/api/state')).data.accounts.length, 0);
  assert.equal((await a('GET', '/api/state')).data.accounts.length, 2);
});

test(name + ': validation, CSRF header, login, plan limit, account deletion', async t => {
  const { server, client } = await start({ FREE_LIMIT: '1', ...await backend(t) });
  t.after(() => server.close());
  const a = client();
  assert.equal((await a('POST', '/api/register', user, {})).status, 403);
  assert.equal((await a('POST', '/api/register', { ...user, password: 'short' })).status, 400);
  await a('POST', '/api/register', user);
  assert.equal((await a('POST', '/api/accounts', { ...acc, balance: 'abc' })).status, 400);
  assert.equal((await a('POST', '/api/accounts', { ...acc, cur: 'USD' })).status, 400);
  assert.equal((await a('POST', '/api/accounts', acc)).status, 200);
  assert.equal((await a('POST', '/api/accounts', acc)).status, 402);
  await a('POST', '/api/logout', {});
  assert.equal((await a('GET', '/api/state')).status, 401);
  assert.equal((await a('POST', '/api/login', { ...user, password: 'wrong-password' })).status, 401);
  assert.equal((await a('POST', '/api/login', user)).status, 200);
  assert.equal((await a('POST', '/api/delete-me', { password: 'wrong-password' })).status, 401);
  assert.equal((await a('POST', '/api/delete-me', { password: user.password })).status, 200);
  assert.equal((await a('POST', '/api/login', user)).status, 401);
});
}

test('stripe webhook accepts only signed events', async t => {
  const secret = 'whsec_test';
  const { server, base, client } = await start({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRICE_ID: 'price_x', STRIPE_WEBHOOK_SECRET: secret });
  t.after(() => server.close());
  const a = client();
  await a('POST', '/api/register', user);
  const hook = async (event, key) => {
    const body = JSON.stringify(event), ts = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', key).update(`${ts}.${body}`).digest('hex');
    return (await fetch(base + '/api/stripe-webhook', { method: 'POST', headers: { 'stripe-signature': `t=${ts},v1=${sig}` }, body })).status;
  };
  const paid = { type: 'checkout.session.completed', data: { object: { payment_status: 'paid', customer: 'cus_1', client_reference_id: '1' } } };
  assert.equal(await hook(paid, 'wrong'), 400);
  assert.equal((await a('GET', '/api/state')).data.user.plan, 'free');
  assert.equal(await hook(paid, secret), 200);
  assert.equal((await a('GET', '/api/state')).data.user.plan, 'pro');
  await hook({ type: 'customer.subscription.deleted', data: { object: { customer: 'cus_1' } } }, secret);
  assert.equal((await a('GET', '/api/state')).data.user.plan, 'free');
});

test('HEAD requests from uptime monitors succeed', async t => {
  const { server, base } = await start();
  t.after(() => server.close());
  for (const url of ['/', '/api/config', '/help.js', '/favicon.ico', '/apple-touch-icon.png', '/site.webmanifest']) assert.equal((await fetch(base + url, { method: 'HEAD' })).status, 200);
});

test('robot check: needed, single use, and the hidden field must stay empty', async t => {
  const { server, base, client } = await start();
  t.after(() => server.close());
  const a = client();
  assert.equal((await a('POST', '/api/register', { ...user, noCaptcha: true })).status, 400);
  assert.equal((await a('POST', '/api/register', { ...user, website: 'spam' })).status, 400);
  const c = await (await fetch(base + '/api/challenge')).json();
  let n = 0;
  while (crypto.createHash('sha256').update(`${c.challenge}.${n}`).digest().readUInt32BE(0) >>> (32 - c.bits)) n++;
  const proof = { challenge: c.challenge, solution: n };
  assert.equal((await a('POST', '/api/register', { ...user, ...proof })).status, 200);
  assert.equal((await a('POST', '/api/login', { ...user, ...proof })).status, 400);
});

test('background video is served in parts', async t => {
  const { server, base } = await start();
  t.after(() => server.close());
  const r = await fetch(base + '/bg.mp4', { headers: { Range: 'bytes=0-99' } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
});

test('chat: visitor writes, the owner replies in Telegram', async t => {
  const sent = [];
  const tg = require('node:http').createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c); req.on('end', () => { sent.push(JSON.parse(raw)); res.end('{"ok":true}'); });
  });
  await new Promise(ok => tg.listen(0, ok));
  const { server, base, client } = await start({ TELEGRAM_BOT_TOKEN: '1:test', TELEGRAM_CHAT_ID: '42', TELEGRAM_API: 'http://127.0.0.1:' + tg.address().port });
  t.after(() => { server.close(); tg.close(); tg.closeAllConnections(); });
  const a = client(), b = client();
  assert.equal((await a('POST', '/api/chat', { text: 'Здравей' })).status, 200);
  const id = /chat:([a-f0-9]{16})/.exec(sent[0].text)[1];
  const secret = crypto.createHmac('sha256', '1:test').update('webhook').digest('hex');
  const hook = (from, key) => fetch(base + '/api/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': key },
    body: JSON.stringify({ message: { text: 'Отговор', chat: { id: from }, reply_to_message: { text: 'chat:' + id } } }) });
  assert.equal((await hook(42, 'wrong')).status, 401);
  await hook(7, secret); // somebody else writing to the bot is ignored
  assert.equal((await hook(42, secret)).status, 200);
  assert.deepEqual((await a('GET', '/api/chat')).data.messages.map(m => [m.mine, m.text]), [[true, 'Здравей'], [false, 'Отговор']]);
  assert.deepEqual((await b('GET', '/api/chat')).data.messages, []);
});
