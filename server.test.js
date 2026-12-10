'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createApp } = require('./server');

async function start(env = {}) {
  const server = createApp({ DB_PATH: ':memory:', ...env });
  await new Promise(ok => server.listen(0, ok));
  const base = 'http://127.0.0.1:' + server.address().port;
  const client = () => {
    let cookie = '';
    return async (method, url, body, headers = { 'X-App': '1' }) => {
      const r = await fetch(base + url, { method, headers: { cookie, ...headers }, body: body && JSON.stringify(body) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return { status: r.status, data: await r.json() };
    };
  };
  return { server, base, client };
}
const user = { email: 'test@example.test', password: 'test-password-1' };
const acc = { name: 'Тест', type: 'Банка', cur: 'EUR', balance: 100 };

test('register, accounts, totals and isolation between users', async t => {
  const { server, client } = await start();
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

test('validation, CSRF header, login, plan limit, account deletion', async t => {
  const { server, client } = await start({ FREE_LIMIT: '1' });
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
