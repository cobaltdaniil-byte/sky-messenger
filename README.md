# SKY Messenger

Рабочее название самостоятельного мессенджера SKY. Репозиторий приватный.

## Текущий статус — 7 декабря 2026 г.

Проект находится в активной разработке конечного продукта. Текущая рабочая ветка — `feature/account-registration`; PR #1 открыт как Draft против `main`. Production Worker и production D1 не изменяются этой веткой.

В рабочей ветке уже реализованы и покрыты автоматическими тестами:
- OPAQUE registration/login server flow и клиентские helpers с обязательным pinning публичного ключа;
- локальные key envelopes и recovery phrase helpers;
- защищённые web-сессии, device identity и регистрация устройств;
- контакты и direct conversations;
- MLS group state manager, защищённый локальный vault, публикация/claim KeyPackage, Commit/Welcome и восстановление незавершённых приглашений;
- доставка зашифрованных MLS-сообщений, история, retry из durable outbox и пагинация доставок;
- PWA composer и отображение сообщений, зависящие от реального присоединения устройства к MLS группе.

Последняя подтверждённая полная проверка перед этим документационным обновлением — GitHub Actions run #332: **136/136 Node tests**, TypeScript, миграционные проверки и Wrangler Worker dry-run завершились успешно. Dry-run не является production deployment или доказательством работы на реальной Cloudflare D1.

**SKY пока не является готовым продуктом и не готов к production-релизу.** Не выполнены live end-to-end испытания двух независимых браузеров через реальный Worker + D1; локальная Worker/D1 конфигурация и локальные OPAQUE secrets ещё не запускались и не проверялись; нет подтверждения production bindings/secrets/backups/monitoring; реальные Android/iPhone устройства и независимый security review остаются release gates. Истории, звонки, боты и административные функции также не должны считаться реализованными только на основании архитектурной схемы.

Никакая текущая сборка или тестовый сценарий не выдаётся за работающий публичный мессенджер.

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
