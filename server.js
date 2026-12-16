'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const database = require('./db');

const TYPES = ['Банка', 'Брой', 'Инвестиции', 'Крипто', 'Благородни метали', 'Друго'];
const FIAT = ['EUR', 'USD', 'GBP', 'CHF'];
const COINS = ['BTC', 'ETH', 'SOL', 'USDT'];
const METALS = ['XAU', 'XAG']; // gold and silver; a balance is kept in grams and the rate is euro per gram
const OUNCE_G = 31.1034768; // one troy ounce
const CURRENCIES = [...FIAT, ...COINS, ...METALS];
const SESSION_MS = 30 * 864e5;
const HELP = JSON.parse(fs.readFileSync(path.join(__dirname, 'help.json'), 'utf8'));

const youtubeId = url => /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/.exec(url || '')?.[1];

function createApp(env = process.env) {
  // Preview pictures of the help videos. The server fetches them, so a visitor's browser does not touch YouTube
  // before pressing play. Only the videos listed in help.json can be asked for.
  const help = env.HELP_JSON ? JSON.parse(env.HELP_JSON) : HELP;
  const THUMB_URL = env.THUMB_URL || 'https://i.ytimg.com/vi';
  const listed = new Set(help.map(v => youtubeId(v.url)).filter(Boolean));
  // Files of the site are read once and kept; they are read again only when the file changes on disk.
  // Text is also packed once (brotli or gzip), and every answer carries an ETag, so a returning visitor gets "unchanged" instead of the file.
  const kept = new Map();
  function keptFile(file) {
    const full = path.join(__dirname, 'public', file);
    const mtime = fs.statSync(full).mtimeMs;
    let e = kept.get(file);
    if (!e || e.mtime !== mtime) {
      const body = fs.readFileSync(full);
      e = { mtime, body, etag: 'W/"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16) + '"', br: null, gz: null };
      kept.set(file, e);
    }
    return e;
  }
  const packable = type => /^text\/|javascript|json/.test(type);
  function sendKept(req, res, file, type, cache) {
    const e = keptFile(file), accept = String(req.headers['accept-encoding'] || '');
    const way = packable(type) && e.body.length > 1024 ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gz' : null) : null;
    const headers = { 'Content-Type': packable(type) ? type + '; charset=utf-8' : type, 'Cache-Control': cache, ETag: e.etag, Vary: 'Accept-Encoding' };
    if (String(req.headers['if-none-match'] || '').split(',').some(t => t.trim() === e.etag)) { res.writeHead(304, headers); return res.end(); }
    let body = e.body;
    if (way) {
      body = e[way] ||= way === 'br' ? zlib.brotliCompressSync(e.body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }) : zlib.gzipSync(e.body, { level: 9 });
      headers['Content-Encoding'] = way === 'br' ? 'br' : 'gzip';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(body);
  }
  const thumbs = new Map();
  async function thumbnail(id) {
    if (!thumbs.has(id)) {
      // oar2 is the upright picture of a Short; ordinary videos only have hqdefault.
      for (const name of ['oar2', 'hqdefault']) {
        const r = await fetch(`${THUMB_URL}/${id}/${name}.jpg`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
        if (r?.ok) { thumbs.set(id, Buffer.from(await r.arrayBuffer())); break; }
      }
    }
    return thumbs.get(id);
  }
  const DB_PATH = env.DB_PATH || path.join(__dirname, 'data.db');
  const APP_URL = (env.APP_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, '');
  const FREE_LIMIT = Number(env.FREE_LIMIT || 0); // accounts without a paid plan; 0 means no limit, everything is free
  const secure = APP_URL.startsWith('https://');
  // Values pasted into the hosting panel often carry a stray space or new line.
  env = { ...env };
  for (const k of Object.keys(env)) if (k.startsWith('PADDLE_')) env[k] = String(env[k]).trim();
  const billing = Boolean(env.PADDLE_API_KEY && env.PADDLE_PRICE_ID && env.PADDLE_WEBHOOK_SECRET && env.PADDLE_CLIENT_TOKEN);
  // Paddle's test mode accepts made-up cards, so while it is on only the owner's test profile can buy.
  const sandbox = String(env.PADDLE_CLIENT_TOKEN || '').startsWith('test_');
  // Card payments are offered only with PADDLE_ON=1. Existing subscriptions keep working without it.
  const selling = billing && env.PADDLE_ON === '1';
  const canBuy = u => selling && (!sandbox || u.email === String(env.PADDLE_TEST_EMAIL || '').trim().toLowerCase());
  const mail = Boolean(env.RESEND_API_KEY && env.MAIL_FROM);

  const chat = Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
  const CHAT_MS = 90 * 864e5;

  // Manual payment. The owner activates the plan with a command to the Telegram bot.
  const revolut = chat && /^https:\/\/\S+$/.test(String(env.REVOLUT_LINK || '').trim()) ? env.REVOLUT_LINK.trim() : null;

  const remote = Boolean(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN);
  // The free Render plan erases local files, so refuse to run there without the online database.
  if (env.RENDER && !remote && !env.DB_PATH) throw new Error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.');
  const db = remote ? database.turso(env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN) : database.local(DB_PATH);
  const { one, all, run } = db;

  const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free', stripe_customer TEXT, created TEXT NOT NULL)`,
    'CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS resets(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)',
    `CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL,
      name TEXT NOT NULL, type TEXT NOT NULL, cur TEXT NOT NULL, balance REAL NOT NULL, rate REAL, updated TEXT NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS accounts_user ON accounts(user_id)',
    'CREATE TABLE IF NOT EXISTS snapshots(user_id INTEGER NOT NULL, date TEXT NOT NULL, total REAL NOT NULL, PRIMARY KEY(user_id, date))',
    'CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, last INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, owner INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS goals(user_id INTEGER PRIMARY KEY, name TEXT NOT NULL, target REAL NOT NULL, due TEXT)',
    'CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY, value TEXT NOT NULL)',
  ];
  let schema;
  const ready = () => schema ||= (async () => {
    for (const sql of SCHEMA) await run(sql);
    await run('ALTER TABLE users ADD COLUMN pro_until TEXT').catch(() => {}); // fails once the column is there
    await run('ALTER TABLE users ADD COLUMN ref TEXT').catch(() => {}); // the label of the link a person came from
    await run('ALTER TABLE users ADD COLUMN seen TEXT').catch(() => {}); // the last day the person used the app
    // The separate "debt" kind was removed. Anything saved with it stays subtracted, as a negative amount.
    await run("UPDATE accounts SET type='Друго', balance=-balance WHERE type='Дълг'");
    // Gold and silver were filed under another kind before "precious metals" existed. Moved once, so a later choice is kept.
    if (!await one("SELECT 1 AS done FROM meta WHERE name='metals_kind'")) {
      await run("UPDATE accounts SET type='Благородни метали' WHERE cur IN ('XAU','XAG')");
      await run("INSERT OR IGNORE INTO meta VALUES ('metals_kind', '1')");
    }
  })()
    .catch(e => { schema = null; throw e; });
  const sha = s => crypto.createHash('sha256').update(s).digest('hex');
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: env.TZ_NAME || 'Europe/Sofia' }).format(new Date());

  const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => e ? no(e) : ok(k)));
  async function hashPassword(pw) {
    const salt = crypto.randomBytes(16);
    return salt.toString('hex') + ':' + (await scrypt(pw, salt)).toString('hex');
  }
  async function checkPassword(pw, stored) {
    const [salt, hash] = stored.split(':');
    return crypto.timingSafeEqual(await scrypt(pw, Buffer.from(salt, 'hex')), Buffer.from(hash, 'hex'));
  }

  // "I am not a robot": the browser has to do a little work for each attempt, and a hidden field catches simple bots.
  const BITS = Number(env.CAPTCHA_BITS || 14);
  const captchaKey = crypto.randomBytes(32);
  const used = new Map();
  const sign = text => crypto.createHmac('sha256', captchaKey).update(text).digest('hex');
  function challenge() {
    const data = `${Date.now() + 10 * 60e3}.${crypto.randomBytes(12).toString('hex')}`;
    return { challenge: `${data}.${sign(data)}`, bits: BITS };
  }
  function checkHuman(body) {
    const bad = fail(400, 'Потвърди, че не си робот.');
    if (body.website) throw bad;
    const [expires, nonce, mac] = String(body.challenge || '').split('.');
    if (!mac || mac !== sign(`${expires}.${nonce}`) || Number(expires) < Date.now() || used.has(nonce)) throw bad;
    const hash = crypto.createHash('sha256').update(`${body.challenge}.${Number(body.solution)}`).digest();
    if (hash.readUInt32BE(0) >>> (32 - BITS) !== 0) throw bad;
    for (const [k, until] of used) if (until < Date.now()) used.delete(k);
    used.set(nonce, Number(expires));
  }

  const hits = new Map();
  function rateLimit(key, max = 10, windowMs = 15 * 60e3) {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    let h = hits.get(key);
    if (!h || h.until < now) hits.set(key, h = { n: 0, until: now + windowMs });
    if (++h.n > max) throw fail(429, 'Твърде много опити. Опитай по-късно.');
  }

  const fail = (status, message) => Object.assign(new Error(message), { status });
  const cookie = (value, maxAge) => `sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  async function startSession(res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await run('DELETE FROM sessions WHERE expires < ?', Date.now());
    await run('INSERT INTO sessions VALUES (?,?,?)', sha(token), userId, Date.now() + SESSION_MS);
    res.setHeader('Set-Cookie', cookie(token, SESSION_MS / 1000));
  }
  const sessionToken = req => /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
  async function currentUser(req) {
    const t = sessionToken(req);
    const u = t && await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?', sha(t), Date.now());
    // A plan given by hand ends on its date.
    if (u?.pro_until && u.pro_until < today()) {
      await run("UPDATE users SET plan='free', pro_until=NULL WHERE id=?", u.id);
      return { ...u, plan: 'free', pro_until: null };
    }
    // One small write a day: the last day this person was here.
    if (u && u.seen !== today()) await run('UPDATE users SET seen=? WHERE id=?', today(), u.id);
    return u;
  }

  function readRaw(req) {
    return new Promise((ok, no) => {
      const chunks = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > 1e5) { no(fail(413, 'Твърде голяма заявка.')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
      req.on('error', no);
    });
  }

  function credentials(body) {
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw fail(400, 'Невалиден имейл.');
    if (password.length < 8 || password.length > 200) throw fail(400, 'Паролата трябва да е поне 8 знака.');
    return { email, password };
  }

  function accountInput(b) {
    const name = String(b.name || '').trim();
    const balance = Number(b.balance);
    // Besides the listed currencies, a person may name their own (an altcoin, copper): its price in euro is then typed by hand.
    const cur = typeof b.cur === 'string' ? b.cur.trim() : '';
    const rate = cur === 'EUR' ? null : Number(b.rate);
    if (!name || name.length > 60) throw fail(400, 'Въведи име (до 60 знака).');
    if (!TYPES.includes(b.type) || !(CURRENCIES.includes(cur) || (/^[\p{L}\p{N} ._-]{1,12}$/u.test(cur) && !(cur in Object.prototype)))) throw fail(400, 'Невалиден вид или валута.');
    if (b.balance === '' || b.balance == null || !Number.isFinite(balance) || Math.abs(balance) > 1e12) throw fail(400, 'Невалидна сума.');
    if (rate !== null && !(rate > 0 && rate < 1e6)) throw fail(400, 'Въведи курс към евро.');
    return { name, type: b.type, cur, balance, rate };
  }

  // Reference rates of the European Central Bank: how many euro one unit is worth. Cached, and nothing about users is sent.
  const RATES_URL = env.RATES_URL || 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
  let ratesCache = null, ratesUntil = 0;
  async function getEcb() {
    if (RATES_URL === 'off' || Date.now() < ratesUntil) return ratesCache;
    ratesUntil = Date.now() + 10 * 60e3; // after a failure, try again no sooner than this
    try {
      const r = await fetch(RATES_URL, { signal: AbortSignal.timeout(4000) });
      const xml = r.ok ? await r.text() : '';
      const rates = {};
      for (const cur of FIAT) {
        const perEuro = Number(new RegExp(`currency=['"]${cur}['"]\\s+rate=['"]([\\d.]+)['"]`).exec(xml)?.[1]);
        if (perEuro > 0) rates[cur] = Math.round(1e6 / perEuro) / 1e6;
      }
      const date = /time=['"](\d{4}-\d\d-\d\d)['"]/.exec(xml)?.[1];
      if (date && Object.keys(rates).length) { ratesCache = { date, rates }; ratesUntil = Date.now() + 6 * 3600e3; }
    } catch { console.error('ECB rates unavailable'); }
    return ratesCache;
  }
  // Crypto prices in euro from Coinbase's public price list. Also cached, also without anything about users.
  const CRYPTO_URL = env.CRYPTO_URL || (env.RATES_URL ? 'off' : 'https://api.coinbase.com/v2/prices');
  let coins = {}, coinsUntil = 0;
  async function getCoins() {
    if (CRYPTO_URL === 'off' || Date.now() < coinsUntil) return coins;
    coinsUntil = Date.now() + 10 * 60e3;
    await Promise.all(COINS.map(async coin => {
      try {
        const r = await fetch(`${CRYPTO_URL}/${coin}-EUR/spot`, { signal: AbortSignal.timeout(4000) });
        const price = Number(r.ok && (await r.json()).data?.amount);
        if (price > 0 && price < 1e6) coins = { ...coins, [coin]: price };
      } catch { console.error('Crypto price unavailable', coin); }
    }));
    return coins;
  }
  // Gold and silver: dollars per troy ounce from a public price list, turned into euro per gram with the ECB rate.
  const METALS_URL = env.METALS_URL || (env.RATES_URL ? 'off' : 'https://api.gold-api.com');
  let metals = {}, metalsUntil = 0;
  async function getMetals(usd) {
    if (METALS_URL === 'off' || !usd) return metals;
    if (Date.now() < metalsUntil) return metals;
    metalsUntil = Date.now() + 10 * 60e3;
    await Promise.all(METALS.map(async metal => {
      try {
        const r = await fetch(`${METALS_URL}/price/${metal}`, { signal: AbortSignal.timeout(4000) });
        const price = Number(r.ok && (await r.json()).price);
        if (price > 0 && price < 1e6) metals = { ...metals, [metal]: Math.round(price * usd / OUNCE_G * 1e4) / 1e4 };
      } catch { console.error('Metal price unavailable', metal); }
    }));
    return metals;
  }
  async function getRates() {
    const [ecb, crypto] = await Promise.all([getEcb(), getCoins()]);
    return { date: ecb?.date || null, rates: { ...ecb?.rates, ...crypto, ...await getMetals(ecb?.rates.USD) } };
  }
  const withRate = async body => {
    const rate = (await getRates()).rates[body.cur];
    return rate ? { ...body, rate } : body;
  };
  async function refreshRates(userId) {
    const { rates } = await getRates();
    // Write only when a currency this profile holds has moved.
    const held = await all("SELECT DISTINCT cur, rate FROM accounts WHERE user_id=? AND cur<>'EUR'", userId);
    for (const { cur, rate } of held) {
      if (rates[cur] && rates[cur] !== rate) await run('UPDATE accounts SET rate=? WHERE user_id=? AND cur=?', rates[cur], userId, cur);
    }
  }

  function goalInput(b) {
    const name = String(b.name || '').trim().slice(0, 60);
    const target = Number(b.target);
    const due = b.due ? String(b.due) : null;
    if (!(target > 0 && target <= 1e12)) throw fail(400, 'Въведи сума за целта.');
    if (due && !(/^\d{4}-\d\d-\d\d$/.test(due) && !Number.isNaN(Date.parse(due)))) throw fail(400, 'Невалидна дата.');
    return { name, target, due };
  }

  const state = async u => ({
    rates: (await refreshRates(u.id), await getRates()),
    goal: await one('SELECT name,target,due FROM goals WHERE user_id=?', u.id) || null,
    user: { email: u.email, plan: u.plan, until: u.pro_until, portal: billing && Boolean(u.stripe_customer) && !u.pro_until }, billing: canBuy(u),
    revolut: revolut && { link: revolut, price: String(env.PRO_PRICE || '').trim() }, freeLimit: FREE_LIMIT,
    accounts: await all('SELECT id,name,type,cur,balance,rate,updated FROM accounts WHERE user_id=?', u.id),
    snapshots: await all('SELECT date,total FROM snapshots WHERE user_id=? ORDER BY date', u.id),
  });

  async function paddle(method, endpoint, params) {
    const base = env.PADDLE_API || (sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com');
    const r = await fetch(base + endpoint, {
      method, headers: { Authorization: 'Bearer ' + env.PADDLE_API_KEY, 'Content-Type': 'application/json' },
      body: params && JSON.stringify(params), signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    const data = await r?.json().catch(() => null);
    if (!r?.ok) { console.error('Paddle', endpoint, r?.status ?? 'unreachable', data?.error?.code); throw fail(502, 'Плащането не е достъпно в момента.'); }
    return data.data;
  }
  // Marks which profile is paying. The key lives in the database, so changing Paddle keys does not break old subscriptions.
  async function signUser(id) {
    await run("INSERT OR IGNORE INTO meta VALUES ('signing', ?)", crypto.randomBytes(32).toString('hex'));
    const { value } = await one("SELECT value FROM meta WHERE name='signing'");
    return crypto.createHmac('sha256', value).update('user:' + id).digest('hex');
  }

  async function paddleWebhook(raw, header) {
    const parts = String(header || '').split(';').map(p => p.split('='));
    const ts = parts.find(p => p[0] === 'ts')?.[1];
    const expected = crypto.createHmac('sha256', env.PADDLE_WEBHOOK_SECRET).update(`${ts}:${raw}`).digest('hex');
    const valid = parts.some(([k, v]) => k === 'h1' && sha(String(v)) === sha(expected));
    // No age limit: a repeated old event is harmless, because the state is read from Paddle below.
    if (!valid) {
      const why = !ts ? 'липсва подпис от Paddle' : !env.PADDLE_WEBHOOK_SECRET.startsWith('pdl_ntfset_')
        ? 'PADDLE_WEBHOOK_SECRET в Render не започва с pdl_ntfset_' : 'PADDLE_WEBHOOK_SECRET в Render е от друг ключ или е непълен';
      console.error('Paddle webhook:', why);
      throw fail(400, `Невалиден подпис: ${why}.`);
    }
    const { event_type, data } = JSON.parse(raw);
    if (!String(event_type).startsWith('subscription.') || !/^sub_[a-z0-9]+$/.test(data?.id)) return;
    // Events can arrive out of order, so ask Paddle how the subscription stands now.
    const sub = await paddle('GET', '/subscriptions/' + data.id);
    const { user_id, sig } = sub.custom_data || {};
    if (!user_id || sig !== await signUser(user_id)) return console.error('Paddle webhook: subscription without a matching profile', data.id);
    if (['active', 'trialing', 'past_due'].includes(sub.status)) {
      await run("UPDATE users SET plan='pro', stripe_customer=?, pro_until=NULL WHERE id=?", sub.customer_id, Number(user_id));
    } else {
      await run("UPDATE users SET plan='free' WHERE id=? AND stripe_customer=?", Number(user_id), sub.customer_id);
    }
  }

  // Live chat: visitors write on the site, the owner answers with "Reply" in Telegram.
  const hookSecret = chat ? crypto.createHmac('sha256', env.TELEGRAM_BOT_TOKEN).update('webhook').digest('hex') : '';
  async function telegram(method, params) {
    const r = await fetch(`${env.TELEGRAM_API || 'https://api.telegram.org'}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    // The address holds the bot token, so only the status is logged.
    if (!r?.ok) { console.error('Telegram', method, r?.status ?? 'unreachable'); throw fail(502, 'Чатът не е достъпен в момента.'); }
  }
  const say = text => telegram('sendMessage', { chat_id: env.TELEGRAM_CHAT_ID, text });
  const currentChat = async req => {
    const t = /(?:^|;\s*)chat=([a-f0-9]{48})/.exec(req.headers.cookie || '')?.[1];
    return t && one('SELECT id FROM chats WHERE token=?', sha(t));
  };

  async function planCommand([, name, address, months]) {
    const email = address.toLowerCase();
    const u = await one('SELECT id FROM users WHERE email=?', email);
    if (!u) return say(`⚠️ Няма профил с имейл ${email}.`);
    if (name.toLowerCase() === 'free') {
      await run("UPDATE users SET plan='free', pro_until=NULL WHERE id=?", u.id);
      return say(`✅ ${email} е на безплатния план.`);
    }
    const end = new Date(today() + 'T00:00:00Z');
    end.setUTCMonth(end.getUTCMonth() + (Number(months) || 12));
    const until = end.toISOString().slice(0, 10);
    await run("UPDATE users SET plan='pro', pro_until=? WHERE id=?", until, u.id);
    await say(`✅ ${email} е Pro до ${until.split('-').reverse().join('.')}.`);
  }

  async function telegramWebhook(raw, secret) {
    if (sha(String(secret || '')) !== sha(hookSecret)) throw fail(401, 'Forbidden');
    const m = JSON.parse(raw).message;
    if (!m?.text || String(m.chat?.id) !== String(env.TELEGRAM_CHAT_ID)) return;
    const command = /^\/(pro|free)\s+(\S+@\S+)(?:\s+(\d{1,2}))?\s*$/i.exec(m.text);
    if (command) return planCommand(command);
    const id = /\bchat:([a-f0-9]{16})\b/.exec(m.reply_to_message?.text || '')?.[1];
    if (!id) {
      if (!m.text.startsWith('/')) await say('ℹ️ За да отговориш, задръж върху съобщението на посетителя и избери Reply.');
      return;
    }
    if (!(await one('SELECT id FROM chats WHERE id=?', id))) return say('⚠️ Този чат вече е изтрит.');
    await run('INSERT INTO messages(chat,owner,text,at) VALUES (?,1,?,?)', id, m.text.slice(0, 2000), Date.now());
    await run('UPDATE chats SET last=? WHERE id=?', Date.now(), id);
  }

  const routes = {
    'GET /api/chat': async ({ req }) => {
      const c = chat && await currentChat(req);
      const rows = c ? await all('SELECT id,owner,text FROM messages WHERE chat=? ORDER BY id', c.id) : [];
      return { messages: rows.map(r => ({ id: r.id, mine: !r.owner, text: r.text })) };
    },
    'POST /api/chat': async ({ req, res, body, ip }) => {
      if (!chat) throw fail(404, 'Not found');
      if (body.website) return;
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!text) throw fail(400, 'Напиши съобщение.');
      rateLimit('chat:' + ip, 20, 10 * 60e3);
      let c = await currentChat(req), token;
      const id = c ? c.id : crypto.randomBytes(8).toString('hex');
      await say(`💬 Моите пари${c ? '' : ' · нов чат'}\n\n${text}\n\n↩️ Отговори с Reply на това съобщение.\nchat:${id}`);
      if (!c) {
        const old = Date.now() - CHAT_MS;
        await run('DELETE FROM messages WHERE chat IN (SELECT id FROM chats WHERE last<?)', old);
        await run('DELETE FROM chats WHERE last<?', old);
        token = crypto.randomBytes(24).toString('hex');
        await run('INSERT INTO chats VALUES (?,?,?)', id, sha(token), Date.now());
        res.setHeader('Set-Cookie', `chat=${token}; HttpOnly; SameSite=Lax; Path=/api/chat; Max-Age=${CHAT_MS / 1000}${secure ? '; Secure' : ''}`);
      }
      await run('INSERT INTO messages(chat,owner,text,at) VALUES (?,0,?,?)', id, text, Date.now());
      await run('UPDATE chats SET last=? WHERE id=?', Date.now(), id);
    },
    'GET /api/challenge': () => challenge(),
    'GET /api/rates': async () => getRates(),
    // Numbers for the owner only: the key is set in STATS_KEY. Without it the page does not exist.
    'GET /api/stats': async ({ req, ip }) => {
      if (!env.STATS_KEY) throw fail(404, 'Not found');
      rateLimit('stats:' + ip, 30);
      if (!crypto.timingSafeEqual(Buffer.from(sha(String(req.headers['x-stats-key'] || ''))), Buffer.from(sha(env.STATS_KEY)))) throw fail(401, 'Грешен ключ.');
      const ago = n => new Intl.DateTimeFormat('en-CA', { timeZone: env.TZ_NAME || 'Europe/Sofia' }).format(new Date(Date.now() - n * 864e5));
      const n = v => Number(v) || 0;
      const t = await one(`SELECT COUNT(*) AS users,
        SUM(CASE WHEN EXISTS(SELECT 1 FROM accounts a WHERE a.user_id=users.id) THEN 1 ELSE 0 END) AS with_account,
        SUM(CASE WHEN plan='pro' THEN 1 ELSE 0 END) AS pro,
        SUM(CASE WHEN seen>created THEN 1 ELSE 0 END) AS came_back,
        SUM(CASE WHEN seen>=? THEN 1 ELSE 0 END) AS active7 FROM users`, ago(7));
      const old = await one("SELECT COUNT(*) AS users, SUM(CASE WHEN seen>=date(created,'+7 day') THEN 1 ELSE 0 END) AS kept FROM users WHERE created<=?", ago(7));
      const days = await all('SELECT created AS day, COUNT(*) AS n FROM users WHERE created>=? GROUP BY created ORDER BY created', ago(29));
      const refs = await all(`SELECT COALESCE(ref,'(без етикет)') AS ref, COUNT(*) AS users,
        SUM(CASE WHEN EXISTS(SELECT 1 FROM accounts a WHERE a.user_id=users.id) THEN 1 ELSE 0 END) AS with_account FROM users GROUP BY ref ORDER BY users DESC LIMIT 30`);
      return {
        today: today(),
        users: n(t.users), withAccount: n(t.with_account), pro: n(t.pro), cameBack: n(t.came_back), active7: n(t.active7),
        oldUsers: n(old.users), kept7: n(old.kept),
        days: days.map(d => ({ day: d.day, n: n(d.n) })),
        refs: refs.map(r => ({ ref: r.ref, users: n(r.users), withAccount: n(r.with_account) })),
      };
    },
    'GET /api/config': () => ({ freeLimit: FREE_LIMIT, mail, chat, help, paddle: selling ? { token: env.PADDLE_CLIENT_TOKEN, sandbox } : null }),
    'POST /api/register': async ({ body, res, ip }) => {
      rateLimit('reg:' + ip);
      checkHuman(body);
      const { email, password } = credentials(body);
      const pass = await hashPassword(password);
      const ref = /^[\w-]{1,20}$/.test(String(body.ref || '')) ? String(body.ref).toLowerCase() : null;
      const r = await run('INSERT OR IGNORE INTO users(email,pass,created,ref,seen) VALUES (?,?,?,?,?)', email, pass, today(), ref, today());
      if (!r.changes) throw fail(409, 'Вече има регистрация с този имейл.');
      await startSession(res, r.lastId);
    },
    'POST /api/login': async ({ body, res, ip }) => {
      const { email, password } = credentials(body);
      checkHuman(body);
      rateLimit('login:' + ip, 30); rateLimit('login:' + email);
      const u = await one('SELECT * FROM users WHERE email=?', email);
      if (!u || !(await checkPassword(password, u.pass))) throw fail(401, 'Грешен имейл или парола.');
      await startSession(res, u.id);
    },
    'POST /api/logout': async ({ req, res }) => {
      const t = sessionToken(req);
      if (t) await run('DELETE FROM sessions WHERE token=?', sha(t));
      res.setHeader('Set-Cookie', cookie('', 0));
    },
    'POST /api/forgot': async ({ body, ip }) => {
      rateLimit('forgot:' + ip, 5);
      if (!mail) throw fail(503, 'Изпращането на имейли не е настроено.');
      checkHuman(body);
      const u = await one('SELECT * FROM users WHERE email=?', String(body.email || '').trim().toLowerCase());
      if (!u) return; // the same answer, so that nobody can probe which emails exist
      const token = crypto.randomBytes(32).toString('hex');
      await run('DELETE FROM resets WHERE user_id=?', u.id);
      await run('INSERT INTO resets VALUES (?,?,?)', sha(token), u.id, Date.now() + 3600e3);
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.MAIL_FROM, to: u.email, subject: 'Нова парола за Моите пари',
          text: `Отвори този адрес до 1 час, за да зададеш нова парола:\n${APP_URL}/#reset=${token}` }),
      });
      if (!r.ok) console.error('Mail error', r.status);
    },
    'POST /api/reset': async ({ body, ip, res }) => {
      rateLimit('reset:' + ip);
      const password = String(body.password || '');
      if (password.length < 8 || password.length > 200) throw fail(400, 'Паролата трябва да е поне 8 знака.');
      const pass = await hashPassword(password);
      const row = await one('SELECT * FROM resets WHERE token=? AND expires>?', sha(String(body.token || '')), Date.now());
      if (!row) throw fail(400, 'Връзката е невалидна или изтекла.');
      await run('UPDATE users SET pass=? WHERE id=?', pass, row.user_id);
      await run('DELETE FROM resets WHERE user_id=?', row.user_id);
      await run('DELETE FROM sessions WHERE user_id=?', row.user_id);
      await startSession(res, row.user_id);
    },
  };

  const authed = {
    'GET /api/state': ({ user }) => state(user),
    'PUT /api/goal': async ({ user, body }) => {
      const g = goalInput(body);
      await run('INSERT INTO goals VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET name=excluded.name, target=excluded.target, due=excluded.due',
        user.id, g.name, g.target, g.due);
    },
    'DELETE /api/goal': async ({ user }) => { await run('DELETE FROM goals WHERE user_id=?', user.id); },
    'POST /api/accounts': async ({ user, body }) => {
      const a = accountInput(await withRate(body));
      const r = await run(`INSERT INTO accounts(user_id,name,type,cur,balance,rate,updated) SELECT ?,?,?,?,?,?,?
        WHERE ? = 'pro' OR ? = 0 OR (SELECT COUNT(*) FROM accounts WHERE user_id=?) < ?`,
        user.id, a.name, a.type, a.cur, a.balance, a.rate, today(), user.plan, FREE_LIMIT, user.id, FREE_LIMIT);
      if (!r.changes) throw fail(402, `Безплатният план е до ${FREE_LIMIT} сметки.`);
    },
    'PUT /api/accounts/:id': async ({ user, body, id }) => {
      const a = accountInput(await withRate(body));
      const r = await run('UPDATE accounts SET name=?,type=?,cur=?,balance=?,rate=?,updated=? WHERE id=? AND user_id=?',
        a.name, a.type, a.cur, a.balance, a.rate, today(), id, user.id);
      if (!r.changes) throw fail(404, 'Няма такава сметка.');
    },
    'DELETE /api/accounts/:id': async ({ user, id }) => { await run('DELETE FROM accounts WHERE id=? AND user_id=?', id, user.id); },
    'POST /api/snapshots': async ({ user }) => {
      await refreshRates(user.id);
      const rows = await all('SELECT cur,balance,rate FROM accounts WHERE user_id=?', user.id);
      if (!rows.length) throw fail(400, 'Първо добави сметка.');
      const total = Math.round(rows.reduce((s, a) => s + a.balance * (a.cur === 'EUR' ? 1 : a.rate), 0) * 100) / 100;
      await run('INSERT INTO snapshots VALUES (?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET total=excluded.total', user.id, today(), total);
    },
    'DELETE /api/snapshots/:date': async ({ user, id }) => { await run('DELETE FROM snapshots WHERE user_id=? AND date=?', user.id, id); },
    'GET /api/export': async ({ user }) => ({ email: user.email, ...(await state(user)) }),
    'POST /api/password': async ({ user, body, res }) => {
      rateLimit('pass:' + user.id);
      if (!(await checkPassword(String(body.current || ''), user.pass))) throw fail(401, 'Грешна сегашна парола.');
      const password = String(body.password || '');
      if (password.length < 8 || password.length > 200) throw fail(400, 'Паролата трябва да е поне 8 знака.');
      await run('UPDATE users SET pass=? WHERE id=?', await hashPassword(password), user.id);
      // Every other device is signed out; this one gets a fresh session.
      await run('DELETE FROM resets WHERE user_id=?', user.id);
      await run('DELETE FROM sessions WHERE user_id=?', user.id);
      await startSession(res, user.id);
    },
    'POST /api/delete-me': async ({ user, body, res }) => {
      rateLimit('del:' + user.id);
      if (!(await checkPassword(String(body.password || ''), user.pass))) throw fail(401, 'Грешна парола.');
      if (user.plan === 'pro' && user.stripe_customer && !user.pro_until) throw fail(409, 'Първо прекрати абонамента от „Управление на абонамента“.');
      for (const table of ['sessions', 'resets', 'accounts', 'snapshots', 'goals']) await run(`DELETE FROM ${table} WHERE user_id=?`, user.id);
      await run('DELETE FROM users WHERE id=?', user.id);
      res.setHeader('Set-Cookie', cookie('', 0));
    },
    'POST /api/revolut-paid': async ({ user }) => {
      if (!revolut) throw fail(404, 'Not found');
      rateLimit('revolut:' + user.id, 3, 60 * 60e3);
      await say(`💶 Моите пари: ${user.email} казва, че е платил с Revolut.\nПровери в Revolut и ако парите са там, изпрати:\n\n/pro ${user.email}`);
    },
    'POST /api/checkout': async ({ user }) => {
      if (!canBuy(user)) throw fail(503, 'Плащанията още не са включени.');
      if (user.plan === 'pro') throw fail(409, 'Вече си с Pro план.');
      // stripe_customer holds the Paddle customer id; the column keeps its first name.
      const t = await paddle('POST', '/transactions', {
        items: [{ price_id: env.PADDLE_PRICE_ID, quantity: 1 }],
        custom_data: { user_id: String(user.id), sig: await signUser(user.id) },
        ...(user.stripe_customer && { customer_id: user.stripe_customer }),
      });
      return { url: t.checkout.url };
    },
    'POST /api/portal': async ({ user }) => {
      if (!billing || !user.stripe_customer) throw fail(503, 'Няма активен абонамент.');
      const s = await paddle('POST', `/customers/${user.stripe_customer}/portal-sessions`, {});
      return { url: s.urls.general.overview };
    },
  };

  const files = {
    '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/icons.js': ['icons.js', 'text/javascript'], '/help.js': ['help.js', 'text/javascript'], '/background.js': ['background.js', 'text/javascript'], '/chat.js': ['chat.js', 'text/javascript'],
    '/style.css': ['style.css', 'text/css'], '/stats': ['stats.html', 'text/html'], '/stats.js': ['stats.js', 'text/javascript'], '/pay': ['pay.html', 'text/html'], '/pay.js': ['pay.js', 'text/javascript'], '/privacy': ['privacy.html', 'text/html'],
    '/site.webmanifest': ['site.webmanifest', 'application/manifest+json'], '/favicon.ico': ['favicon.ico', 'image/x-icon'],
  };
  for (const name of ['favicon-16x16', 'favicon-32x32', 'favicon-48x48', 'apple-touch-icon', 'android-chrome-192x192', 'android-chrome-512x512']) {
    files[`/${name}.png`] = [name + '.png', 'image/png'];
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-src https://www.youtube-nocookie.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      const url = req.url.split('?')[0];
      // Uptime monitors send HEAD. It is answered like GET, and Node leaves out the body.
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      if (method === 'GET' && url === '/bg.mp4') {
        // Safari plays video only when the server can send parts of the file.
        const video = keptFile('bg.mp4').body;
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${video.length}` }); return res.end(); }
        res.writeHead(range ? 206 : 200, {
          'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'public, max-age=3600',
          ...(range && { 'Content-Range': `bytes ${start}-${end}/${video.length}` }),
        });
        return res.end(video.subarray(start, end + 1));
      }
      const thumb = method === 'GET' && /^\/thumb\/([\w-]{11})\.jpg$/.exec(url)?.[1];
      if (thumb && listed.has(thumb)) {
        const image = await thumbnail(thumb);
        if (!image) return send(404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
        return res.end(image);
      }
      if (method === 'GET' && files[url]) {
        const [file, type] = files[url];
        if (url === '/pay') {
          // Only the payment page may load Paddle. Paddle checks which site opens it by the Referer.
          res.setHeader('Content-Security-Policy', "default-src 'self' https://*.paddle.com; style-src 'self' 'unsafe-inline' https://*.paddle.com; img-src 'self' data: https://*.paddle.com; frame-ancestors 'none'; base-uri 'none'");
          res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        }
        // Pages and scripts are checked again on every visit (cheap: the ETag says "unchanged"), so a new version is never hidden behind an old copy.
        return sendKept(req, res, file, type, type.startsWith('image/') ? 'public, max-age=86400' : 'no-cache');
      }
      if (url === '/api/paddle-webhook' && req.method === 'POST') {
        if (!billing) throw fail(404, 'Not found');
        await ready();
        await paddleWebhook(await readRaw(req), req.headers['paddle-signature']);
        return send(200, { ok: true });
      }
      if (url === '/api/telegram' && req.method === 'POST') {
        if (!chat) throw fail(404, 'Not found');
        await ready();
        await telegramWebhook(await readRaw(req), req.headers['x-telegram-bot-api-secret-token']);
        return send(200, { ok: true });
      }
      const m = /^(\/api\/(?:accounts|snapshots))\/([\d-]+)$/.exec(url);
      const key = `${method} ${m ? m[1] + (m[1].endsWith('accounts') ? '/:id' : '/:date') : url}`;
      const handler = routes[key] || authed[key];
      if (!handler) throw fail(404, 'Not found');

      let body = {};
      if (method !== 'GET') {
        // A custom header cannot be sent cross-site without CORS, which this server never grants.
        if (req.headers['x-app'] !== '1') throw fail(403, 'Forbidden');
        const raw = await readRaw(req);
        if (raw) { try { body = JSON.parse(raw) || {}; } catch { throw fail(400, 'Невалидни данни.'); } }
      }
      // Behind a reverse proxy set TRUST_PROXY=1, so that the limit is per visitor.
      // Render serves through Cloudflare, which sets the visitor's address in this header.
      const ip = (env.RENDER && req.headers['cf-connecting-ip']) || (env.TRUST_PROXY === '1'
        ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()
        : req.socket.remoteAddress);
      const open = url === '/api/config' || url === '/api/challenge';
      if (!open) await ready();
      const user = open ? null : await currentUser(req);
      if (authed[key] && !user) throw fail(401, 'Влез в профила си.');
      send(200, (await handler({ req, res, body, user, ip, id: m?.[2] })) || { ok: true });
    } catch (e) {
      if (!e.status) console.error(e);
      if (!res.headersSent) send(e.status || 500, { error: e.status ? e.message : 'Нещо се обърка.' });
    }
  });
  server.on('close', () => db.close());
  // Tells Telegram where to deliver the owner's replies.
  server.connectChat = async () => {
    if (!chat || !secure) return;
    await telegram('setWebhook', { url: APP_URL + '/api/telegram', secret_token: hookSecret, allowed_updates: ['message'] });
  };
  return server;
}

module.exports = { createApp };
if (require.main === module) {
  const port = process.env.PORT || 3000;
  const app = createApp();
  app.listen(port, () => console.log('Моите пари: http://localhost:' + port));
  app.connectChat().catch(() => {});
}
