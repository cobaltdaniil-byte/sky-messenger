# SKY Messenger

Рабочее название самостоятельного мессенджера SKY. Репозиторий приватный.

## Текущий статус

Первый Cloudflare Worker развёрнут и доступен по адресу:

https://sky-messenger.sky-messenger.workers.dev

Ветка `feature/account-registration` содержит серверную основу OPAQUE, D1-миграцию, PWA-каркас, BIP-39 helper и клиентский OPAQUE handshake с проверкой build-time pin. **Это ещё не готовая регистрация:** публичный ключ не настроен в сборке, клиентские формы не подключены к API, envelopes и D1/Worker Secrets не настроены.

Переписки, E2EE сообщений, контакты, истории, звонки, боты и административная панель пока не реализованы.

## Технологии текущего этапа

- Cloudflare Workers — API.
- Vite 8.4.1 — сборка PWA-клиента в `dist`.
- Workers Static Assets — выдача собранного Vite-клиента.
- TypeScript — серверный код.
- D1 — будущая база аккаунтов; binding пока не создан.
- `@serenity-kit/opaque` 1.1.0 — протокол парольной аутентификации OPAQUE.
- `@scure/bip39` 2.4.0 — локальная генерация и проверка 12-словной recovery phrase.
- Wrangler — локальная разработка, dry-run сборка и деплой.
- Node.js Test Runner — модульные тесты.
- GitHub Actions — типы, тесты и проверка сборки Worker.

## Локальная работа

Требуется Node.js 22 или новее.

```bash
npm install
npm run worker:dev
```

Во втором терминале запусти клиентский dev-сервер:

```bash
npm run dev
```

Vite работает на порту 5173 и проксирует `/api/*` и `/health` к локальному Worker на порту 8787. Для локального OPAQUE-клиента используй `.env.local`; пример есть в `.env.example`.

Проверки:

```bash
npm run check
```

`npm run check` включает TypeScript, тесты OPAQUE и BIP-39, проверку D1/SQLite, Vite production build и безопасную Wrangler dry-run сборку Worker. Проверка не публикует Worker.

Деплой (не выполнять без отдельного согласования):

```bash
npm run deploy
```

## Технические маршруты

- `GET /health` — проверка доступности Worker.
- `GET /api/v1/status` — статус функций и конфигурации.
- `POST /api/v1/auth/registration/start` — начало OPAQUE-регистрации.
- `POST /api/v1/auth/registration/finish` — завершение регистрации и создание сессии.
- `POST /api/v1/auth/login/start` — начало OPAQUE-входа.
- `POST /api/v1/auth/login/finish` — завершение входа и создание сессии.
- `GET /api/v1/auth/me` — текущий аккаунт по HttpOnly-cookie.
- `POST /api/v1/auth/logout` — завершение сессии.

Auth API возвращает `503`, пока не настроены D1 и обязательные Worker Secrets. Это намеренный fail-closed режим. OPAQUE-клиент также закрыт, если при Vite-сборке не задан `VITE_OPAQUE_SERVER_PUBLIC_KEY`. Эта переменная содержит только публичный ключ; никогда не помещай в переменные `VITE_*` секреты сервера, пароли или токены. Не отправляй реальные пользовательские данные до завершения настройки и клиентской реализации.

## Документы проекта

- `docs/SKY_PRODUCT_SPEC.md` — спецификация продукта.
- `docs/SKY_TECHNICAL_ARCHITECTURE.md` — техническая архитектура.
- `docs/SKY_THREAT_MODEL.md` — модель угроз.
- `docs/AUTH_SETUP.md` — настройка OPAQUE и D1.
- `docs/BOOTSTRAP_STATUS.md` — состояние развёртывания и этапов.
- `docs/SECURITY_BASELINE.md` — минимальные требования безопасности.

## Принципы

1. Не заявлять, что функция реализована, пока она не написана и не проверена.
2. Не включать plaintext переписок, пароли, телефоны и секреты в серверные хранилища и логи.
3. Не добавлять реальные секреты, ключи подписи или `.dev.vars` в Git.
4. Не подключать платные ресурсы без отдельного согласования владельца.
5. Не ослаблять E2EE ради совместимости или удобства.
6. Перед каждым существенным изменением сверять документы, тесты и влияние на бесплатные квоты.
