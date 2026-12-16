# Моите пари (SaaS)

Посетител без регистрация може да пробва приложението; данните му изчезват при презареждане.

## Пускане на твоя компютър
Нужен е Node.js 22.13 или по-нов. Няма външни пакети.

    npm start        # http://localhost:3000
    npm test

## Пускане на платен сървър
1. Вземи сървър с постоянен диск (VPS, Render, Railway, Fly.io) и домейн.
2. Качи папката и пусни с Docker; монтирай диск на `/data`.
3. Задай променливите от `.env.example` (`APP_URL` с https).
4. Прави ежедневно резервно копие на `/data`.

## Безплатно в интернет: Render + Turso
1. В turso.tech създай база; вземи нейния URL и token.
2. В render.com избери New → Blueprint и посочи това хранилище.
3. Въведи `TURSO_DATABASE_URL` и `TURSO_AUTH_TOKEN`, когато Render ги поиска.
4. По желание: в UptimeRobot добави монитор към `https://<адреса>/api/config` на 5 минути.

Без двете променливи приложението не тръгва в Render, за да не се губят данни.

## Видео помощ
Видеата са в `help.json`. Празен списък `[]` скрива прозорчето.

    [
      { "title": "Как се ползва", "url": "https://youtube.com/shorts/ID1" },
      { "title": "Регистрация", "url": "https://youtube.com/shorts/ID2", "screen": "register" },
      { "title": "Твоите сметки", "url": "https://youtu.be/ID3", "screen": "app", "wide": true }
    ]

`screen`: `guest` (без регистрация), `register`, `login`, `app` (след вход), `privacy`.
Екран със свои видеа показва само тях; останалите показват видеата без `screen`.
`wide`: за хоризонтално видео. На `privacy` прозорчето излиза само ако добавиш
`<script src="/help.js"></script>` в `public/privacy.html`.

## Плащания (Paddle)
Бутонът за карта се показва само при `PADDLE_ON=1`.

Първо в тестовия профил (sandbox-vendors.paddle.com):
1. Catalog: продукт "Pro" с абонаментна цена. Копирай Price ID (`pri_...`).
2. Checkout settings: Default payment link = `APP_URL/pay`.
3. Developer tools, Authentication: API key и client-side token (`test_...`).
4. Developer tools, Notifications: `APP_URL/api/paddle-webhook` за всички `subscription.*` събития. Копирай secret key.
5. Задай променливите от `.env.example`, `PADDLE_TEST_EMAIL` е имейлът на твоя профил.

Преди истински ключове: одобрен домейн в Paddle, цени, общи условия и правила за връщане на пари на сайта.

## Планове
Всичко е безплатно и без ограничение. По желание се дарява през линка `REVOLUT_LINK`. Ако `FREE_LIMIT` е над 0, безплатният план е до толкова сметки, а Pro е без ограничение.

## Още не е направено
Потвърждаване на имейл, автоматично изтегляне на салда от банки и IBKR,
автоматични валутни курсове, месечни напомняния, работа на повече от един сървър.
