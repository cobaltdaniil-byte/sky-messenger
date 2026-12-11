# SKY Messenger

Рабочее название самостоятельного мессенджера SKY. Репозиторий приватный.

## Текущий статус — 8 декабря 2026 г.

Проект находится в активной разработке конечного продукта. Рабочая ветка — `feature/account-registration`; PR #1 открыт как Draft против `main`. Production Worker и production D1 этой веткой не изменяются.

В feature-ветке реализованы и покрыты автоматическими тестами:
- OPAQUE registration/login и клиентская проверка закреплённого server public key;
- локальные password/recovery/private-profile envelopes и BIP-39 recovery phrase;
- защищённые cookie-сессии, регистрация и проверка device identity;
- контакты, direct conversations и Worker API для непрозрачной MLS доставки;
- MLS group manager, локальный зашифрованный vault, KeyPackage publish/claim, Commit/Welcome, durable outbox/inbox и invitation recovery;
- PWA auth/recovery flow, composer и отображение сообщений для устройства, реально присоединённого к MLS-группе;
- автоматическое восстановление доверенной браузерной сессии после перезагрузки через HttpOnly cookie + неэкспортируемый CryptoKey в IndexedDB;
- local Worker + настоящая локальная D1 проверка OPAQUE registration/login и двухпользовательского MLS transport;
- Chromium PWA E2E для регистрации, recovery phrase, legacy recovery enrollment, clean-context recovery, device identity restore, logout и отдельного clean second-browser encrypted history restore.

Последняя подтверждённая полная проверка — GitHub Actions **PR #564** (`47782584660`) и **push #563** (`47782574884`) на code HEAD `639d0679ff92fb64c4a0734c77fd54c8af113bc0`; оба запуска завершились **SUCCESS**. Прошли **179/179 Node tests**, TypeScript, D1/SQLite migration checks, Wrangler Worker dry-run, local Worker+D1 MLS E2E, local Worker+D1 OPAQUE E2E и Chromium PWA E2E. В local Worker+D1 backup E2E проверены signed multipart upload, повтор чанка, восстановление после прерванной отправки и download 3 completed history records. Дополнительно clean second-browser E2E подтвердил восстановление того же remote encrypted snapshot в новом Chromium BrowserContext без предварительных cookies, IndexedDB и localStorage: проверены manifest signature, chunks, digest, AAD и запись 3 records в новую IndexedDB. Для этой проверки test-only local proxy передаёт ephemeral session только локальному Worker; production Secure cookie не ослаблялась. Wrangler dry-run не является production deployment. Остаются неблокирующие предупреждения о JS chunk больше 500 KiB и устаревших Node 20 GitHub Actions.

Реализованы bounded binary history archive codec, отдельный AES-GCM/HKDF purpose с account/snapshot/revision AAD, IndexedDB active archive и отдельный pending-upload store, D1 staging/active/chunk storage, Worker upload/chunk/finalize/download endpoints, клиентский API и ручные кнопки резервного копирования в PWA. Клиент подписывает manifest активным MLS device, отправляет только opaque ciphertext, проверяет подпись, размеры и общий SHA-256, затем расшифровывает и проверяет AAD при восстановлении. Pending upload хранит только encrypted envelope, canonical manifest и подпись; после повторного входа **на том же зарегистрированном устройстве** клиент проверяет подпись/контекст/digest и продолжает отправлять тот же snapshot. Если сервер уже активировал этот snapshot, клиент распознаёт потерянный ответ финализации и очищает pending. Pending локальная запись хранится до 7 дней; конфликт с более новой серверной ревизией не маскируется — pending удаляется и требуется новая попытка. 

**Ещё не закончено:** подключение восстановленного архива к интерфейсу реальной переписки нового устройства после безопасного MLS group rejoin и полный пользовательский сценарий phrase recovery → вход → восстановление истории на втором устройстве. Автоматизированный clean second-browser E2E уже проверяет получение и криптографическую проверку remote archive в новом Chromium BrowserContext, но это отдельный backup fixture, а не полный PWA login/recovery journey. Тестовый proxy передаёт временную сессию только локальному Worker; он не изменяет production cookie. Старые MLS ratchets/ClientState не импортируются, новый device должен выполнить отдельный безопасный group rejoin и не может продолжить старую MLS-группу только по recovery phrase.

**SKY пока не является готовым продуктом и не готов к production-релизу.** Не завершены production security review, production bindings/secrets, backups/monitoring, Android/iPhone target validation, полный чистый browser-to-browser пользовательский сценарий и остальные возможности спецификации (включая Stories, звонки, ботов и администрирование).

Cloudflare Workers Builds preview для синхронизирующего commit `c257ddefd030be62d2fced3bccaddbc855cd922a` сообщил Failed / Not deployed. Это отдельная проверка Cloudflare, не GitHub Actions; deployment не состоялся. Причина должна быть разобрана до merge/release.

Никакая текущая сборка или тестовый сценарий не выдаётся за работающий публичный мессенджер.

## Автоматическое восстановление доверенной веб-сессии

В feature-ветке PWA поддерживает необязательное запоминание личного браузера: после успешного входа, регистрации или восстановления аккаунта клиент может сохранить в IndexedDB **неэкспортируемый HKDF CryptoKey** и account-bound зашифрованную проверку. При следующем открытии сначала проверяется HttpOnly cookie через `GET /api/v1/auth/me`, затем локальный ключ и зарегистрированное устройство. Пароль, OPAQUE export key и recovery phrase в IndexedDB не записываются. По умолчанию опция выключена; пользователь явно включает её на экране авторизации.

Ручной выход удаляет сохранённый ключ этого аккаунта из IndexedDB и завершает серверную cookie-сессию. При истёкшей/отозванной cookie локальный ключ сам по себе не даёт доступ к API. Неэкспортируемость CryptoKey не защищает от вредоносного same-origin JavaScript или XSS: такой код потенциально может использовать ключ через WebCrypto. Поэтому запоминать следует только собственный защищённый браузер; функция не заменяет блокировку устройства и аудит клиента.

## Технологии текущего этапа

- Cloudflare Workers — API.
- Vite 8.4.1 — сборка PWA-клиента в `dist`.
- Workers Static Assets — выдача собранного Vite-клиента.
- TypeScript — серверный код.
- D1 — используется в изолированных local Worker+D1 интеграционных тестах; production database/binding ещё не настроены.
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
- `docs/MLS_HISTORY_BACKUP_CONTRACT.md` — проектный контракт зашифрованного восстановления истории.

## Принципы

1. Не заявлять, что функция реализована, пока она не написана и не проверена.
2. Не включать plaintext переписок, пароли, телефоны и секреты в серверные хранилища и логи.
3. Не добавлять реальные секреты, ключи подписи или `.dev.vars` в Git.
4. Не подключать платные ресурсы без отдельного согласования владельца.
5. Не ослаблять E2EE ради совместимости или удобства.
6. Перед каждым существенным изменением сверять документы, тесты и влияние на бесплатные квоты.
