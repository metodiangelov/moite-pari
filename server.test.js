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
  const server = createApp({ DB_PATH: ':memory:', CAPTCHA_BITS: '4', RATES_URL: 'off', ...env });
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

test('paddle: sandbox checkout is for the test profile and only signed events change the plan', async t => {
  const secret = 'pdl_test';
  let sub = { status: 'active', customer_id: 'ctm_1' };
  let created;
  const api = require('node:http').createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
      if (req.method === 'POST') { created = JSON.parse(raw); sub.custom_data = created.custom_data; return res.end('{"data":{"checkout":{"url":"https://example.test/pay?_ptxn=txn_1"}}}'); }
      res.end(JSON.stringify({ data: sub }));
    });
  });
  await new Promise(ok => api.listen(0, ok));
  const { server, base, client } = await start({ PADDLE_API_KEY: 'k', PADDLE_PRICE_ID: 'pri_x', PADDLE_WEBHOOK_SECRET: ` ${secret}\n`,
    PADDLE_CLIENT_TOKEN: 'test_x', PADDLE_ON: '1', PADDLE_TEST_EMAIL: user.email, PADDLE_API: 'http://127.0.0.1:' + api.address().port });
  t.after(() => { server.close(); api.close(); api.closeAllConnections(); });
  const a = client(), other = client();
  await a('POST', '/api/register', user);
  await other('POST', '/api/register', { ...user, email: 'other@example.test' });
  assert.equal((await other('POST', '/api/checkout', {})).status, 503);
  assert.equal((await a('POST', '/api/checkout', {})).data.url, 'https://example.test/pay?_ptxn=txn_1');
  // Changing the webhook secret must not unlink purchases.
  assert.notEqual(sub.custom_data.sig, crypto.createHmac('sha256', secret).update('user:1').digest('hex'));
  const hook = async key => {
    const body = JSON.stringify({ event_type: 'subscription.updated', data: { id: 'sub_1' } }), ts = Math.floor(Date.now() / 1000);
    const h1 = crypto.createHmac('sha256', key).update(`${ts}:${body}`).digest('hex');
    return (await fetch(base + '/api/paddle-webhook', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${h1}` }, body })).status;
  };
  const plan = async () => (await a('GET', '/api/state')).data.user.plan;
  assert.equal(await hook('wrong'), 400);
  assert.equal(await plan(), 'free');
  assert.equal(await hook(secret), 200);
  assert.equal(await plan(), 'pro');
  sub.status = 'canceled';
  await hook(secret);
  assert.equal(await plan(), 'free');
  assert.match((await fetch(base + '/pay')).headers.get('content-security-policy'), /paddle/);
  assert.doesNotMatch((await fetch(base + '/')).headers.get('content-security-policy'), /paddle/);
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

test('revolut: the user reports a payment and only the owner can activate the plan', async t => {
  const sent = [];
  const tg = require('node:http').createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c); req.on('end', () => { sent.push(JSON.parse(raw).text); res.end('{"ok":true}'); });
  });
  await new Promise(ok => tg.listen(0, ok));
  const { server, base, client } = await start({ TELEGRAM_BOT_TOKEN: '1:test', TELEGRAM_CHAT_ID: '42', REVOLUT_LINK: 'https://revolut.me/x',
    TELEGRAM_API: 'http://127.0.0.1:' + tg.address().port });
  t.after(() => { server.close(); tg.close(); tg.closeAllConnections(); });
  const a = client();
  await a('POST', '/api/register', user);
  assert.equal((await a('POST', '/api/revolut-paid', {})).status, 200);
  assert.match(sent[0], /\/pro test@example\.test/);
  const secret = crypto.createHmac('sha256', '1:test').update('webhook').digest('hex');
  const command = (from, text) => fetch(base + '/api/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify({ message: { text, chat: { id: from } } }) });
  const me = async () => (await a('GET', '/api/state')).data.user;
  await command(7, '/pro ' + user.email);
  assert.equal((await me()).plan, 'free');
  await command(42, '/pro ' + user.email);
  assert.equal((await me()).plan, 'pro');
  assert.ok((await me()).until);
  await command(42, '/free ' + user.email);
  assert.equal((await me()).plan, 'free');
});

test('goal is private, and currency rates come from the ECB feed', async t => {
  const ecb = require('node:http').createServer((req, res) => res.end("<Cube time='2026-12-10'><Cube currency='USD' rate='1.25'/></Cube>"));
  await new Promise(ok => ecb.listen(0, ok));
  const { server, client } = await start({ RATES_URL: 'http://127.0.0.1:' + ecb.address().port });
  t.after(() => { server.close(); ecb.close(); ecb.closeAllConnections(); });
  const a = client(), b = client();
  await a('POST', '/api/register', user);
  await b('POST', '/api/register', { ...user, email: 'other@example.test' });
  assert.equal((await a('PUT', '/api/goal', { target: 0 })).status, 400);
  assert.equal((await a('PUT', '/api/goal', { name: 'Кола', target: 5000, due: '2027-12-31' })).status, 200);
  await a('POST', '/api/accounts', { ...acc, cur: 'USD', rate: 99 });
  const mine = (await a('GET', '/api/state')).data;
  assert.equal(mine.accounts[0].rate, 0.8);
  assert.equal(mine.goal.target, 5000);
  assert.equal((await b('GET', '/api/state')).data.goal, null);
  await a('DELETE', '/api/goal');
  assert.equal((await a('GET', '/api/state')).data.goal, null);
});

test('crypto amounts are priced from the public price list', async t => {
  const prices = require('node:http').createServer((req, res) => res.end(JSON.stringify({ data: { amount: req.url.includes('BTC') ? '80000.5' : '0' } })));
  await new Promise(ok => prices.listen(0, ok));
  const { server, client } = await start({ CRYPTO_URL: 'http://127.0.0.1:' + prices.address().port });
  t.after(() => { server.close(); prices.close(); prices.closeAllConnections(); });
  const a = client();
  await a('POST', '/api/register', user);
  await a('POST', '/api/accounts', { ...acc, cur: 'BTC', balance: 0.015, rate: 1 });
  const mine = (await a('GET', '/api/state')).data;
  assert.equal(mine.accounts[0].rate, 80000.5);
  assert.equal(mine.accounts[0].balance, 0.015);
  assert.equal(mine.rates.rates.ETH, undefined);
});

test('video previews are served from our side, only for listed videos', async t => {
  const yt = require('node:http').createServer((req, res) => { res.statusCode = req.url.endsWith('oar2.jpg') ? 404 : 200; res.end('jpg'); });
  await new Promise(ok => yt.listen(0, ok));
  const { server } = await start({ THUMB_URL: 'http://127.0.0.1:' + yt.address().port, HELP_JSON: JSON.stringify([{ url: 'https://youtube.com/shorts/abcdefghijk' }]) });
  t.after(() => { server.close(); yt.close(); yt.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const ok = await fetch(base + '/thumb/abcdefghijk.jpg');
  assert.equal(ok.headers.get('content-type'), 'image/jpeg');
  assert.equal(await ok.text(), 'jpg');
  assert.equal((await fetch(base + '/thumb/zzzzzzzzzzz.jpg')).status, 404);
});

test('password can be changed from the profile', async t => {
  const { server, client } = await start();
  t.after(() => server.close());
  const a = client(), other = client();
  await a('POST', '/api/register', user);
  await other('POST', '/api/login', user);
  assert.equal((await a('POST', '/api/password', { current: 'wrong-password', password: 'New-password-2' })).status, 401);
  assert.equal((await a('POST', '/api/password', { current: user.password, password: 'short' })).status, 400);
  assert.equal((await a('POST', '/api/password', { current: user.password, password: 'New-password-2' })).status, 200);
  assert.equal((await a('GET', '/api/state')).status, 200);
  assert.equal((await other('GET', '/api/state')).status, 401);
  assert.equal((await client()('POST', '/api/login', { ...user, password: 'New-password-2' })).status, 200);
});

test('debts saved before the kind was removed stay subtracted', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mp-'));
  const DB_PATH = path.join(dir, 'db.sqlite');
  const first = await start({ DB_PATH });
  const a = first.client();
  await a('POST', '/api/register', user);
  await a('POST', '/api/accounts', { name: 'Кредит', type: 'Друго', cur: 'EUR', balance: 300 });
  first.server.close();
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DB_PATH);
  db.exec("UPDATE accounts SET type='Дълг'");
  db.close();
  const second = await start({ DB_PATH });
  t.after(() => { second.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const b = second.client();
  await b('POST', '/api/login', user);
  const [acc1] = (await b('GET', '/api/state')).data.accounts;
  assert.deepEqual([acc1.type, acc1.balance], ['Друго', -300]);
});

test('gold and silver are priced per gram from the dollar price', async t => {
  const feed = require('node:http').createServer((req, res) => res.end(req.url.includes('XAU') ? JSON.stringify({ price: 3110.34768 }) : JSON.stringify({ price: 'x' })));
  const ecb = require('node:http').createServer((req, res) => res.end("<Cube time='2026-12-10'><Cube currency='USD' rate='1.25'/></Cube>"));
  await Promise.all([feed, ecb].map(s => new Promise(ok => s.listen(0, ok))));
  const { server, client } = await start({ RATES_URL: 'http://127.0.0.1:' + ecb.address().port, METALS_URL: 'http://127.0.0.1:' + feed.address().port });
  t.after(() => { server.close(); for (const s of [feed, ecb]) { s.close(); s.closeAllConnections(); } });
  const a = client();
  await a('POST', '/api/register', user);
  await a('POST', '/api/accounts', { ...acc, type: 'Инвестиции', cur: 'XAU', balance: 2, rate: 1 });
  const mine = (await a('GET', '/api/state')).data;
  assert.equal(mine.accounts[0].rate, 80); // 3110.34768 $ per ounce x 0.8 € per $ / 31.1034768 g
  assert.equal(mine.accounts[0].balance, 2);
  assert.equal(mine.rates.rates.XAG, undefined);
});

test('precious metals are a kind of their own; old gold accounts move there only once', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mp-'));
  const DB_PATH = path.join(dir, 'db.sqlite');
  const first = await start({ DB_PATH });
  const a = first.client();
  await a('POST', '/api/register', user);
  assert.equal((await a('POST', '/api/accounts', { name: 'Злато', type: 'Благородни метали', cur: 'XAU', balance: 2, rate: 100 })).status, 200);
  first.server.close();
  const raw = new DatabaseSync(DB_PATH);
  raw.exec("UPDATE accounts SET type='Инвестиции'; DELETE FROM meta WHERE name='metals_kind'");
  raw.close();
  const second = await start({ DB_PATH });
  const b = second.client();
  await b('POST', '/api/login', user);
  const [acc] = (await b('GET', '/api/state')).data.accounts;
  assert.equal(acc.type, 'Благородни метали');
  assert.equal((await b('PUT', '/api/accounts/' + acc.id, { name: 'Злато', type: 'Инвестиции', cur: 'XAU', balance: 2, rate: 100 })).status, 200);
  second.server.close();
  const third = await start({ DB_PATH });
  t.after(() => { third.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const c = third.client();
  await c('POST', '/api/login', user);
  assert.equal((await c('GET', '/api/state')).data.accounts[0].type, 'Инвестиции');
});

test('a currency the person names is accepted with a price typed by hand', async t => {
  const { server, client } = await start();
  t.after(() => server.close());
  const a = client();
  await a('POST', '/api/register', user);
  const post = body => a('POST', '/api/accounts', { name: 'Тест', type: 'Крипто', balance: 100, ...body });
  assert.equal((await post({ cur: 'XRP', rate: 0.5 })).status, 200);
  assert.equal((await post({ cur: 'мед', type: 'Благородни метали', rate: 8 })).status, 200);
  assert.equal((await post({ cur: 'XRP' })).status, 400);
  assert.equal((await post({ cur: 'constructor', rate: 1 })).status, 400);
  assert.equal((await post({ cur: '<b>', rate: 1 })).status, 400);
  const { accounts } = (await a('GET', '/api/state')).data;
  assert.deepEqual(accounts.map(x => [x.cur, x.rate]).sort(), [['XRP', 0.5], ['мед', 8]]);
});

test('stats for the owner: needs the key, counts sign-ups by link label and first accounts', async t => {
  const off = await start();
  t.after(() => off.server.close());
  assert.equal((await off.client()('GET', '/api/stats', undefined, { 'X-Stats-Key': 'k' })).status, 404);
  const { server, client } = await start({ STATS_KEY: 'secret-key' });
  t.after(() => server.close());
  const a = client(), b = client(), owner = client();
  await a('POST', '/api/register', { ...user, ref: 'TikTok' });
  await a('POST', '/api/accounts', acc);
  await b('POST', '/api/register', { ...user, email: 'two@example.test', ref: '<script>' });
  assert.equal((await owner('GET', '/api/stats')).status, 401);
  assert.equal((await owner('GET', '/api/stats', undefined, { 'X-Stats-Key': 'wrong' })).status, 401);
  const { data } = await owner('GET', '/api/stats', undefined, { 'X-Stats-Key': 'secret-key' });
  assert.equal(data.users, 2);
  assert.equal(data.withAccount, 1);
  assert.deepEqual(data.refs.map(r => [r.ref, r.users, r.withAccount]).sort(), [['(без етикет)', 1, 0], ['tiktok', 1, 1]]);
  assert.equal(data.days.reduce((s, d) => s + d.n, 0), 2);
});

test('pages are sent packed and checked with an ETag, so a returning visitor gets "unchanged"', async t => {
  const { server, base } = await start();
  t.after(() => server.close());
  const get = (url, headers = {}) => fetch(base + url, { headers: { 'Accept-Encoding': 'br, gzip', ...headers } });
  const packed = await get('/app.js');
  assert.equal(packed.headers.get('content-encoding'), 'br');
  assert.match(packed.headers.get('content-type'), /javascript/);
  const plain = await (await get('/app.js', { 'Accept-Encoding': 'identity' })).text();
  assert.ok(plain.length > 20000 && (await packed.text()) === plain);
  assert.equal((await get('/app.js', { 'Accept-Encoding': 'gzip' })).headers.get('content-encoding'), 'gzip');
  const etag = packed.headers.get('etag');
  assert.equal((await get('/app.js', { 'If-None-Match': etag })).status, 304);
  assert.equal((await get('/app.js', { 'If-None-Match': 'W/"other"' })).status, 200);
  assert.equal((await get('/favicon-32x32.png')).headers.get('content-encoding'), null);
  assert.equal((await get('/pay')).status, 200);
  const part = await get('/bg.mp4', { Range: 'bytes=0-9' });
  assert.equal(part.status, 206);
});

test('everything is free by default: no limit on the number of accounts', async t => {
  const { server, client } = await start();
  t.after(() => server.close());
  const a = client();
  await a('POST', '/api/register', user);
  for (let i = 0; i < 12; i++) assert.equal((await a('POST', '/api/accounts', acc)).status, 200);
  const { data } = await a('GET', '/api/state');
  assert.equal(data.accounts.length, 12);
  assert.equal(data.freeLimit, 0);
});
