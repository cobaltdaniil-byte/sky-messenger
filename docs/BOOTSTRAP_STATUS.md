# SKY — статус начального каркаса и авторизации

Дата: 6 декабря 2026 г.

## Production Worker на main

Первый Worker успешно развёрнут вручную через Cloudflare Workers Builds:

- Worker: sky-messenger.
- URL: https://sky-messenger.sky-messenger.workers.dev
- Version ID первого деплоя: de35ca4e-1c4f-453b-a7c9-4db99ba5acc6.
- Статические ресурсы /index.html и /favicon.svg загружены.
- Пользователь подтвердил открытие главной страницы и технического ответа /health.

Этот production Worker пока остаётся начальной оболочкой. Успешный деплой не означает, что регистрация, переписки или E2EE готовы.

## Ветка account-registration

Ветка feature/account-registration подготовлена для первого серверного модуля:

- OPAQUE registration/login protocol foundation.
- D1 migration migrations/0001_auth.sql.
- HMAC-индекс скрытого логина и rate limiting.
- Фиктивная OPAQUE-запись для неизвестных логинов.
- Первоначальный owner bootstrap (публичный ID 1).
- Secure/HttpOnly/SameSite session cookie.
- Требование к клиентским зашифрованным envelopes.
- Тесты OPAQUE handshake и закрытого состояния без D1.

Ветка не является production-релизом, пока не проверены GitHub Actions и Cloudflare Worker dry-run bundle.

## Что намеренно ещё не создано в Cloudflare

- D1 database и binding.
- Worker Secrets OPAQUE_SERVER_SETUP, OPAQUE_DUMMY_REGISTRATION_RECORD, AUTH_INDEX_SECRET, OWNER_BOOTSTRAP_TOKEN.
- Клиентский pin OPAQUE_SERVER_PUBLIC_KEY.

Никакие платные сервисы и базы этой веткой автоматически не создаются.

## Проверка OPAQUE-основы в feature/account-registration

- Ветка: `feature/account-registration`.
- Последний проверенный commit: `67881ee3b9e9fdbe7a06f66332e769055f7ee6a4`.
- Pull request: #1 (draft), без слияния в `main`.
- npm-пакет `@serenity-kit/opaque`: опубликованная версия `1.1.0`.
- GitHub Actions: успешно, TypeScript + 10 тестов + Wrangler dry-run Worker bundle.
- Проверен полный тестовый OPAQUE register/login handshake; client и server получают одинаковый session key.
- Проверен отказ клиентского входа с неверным паролем.
- Wrangler dry-run успешно собрал Worker с OPAQUE dependency, публикации не было.

**Отдельная проверка Cloudflare Workers Builds:** GitHub check для PR завершился ошибкой. GitHub показывает ссылку на dashboard build, но не предоставляет причину в доступном отчёте. Это не GitHub Actions и не означает, что текущий production Worker был заменён. До выяснения причины PR остаётся открытым, в `main` не сливается и production не обновляется.

## Следующий этап

1. Проверить npm run check через GitHub Actions в feature PR.
2. Исправить ошибки сборки/совместимости OPAQUE с Cloudflare Workers, если они обнаружатся.
3. Подготовить клиентский PWA экран регистрации и локальное шифрование конвертов.
4. После отдельного согласования создать D1, добавить binding и применить миграцию.
5. Сгенерировать и безопасно сохранить Worker Secrets.
6. Проверить регистрацию и вход на тестовых аккаунтах.
7. Только после тестов рассматривать слияние в main и production deploy.

## Бюджет и безопасность

- Никаких платных ресурсов без отдельного согласования владельца.
- Никаких реальных паролей, телефонов, токенов, секретов и приватных ключей в Git.
- Никаких plaintext сообщений или медиа в серверной базе и логах.


## Checkpoint после восстановления статических ресурсов — 6 декабря 2026 г.

- Текущая ветка: `feature/account-registration`.
- Текущий подтверждённый commit на момент записи: `439f776830353071164ed183035861de8a85d51a`.
- PR #1 остаётся открытым черновиком; base — `main`; слияния не было.
- Commit `f3a8cd7` удалил `public/index.html`, а `70c20f1` удалил `public/favicon.svg`; вместо них Vite-клиент в дереве ветки не появился.
- Commit `f1c661e` восстановил эти два статических файла из `main`, чтобы Worker снова имел корректный assets directory. Это временная стартовая страница, не PWA и не экран регистрации.
- GitHub Actions run #9 (`47650292490`) для commit `439f776830353071164ed183035861de8a85d51a` завершился успешно: TypeScript, 10 тестов, D1/SQLite migration check и Wrangler dry-run.
- Предыдущий run #7 завершился ошибкой из-за отсутствующей папки `public`; эта конкретная причина устранена восстановлением каталога.
- Check `Workers Builds: sky-messenger` для commit `439f776830353071164ed183035861de8a85d51a` завершился ошибкой 6 декабря 2026 г. в 12:38:33 UTC (check run `146084939202`). В доступном GitHub check нет лога/аннотаций с причиной; до выяснения не считать Cloudflare preview/build подтверждённым. Это отдельный статус от успешного GitHub Actions run #9.
- Production `main` и его Worker не изменялись этим восстановлением; PR не слит и deployment-команда не запускалась.
- Ветка содержит серверную OPAQUE-основу, миграцию D1 и восстановленную стартовую страницу `public/`. Реального PWA-клиента, Vite-конфигурации, client-side OPAQUE public-key pinning, локального шифрования key envelopes и 12-словного восстановления в текущем дереве нет.
- D1 binding и Worker Secrets не создавались; регистрация намеренно остаётся выключенной.

### Следующий незавершённый этап

1. Разобрать причину Cloudflare Workers Builds failure отдельно от успешного GitHub Actions CI.
2. Реализовать клиентскую регистрацию/вход и согласованный PWA UI отдельными малыми коммитами, не заявляя готовность до проверки.
3. Реализовать клиентское шифрование конвертов и закрепление OPAQUE server public key; тестировать восстановление до подключения реальных пользователей.
4. Только после проверки и отдельного согласования создавать D1 binding/Secrets и включать регистрацию.


## Checkpoint: Vite PWA shell и BIP-39 helper — 6 декабря 2026 г.

- Ветка: `feature/account-registration`; PR #1 остаётся draft, base `main`; слияния не было.
- Текущий кодовый commit: `48399fc1ffc1e12a763173fd33aaab99c44299d0`.
- Коммит `58fb98c`: Vite 8.4.1, клиентский экран входа/регистрации, PWA manifest, service worker, сборка в `dist`; `wrangler.jsonc` использует `dist`.
- Коммит `48399fc`: `@scure/bip39@2.4.0`, локальный генератор 12-словной English BIP-39 phrase, проверка полного checksum и первичная проверка слов №3, №5 и №11.
- GitHub Actions run #14 (`47651743960`) успешно завершился для `48399fc`: TypeScript, 14/14 тестов, D1/SQLite checks и Vite + Wrangler dry-run.
- Wrangler dry-run собрал Worker и прочитал 7 статических ресурсов из `dist`; деплоя не было.
- Cloudflare Workers Builds check для более раннего коммита `58fb98c` завершился ошибкой без доступных логов/аннотаций. Это отдельная проверка от успешного GitHub Actions; по текущему коммиту отдельного Cloudflare check в GitHub пока не видно.
- PWA UI существует, но вход и регистрация отключены. OPAQUE client flow, pinning ключа сервера и локальное шифрование envelopes не реализованы.
- BIP-39 helper не создаёт KDF или ключевые конверты. Точная схема recovery backup key остаётся открытой до криптографической проверки.
- D1 binding и Worker Secrets по-прежнему не создавались; регистрация выключена.
- `main` и production Worker не изменялись.

### Следующий незакрытый этап

1. Создать клиентский OPAQUE модуль с обязательной проверкой закреплённого `OPAQUE_SERVER_PUBLIC_KEY` до отправки завершающих сообщений.
2. Согласовать и реализовать с тестами схему password/recovery/private-profile envelopes и KDF; recovery phrase не должна отправляться серверу.
3. Подключить PWA формы к API только после завершения пунктов 1–2.
4. После тестов и отдельного согласования создать D1 binding/Worker Secrets и включать регистрацию.


## Checkpoint: OPAQUE client key pin — 6 декабря 2026 г.

- Последний проверенный кодовый commit: `80efac19bf5a1afea1d32765711424cc12fb671b`.
- Ветка `feature/account-registration`; PR #1 открыт как draft против `main`; слияния не было.
- `src/client/opaque-client.ts` теперь получает pin только из `VITE_OPAQUE_SERVER_PUBLIC_KEY` на этапе Vite build. Передача пользовательского pin аргументом удалена.
- OPAQUE-клиент закрыт при пустом pin; ключ ответа проверяется до завершения handshake и дополнительно сверяется с ключом, возвращённым библиотекой.
- GitHub Actions run #17 (`47652124344`) успешно завершился: 17/17 Node-тестов, TypeScript, SQLite/D1 checks, Vite build и Wrangler dry-run.
- Wrangler dry-run прочитал 7 файлов из `dist`; Worker не публиковался.
- Cloudflare Workers Builds check `146090393846` завершился ошибкой без доступного лога/аннотаций. Это не GitHub Actions и не подтверждение публикации.
- Реальный `VITE_OPAQUE_SERVER_PUBLIC_KEY` не задан, потому что OPAQUE server setup/Worker Secrets ещё не создавались. PWA формы остаются отключёнными.
- D1 binding и Worker Secrets не создавались; `main` и production Worker не изменялись.

### Следующий незакрытый этап

1. Явно зафиксировать и протестировать параметры Argon2id для мобильных браузеров; сейчас библиотека использует default `memory-constrained`.
2. Спроектировать/проверить схему password, recovery и private-profile envelopes на стандартных HKDF + AES-GCM; не отправлять recovery phrase серверу.
3. Только после тестов подключать клиентские формы к серверным маршрутам.
4. После отдельного согласования создать D1 binding и Worker Secrets; затем закрепить реальный публичный OPAQUE key в release build.


## Checkpoint: OPAQUE client и Argon2id profile — 6 декабря 2026 г.

- Сохранённый кодовый HEAD перед этим checkpoint: `c37bbd885c330397610913b4ae0e1e9fb77786b4`.
- Ветка `feature/account-registration`; PR #1 остаётся открытым draft против `main`; merge не выполнялся.
- В клиенте есть PWA-каркас на Vite 8.4.1 с экраном входа/регистрации и manifest/service worker. Формы пока отключены.
- Recovery helper `src/client/recovery.ts` использует `@scure/bip39@2.4.0`: 12 английских BIP-39 слов (128-bit entropy), checksum validation, локальная проверка позиций №3, №5 и №11.
- OPAQUE client реализован в `src/client/opaque-client.ts`. Без `VITE_OPAQUE_SERVER_PUBLIC_KEY` модуль закрыт. Публичный ключ проверяется до завершения handshake и сверяется с ключом, вычисленным библиотекой.
- OPAQUE registration/login явно задаёт `keyStretching: "memory-constrained"` (64 MiB, 3 iterations, parallelism 4); производительность на реальных телефонах пока не измерялась.
- Для родительского commit `c37bbd885c330397610913b4ae0e1e9fb77786b4` CI наблюдался в состояниях: [{"id":47652602675,"status":"completed","conclusion":"success","run_number":19}]; check runs: [{"id":146091940561,"name":"Workers Builds: sky-messenger","status":"completed","conclusion":"failure"},{"id":146091797894,"name":"Typecheck, tests and Worker dry-run bundle","status":"completed","conclusion":"success"}]. Эти статусы относятся именно к указанному commit; перед дальнейшим этапом их следует перепроверить.
- Ранее CI #17 для `80efac1` был успешен: 17/17 тестов, TypeScript, SQLite/D1 checks, Vite build и Wrangler dry-run. Но это не заменяет проверку `c37bbd885c330397610913b4ae0e1e9fb77786b4`.
- Ветки production: D1 binding и Worker Secrets не создавались; реальный OPAQUE server public key не настроен; формы регистрации/входа выключены.
- Следующий этап ещё не закоммичен и не реализован: дизайн/реализация password, recovery и private-profile envelopes, с обоснованной KDF и AES-GCM; recovery phrase не должна уходить на сервер.
- Никаких изменений в `main`, production Worker или Cloudflare ресурсах не выполнялось.

### Контрольная точка для следующего продолжения

1. Сначала получить итоговый CI именно для текущего code HEAD `c37bbd885c330397610913b4ae0e1e9fb77786b4`.
2. Затем реализовать и протестировать key-envelope helpers отдельно, сохраняя после небольших этапов.
3. Подключать UI к API только после тестов OPAQUE pin, envelopes и восстановления.
4. D1/Worker Secrets и production deployment — только после отдельного согласования.


## Checkpoint: клиентские key envelopes — 6 декабря 2026 г.

- Сохранённый кодовый commit: `05d1c61ab3fad512d8584b1081c2acc308130ddc`.
- Ветка `feature/account-registration`; PR #1 остаётся draft против `main`, слияния не было.
- Добавлен `src/client/key-envelopes.ts`:
  - генерирует случайный 256-битный account master key;
  - создаёт `passwordKeyEnvelope`: мастер-ключ обёрнут OPAQUE `exportKey`;
  - создаёт `recoveryKeyEnvelope`: тот же мастер-ключ обёрнут BIP-39 seed;
  - создаёт `privateProfileEnvelope`: приватный профиль шифруется производным ключом от master key.
- Для каждого конверта используются HKDF-SHA-256, AES-256-GCM, отдельные случайные 16-byte salt и 12-byte nonce, 128-bit tag и AAD с версией/назначением конверта.
- OPAQUE `exportKey` декодируется как base64url; мастер-ключ хранится в приложении в виде non-extractable HKDF `CryptoKey`. Пока это только in-memory; безопасное постоянное хранилище устройства не реализовано.
- Добавлены функции восстановления master key через OPAQUE export key или BIP-39 фразу, а также локального шифрования/расшифрования private profile.
- Recovery phrase не передаётся серверу; BIP-39 seed и временные raw key byte arrays очищаются через `Uint8Array.fill(0)` после операций (best effort в JavaScript runtime).
- Добавлены негативные тесты на неверный OPAQUE export key, неверную recovery phrase, подмену назначения конверта и повреждение ciphertext.
- GitHub Actions для этого commit: run `47652948993`; на момент создания записи — выполнялся/ожидал установки зависимостей. Итог нужно перепроверить.
- CI не означает независимый криптографический аудит. Параметры, интеграция с реальным OPAQUE flow и мобильными устройствами ещё требуют проверки.
- Реальные D1 binding и Worker Secrets не создавались; build-time OPAQUE pin пустой; UI регистрации/входа выключен; `main` и production не изменялись.

### Следующий незакрытый этап

1. Получить итог CI для `05d1c61ab3fad512d8584b1081c2acc308130ddc` и исправить ошибки до подключения.
2. Проверить реальные OPAQUE exportKey bytes и envelope round-trip через production-shaped handshake.
3. Подключить экран показа 12 слов и проверку позиций №3, №5 и №11; никогда не логировать и не отправлять фразу.
4. Спроектировать безопасное хранилище non-extractable master key для PWA/Android; в браузере это отдельная задача (IndexedDB/платформенные secure storage).
5. Подключить формы к API только после тестов всей регистрации и восстановления; D1/Secrets и production — только после отдельного согласования.


## Checkpoint: HKDF typing fix и production-shaped OPAQUE exportKey test — 6 декабря 2026 г.

- Текущий кодовый HEAD: `2d077cf8849eb34b5eba8dcf8fe2498abc2729c0`; ветка `feature/account-registration`; PR #1 остаётся draft против `main`.
- CI run #20 (`47652948993`) для `05d1c61` упал на TypeScript 5.9: HKDF `info` передавался как generic Uint8Array/ArrayBufferLike. Это зафиксированная ошибка, не скрыта.
- Commit `8929b1b` исправил передачу HKDF `info` через локальную копию обычного ArrayBuffer.
- GitHub Actions run #23 (`47653050980`) для `8929b1b` завершился успешно.
- Commit `2d077cf` дополнительно очищает временные байты приватного профиля и корректно очищает ключевой материал при ошибках подготовки recovery seed; добавлен интеграционный тест, использующий реальный `exportKey` из OPAQUE registration/login handshake.
- GitHub Actions run #24 (`47653169083`) для `2d077cf8849eb34b5eba8dcf8fe2498abc2729c0` на момент checkpoint выполнялся/ожидал установки зависимостей; итог ещё не подтверждён.
- Envelope schema остаётся прототипом: HKDF-SHA-256 + AES-256-GCM, per-envelope random salt/nonce, AAD purpose binding. Это не независимый криптографический аудит.
- Master key — non-extractable HKDF `CryptoKey`, но сейчас только in-memory; persistent secure storage не реализовано.
- OPAQUE pin пустой, формы отключены; D1 binding и Worker Secrets не создавались; `main` и production не изменялись.

### Следующее продолжение

1. Получить итог run #24; если он красный — разобрать точный тест/сборку и сохранить исправление отдельным commit.
2. Реализовать экран генерации 12 слов и проверки №3/№5/№11, не сохраняя фразу в state дольше необходимого и не отправляя её серверу.
3. Реализовать auth orchestration между формами, OPAQUE client и server API только при наличии реального pinned public key; пока оставить fail-closed.
4. Спроектировать storage layer для non-extractable key на PWA/Android и провести тесты потери/восстановления.


## Checkpoint: envelope CI зелёный — 6 декабря 2026 г.

- Последний проверенный кодовый commit: `3587fc468abc134b5c88790500d56ef0f24fff49`.
- Ветка `feature/account-registration`; PR #1 остаётся открытым draft против `main`; merge не выполнялся.
- Commit `05d1c61` добавил клиентские password/recovery/private-profile key envelopes на HKDF-SHA-256 + AES-256-GCM с purpose-bound AAD.
- Run #20 (`47652948993`) выявил TypeScript BufferSource несовместимость: HKDF `info` был generic Uint8Array. Commit `8929b1b` исправил преобразование в ArrayBuffer; run #23 (`47653050980`) прошёл успешно.
- Commit `2d077cf` добавил очистку временных plaintext/key bytes и тест полного OPAQUE registration/login с реальным `exportKey`.
- Run #24 (`47653169083`) завершился 22/23: тест ciphertext tampering менял только последний Base64URL символ, который в некоторых размерах меняет незначащие биты кодирования, а не исходные байты.
- Commit `3587fc4` исправил тест: теперь он детерминированно меняет первый кодируемый байт ciphertext.
- GitHub Actions run #26 (`47653305033`) завершился успешно: 23/23 Node-тестов, включая реальные OPAQUE exportKey round-trip, 3 вида envelopes, неверные ключи/фразы, подмену назначения, tamper detection и одноразовые login challenges. TypeScript и Vite/Worker dry-run тоже прошли.
- Cloudflare Workers Builds check `146094058609` для `3587fc468abc134b5c88790500d56ef0f24fff49` завершился ошибкой без доступных аннотаций/лога причины; это отдельный check от GitHub Actions. Деплой не считается успешным и не запускался вручную.
- Master key возвращается как non-extractable HKDF `CryptoKey`, но сохраняется только в памяти вкладки. Persistent secure storage/IndexedDB/Android Keystore не подключены.
- OPAQUE pin пустой; клиентские формы входа/регистрации выключены; D1 binding и Worker Secrets не создавались.
- `main`, production Worker и Cloudflare runtime resources не изменялись.

### Следующий незакрытый этап

1. Реализовать экран генерации 12 слов и проверки №3/№5/№11 с коротким временем жизни фразы в памяти.
2. Создать auth orchestration, связывающий PWA UI, OPAQUE-клиент, envelope helpers и API; формы остаются закрыты, пока pin пустой.
3. Спроектировать storage abstraction для PWA/Android и отдельно проверить ограничения IndexedDB/WebCrypto и Android Keystore.
4. После client-side flow завершённого end-to-end теста — D1 binding/Worker Secrets только после отдельного согласования.


## Checkpoint: Recovery setup UI component — 6 декабря 2026 г.

- Последний кодовый commit: `1fecfe7b0f9282d2ce1631e6e38dce458c6869a6`.
- Ветка `feature/account-registration`; PR #1 остаётся draft против `main`; merge не выполнялся.
- Добавлен reusable компонент `src/client/recovery-setup.ts`: отображает 12 BIP-39 слов, затем убирает сетку со страницы и просит слова №3, №5 и №11.
- Recovery phrase хранится в short-lived closure; в локальный callback передаётся только для подготовки encrypted recovery envelope. Компонент не делает network requests и не пишет фразу в storage/logs.
- После успешного callback сессия очищается; при локальной ошибке остаётся доступной для безопасного retry; пользователь может отменить и очистить её.
- Компонент пока **не подключён** к основному экрану регистрации и не является доступной пользователю регистрацией.
- GitHub Actions run #28 (`47653548423`) прошёл: 27/27 Node-тестов, TypeScript, миграционные проверки, Vite build и Wrangler dry-run.
- Production `main`, Cloudflare Worker, D1 и Worker Secrets не менялись. OPAQUE pin пустой, серверный API status сообщает `registration: false`, формы остаются отключёнными.

### Следующий незакрытый этап

1. Создать registration/login orchestration: OPAQUE handshake → закреплённый server key → recovery setup → envelopes → API finish.
2. Подключить recovery component только к этому orchestration и держать recovery phrase вне сетевого payload.
3. Отдельно разобрать owner bootstrap token и обязательный phoneSource/частный профиль, не помещая секреты в VITE bundle.
4. Спроектировать storage abstraction для non-extractable master key; до этого не обещать сохранение master key между перезапусками PWA.
5. Все реальные формы остаются выключенными до реального OPAQUE pin и настройки D1/Worker Secrets по отдельному согласованию.


## Checkpoint: auth orchestration и API adapter — 6 декабря 2026 г.

- Сохранённый кодовый HEAD: `58822c6e745c379b80c7349a2fa7e97330b53340`.
- Ветка `feature/account-registration`; PR #1 остаётся draft против `main`; merge не выполнялся.
- `src/client/auth-api.ts` добавляет typed same-origin API методы: status, registration start/finish, login start/finish, current account и logout. Запросы используют `credentials: same-origin` и `cache: no-store`.
- DTO `RegistrationFinishInput` содержит только registration ticket, OPAQUE record, три ciphertext envelopes и phoneSource; recovery phrase и plaintext private profile в типе отсутствуют.
- `src/client/auth-flow.ts` связывает server status gate, OPAQUE client и key envelopes. До старта проверяет build-time pin; затем требует `authenticationConfigured` и соответствующий server feature flag.
- Регистрация хранит ticket/record/exportKey и pending key material в короткоживущем closure. При завершении API получает только ciphertext; при retry используются те же envelopes. `dispose()` очищает ссылки на pending material/private profile.
- Login проходит OPAQUE start/finish, получает сериализованный password envelope и локально восстанавливает master key.
- Auth-flow пока не смонтирован в основной UI. Серверный `GET /api/v1/status` в текущем коде возвращает `features.registration=false` и `features.authentication=false`; реальный OPAQUE pin пустой, поэтому реальные формы остаются закрытыми.
- Для commit `58822c6e745c379b80c7349a2fa7e97330b53340` GitHub Actions runs по событиям `pull_request` и `push` не обнаружены (оба списка пусты). Cloudflare Workers Builds check `146096386481` завершился ошибкой без диагностического лога. Поэтому auth-flow не помечен как прошедший CI.
- Последний подтверждённый зелёный GitHub Actions остаётся run #28 (`47653548423`) для recovery setup UI: 27/27 тестов.
- D1 binding и Worker Secrets не создавались; `main` и production Worker не изменялись.

### Следующее продолжение

1. Разобраться, почему GitHub Actions workflow перестал стартовать на новых commit; не менять workflow без необходимости и объяснения.
2. Получить CI для API adapter/auth-flow и исправить ошибки до интеграции с UI.
3. Смонтировать recovery onboarding внутри регистрации и подключить auth-flow только за server status gate.
4. После проверки определить безопасное хранение non-extractable master key для PWA/Android.
5. Только затем, после отдельного согласования, создавать D1/Worker Secrets и включать регистрацию.


## Дополнение по GitHub Actions — 6 декабря 2026 г.

- Workflow `.github/workflows/ci.yml` имеет состояние `active`, trigger: `pull_request` для PR в `main`.
- Последний найденный Actions run на feature-ветке: #28 (`47653548423`), он проверял commit `1fecfe7b0f9282d2ce1631e6e38dce458c6869a6` и завершился успешно (27/27 тестов).
- Для auth-flow commit `58822c6e745c379b80c7349a2fa7e97330b53340` GitHub Actions run не найден; его CI статус остаётся непроверенным.
- Cloudflare Workers Builds check для `58822c6` — `146096386481`, conclusion `failure`, без доступных аннотаций/лога.
- Следующий commit должен получить свежий GitHub Actions run; не считать прежний run #28 проверкой нового кода.


## Checkpoint: UI integration behind authorization gates — 6 декабря 2026 г.

- Последний сохранённый кодовый HEAD: `2dcc022fe179061ef15e3610b5b7083965c033d8`.
- Ветка `feature/account-registration`; PR #1 остаётся draft, base `main`; merge не выполнялся.
- `src/client/main.ts` теперь использует `authApi`, `authFlow`, `isOpaqueClientConfigured` и `mountRecoverySetup`.
- Вход и регистрация включают кнопки только при одновременном выполнении двух условий: build-time OPAQUE key pin присутствует и серверный `/api/v1/status` сообщает `authenticationConfigured=true` плюс соответствующий feature flag.
- Регистрация просит имя, логин, номер телефона и пароль. Номер телефона передаётся только в `privateProfile`, который шифруется локально в `privateProfileEnvelope`; API получает только envelope. Owner bootstrap token — отдельное необязательное поле, отправляется только в registration/start.
- После registration/start экран закрывает переключение вкладок, показывает recovery phrase через отдельный мастер, затем проверяет слова №3, №5 и №11. После завершения API получает только OPAQUE registration record и три ciphertext envelopes.
- Login использует OPAQUE flow и локально восстанавливает master key из серверного password envelope.
- После входа/регистрации мастер-ключ хранится только в памяти вкладки; UI прямо сообщает, что после перезагрузки нужно войти снова. Постоянное secure storage пока не реализовано.
- Pending registration и recovery state очищаются при отмене и событии `pagehide`; во время recovery-мастера вкладки скрыты, чтобы нельзя было случайно запустить параллельный flow.
- На текущем Worker серверные feature flags `registration/authentication` всё ещё равны false, а реальный `VITE_OPAQUE_SERVER_PUBLIC_KEY` отсутствует. Поэтому реальные кнопки остаются выключенными.
- Последний проверенный GitHub Actions run остаётся #28 (`47653548423`) для старого commit `1fecfe7`, 27/27 тестов. Для последних commit `58822c6`, `6dd623e`, `563e72d`, `23b1222` и `2dcc022` новый Actions run не найден; кодовая интеграция **не объявляется CI-проверенной**.
- `main`, production Worker, D1 и Worker Secrets не изменялись.

### Следующее продолжение

1. Разобраться с запуском CI: workflow active, но Actions не создаёт новые runs на текущем PR head после #28. Не подменять отсутствие проверки заявлением о зелёном CI.
2. Добавить тестируемую orchestration/UI state boundary и пройти свежие TypeScript, unit, Vite build и Wrangler dry-run проверки.
3. Подключать реальный OPAQUE server public key и D1/Worker Secrets только после отдельного согласования.
4. Спроектировать persistence для non-extractable master key; пока UI требует повторного входа после перезагрузки.


## Дополнение: auth UI flow and session cleanup — 6 декабря 2026 г.

- Последний сохранённый кодовый HEAD: `ab15cf8b4f1241664692e3992b9ba57adb99516b`.
- Коммит `23b1222` подключил PWA UI к `authApi` и `authFlow`. Вход/регистрация включаются только при pinned OPAQUE key + `authenticationConfigured=true` + соответствующем server feature flag.
- Регистрация просит имя, логин, телефон, пароль и необязательный owner bootstrap token. Телефон передаётся только в private profile envelope; открытый номер и recovery phrase не отправляются API.
- Recovery onboarding запускается после OPAQUE registration-start, закрывает вкладки, показывает BIP-39 фразу, проверяет слова №3/№5/№11 и только потом вызывает локальную подготовку конвертов/registration-finish.
- Коммит `2dcc022` очищает pending registration и recovery state при pagehide/cancel.
- Коммит `649eb4f` исправил навигацию к разделу восстановления.
- Коммит `ab15cf8` различает подтверждённый server logout и локальную очистку ключа без подтверждения сервера.
- Последний подтверждённый зелёный Actions run остаётся #28 (`47653548423`) на commit `1fecfe7`. Для кодовых HEAD после него GitHub Actions run не найден; свежая интеграция UI не имеет подтверждённого CI. Cloudflare Workers Builds check для промежуточного auth-flow commit ранее завершился ошибкой без лога.
- На текущем сервере `registration=false`, `authentication=false`, OPAQUE build pin пустой. Поэтому UI по-прежнему должен отключать реальный вход/регистрацию. D1 и Worker Secrets не создавались.
- `main`, production Worker и cloud resources не менялись.

### Следующий незакрытый этап

1. Получить актуальный GitHub Actions run для текущей ветки; пока его нет, не отмечать новые UI изменения как проверенные.
2. Добавить тестируемую pure UI availability state и проверки payload/no plaintext на границе регистрации.
3. Реализовать хранение/блокировку master key при перезагрузке, прежде чем обещать восстановление сессии.
4. После CI и отдельного согласования — D1, OPAQUE secrets/public key pin и тестовая регистрация владельца.


## Самая последняя проверка ветки — 6 декабря 2026 г.

- HEAD перед этой записью: `958eefac2dbe61851a3224a0e8137a7b437eaffa`.
- PR #1: open/draft, base `main`; merge не выполнялся.
- GitHub Actions workflow `ci.yml` активен, но последний видимый Actions run — #28 (`47653548423`) для старого commit `1fecfe7`. Для текущих auth UI commits новый run не появился; их CI не подтверждён.
- Cloudflare Workers Builds check для `958eefac2dbe61851a3224a0e8137a7b437eaffa`: `146098984696`, conclusion `failure`; доступная GitHub аннотация не содержит причины.
- Кодовые изменения auth UI остаются fail-closed: без настоящего `VITE_OPAQUE_SERVER_PUBLIC_KEY` и серверных feature flags вход/регистрация не активируются.


## Checkpoint: единая fail-closed проверка доступности авторизации — 6 декабря 2026 г.

- Добавлен `src/client/auth-availability.ts`: единая pure-функция рассчитывает доступность входа/регистрации по двум независимым условиям доверия — build-time OPAQUE pin и серверная конфигурация — и затем применяет отдельные server feature flags.
- Добавлен `test/auth-availability.test.mjs`: проверяет отсутствие pin, отсутствие/неподготовленность сервера, независимые feature flags и полностью выключенные функции.
- `src/client/main.ts` использует эту функцию вместо дублирования условий в UI. Это сохраняет fail-closed поведение и делает решение доступности тестируемым без DOM.
- Коммиты этапа: `34322e0` (helper), `fba6f94` (тесты), `85ada17` (подключение UI).
- Для commit `85ada17714cbb437a1e98b55e404b32fd607574e` GitHub Actions pull_request run пока не обнаружен. Поэтому этап сохранён в GitHub, но CI ещё не подтверждён; старый run #28 не относится к этому коду.
- Никакие формы не разблокированы: production status flags остаются false, OPAQUE build pin отсутствует. D1, Worker Secrets, `main` и production Worker не изменялись.

### Следующий этап

1. Получить свежий CI для текущего PR head; если GitHub не запускает workflow, выяснить причину отдельно, не объявляя проверки успешными.
2. Проверить регистрацию и восстановление на уровне сценариев с тестовым API, включая ошибки/отмену/истечение registration ticket и повторную отправку finish.
3. До подключения реальной базы отдельно проверить долговременное хранение non-extractable master key на PWA и Android; не включать IndexedDB persistence без модели блокировки/очистки и threat review.


## Checkpoint: безопасное завершение регистрации — 6 декабря 2026 г.

- Последний кодовый commit до этого checkpoint: `84ec8325bb0b04b274012df38bb581399ff23bd2`.
- Ветка: `feature/account-registration`; PR #1 открыт как draft против `main`, merge не выполнялся.
- `src/client/auth-flow.ts` теперь блокирует параллельные вызовы завершения одной регистрации (`registration_in_progress`), чтобы два одновременных клика не отправили два finish-запроса.
- Если пользователь отменяет экран во время локальной подготовки ключевых конвертов, клиент повторно проверяет активность сессии после async-операции и не отправляет finish-запрос.
- Клиентская pending registration session проверяет локальный срок действия ticket; просроченный ticket приводит к очистке локального состояния и ошибке `registration_ticket_expired`. Серверная проверка срока действия остаётся обязательной и является авторитетной.
- Добавлены тесты на параллельное завершение, отмену во время KDF/шифрования и истечение ticket.
- Изменён `.github/workflows/ci.yml`: добавлен запуск CI на push в `feature/account-registration`, сохранились pull_request для `main` и workflow_dispatch. Это позволяет проверять feature-коммиты до merge.
- Для commit `84ec8325bb0b04b274012df38bb581399ff23bd2` GitHub Actions run #31 (`47655929022`) найден в состоянии pending; результат и jobs ещё не получены. Поэтому новые тесты пока НЕ считаются прошедшими. Старые успешные runs относятся к старым commit.
- D1, Worker Secrets, Cloudflare deployment, `main` и production не менялись.


### Результат CI после исправления теста — 6 декабря 2026 г.

- Коммит с исправлением изоляции теста отключённого входа: `a71d44b9ab4edc82673adee05f8856cda943ec8c`.
- GitHub Actions run #33 (`47656047172`) для этого commit завершился успешно.
- Подтверждено: TypeScript, все 45/45 Node-тестов, миграция SQLite/D1, Vite production build и Wrangler Worker dry-run bundle.
- Worker dry-run собрал upload bundle размером 462.09 KiB (gzip 162.46 KiB); команда завершилась с `--dry-run`, реальной публикации не было.
- Run #32 для предыдущего commit завершился ошибкой из-за тестовой настройки OPAQUE pin; причина исправлена только в тесте. Run #31 был отменён concurrency при следующем push и не является результатом проверки.
- Успешный run #33 подтверждает проверки на commit `a71d44b`; он не подтверждает Cloudflare deployment, реальную регистрацию с D1 или E2EE-переписки.


## Checkpoint: mobile PWA preview published — 6 December 2026

- Branch: `feature/account-registration`; PR #1 remains draft against `main`; not merged.
- Added explicit 192x192 and 512x512 SVG app icons to the web manifest.
- Added Android `beforeinstallprompt` handling and an install CTA. On iPhone/iPad, the UI explains Safari → Share → Add to Home Screen. Installed standalone mode hides the install prompt.
- Updated mobile web-app metadata. The existing service worker remains network-first for app assets and never caches `/api/*` or `/health`; API requests remain network-only.
- Render static preview service created: `sky-messenger-preview`, service ID `srv-dcamc4m7bikc73d0gne0`, URL `https://sky-messenger-preview.onrender.com`. Build/deploy `dep-dcamc4u7bikc73d0gnpg` is confirmed `live` for commit `d5be650db0909bd400ce359a8e8b5dfdf46e378b`.
- Render preview tracks only `feature/account-registration`; it is not production and does not alter Cloudflare Worker or `main`.
- GitHub Actions run #40 (`47656443177`) for commit `d5be650db0909bd400ce359a8e8b5dfdf46e378b` succeeded: TypeScript, 45/45 tests, migration checks, Vite build and Wrangler dry-run.
- Important limitation: this is an installable PWA preview, not yet a working messenger backend. The Worker still reports authentication features disabled until D1 binding, OPAQUE server setup, dummy registration record, HMAC secret, owner bootstrap token and matching public-key pin are configured. No such secrets were added to Render or Git.
- No D1 database or paid infrastructure was created; no Cloudflare deployment was made; `main` and production remain unchanged.
- Remaining blocker to real account creation/login: configure Cloudflare D1 + Worker secrets and a matching Vite OPAQUE public-key pin, then deploy/test the Worker. Remaining blocker to actual messaging: implement and verify contacts, message persistence, device key handling and end-to-end encrypted message exchange.

## Checkpoint: verified feature branch, CI and Render preview — 6 December 2026

- Рабочая ветка: `feature/account-registration`; PR #1 открыт как draft против `main`, merge не выполнялся.
- Проверенный HEAD: `ee229c1ed49116b7d067cc8636898f91b4d49007` (`fix: pass owned buffers to Ed25519 verifier`).
- GitHub Actions run #88 (`47659902258`) для этого exact HEAD завершился `success`. Job `Typecheck, tests and Worker dry-run bundle` завершён успешно.
- Отдельный Cloudflare Workers Builds check `146114932056` для того же HEAD завершился `failure`; доступная GitHub запись не содержит build logs/annotations с причиной. Не считать Cloudflare build/deploy успешным и не пытаться автоматически деплоить.
- Render static preview `sky-messenger-preview` (`srv-dcamc4m7bikc73d0gne0`) отслеживает только `feature/account-registration`; последний deploy `dep-dcamsljbc2fs73emg0gg` для commit `ee229c1` подтверждён как `live`. URL: https://sky-messenger-preview.onrender.com.
- На feature branch реализованы OPAQUE auth foundation и PWA shell; Worker API для контактов, принятия запросов, личных переписок, истории ciphertext и агрегированных delivery/read receipts; UI списка контактов/переписок; автоматическое обновление открытого чата.
- Добавлен тестовый MLS прототип: двухучастниковый обмен, сериализация и восстановление состояния проверены интеграционными тестами. `ts-mls` остаётся в devDependencies; тестовый `unsafeTestingAuthenticationService` запрещён в production source. Это не production MLS integration и не доказательство E2EE на реальных устройствах.
- Добавлена основа per-device identity: D1 schema для Ed25519 public keys/fingerprints, авторизованный 5-минутный challenge и подписанная регистрация устройства; подпись связывает SKY public ID, UUID устройства, public key и challenge. Приватный ключ в БД не хранится.
- Реальная регистрация/вход всё ещё fail-closed: D1 binding, OPAQUE Worker Secrets и matching `VITE_OPAQUE_SERVER_PUBLIC_KEY` не настроены. Тестовые аккаунты и полноценная регистрация на preview не подтверждены.
- Не завершены: production binding MLS Credential к подтверждённому аккаунту/устройству, безопасное хранение/восстановление MLS ClientState, реальный обмен между двумя устройствами, клиентское шифрование/расшифровка текста и проверка полного сценария на физических устройствах.
- Render здесь выдаёт статическую PWA-сборку; он не заменяет Cloudflare Worker API и не является backend. API остаётся закрытым до отдельной настройки Cloudflare.
- `main` (HEAD на момент проверки: `16ac1d585d3ec10473827c672263cfa67d96c4c7`) и production Worker не изменялись. D1, Worker Secrets и новые платные ресурсы не создавались.

### Следующий безопасный шаг

Продолжать на `feature/account-registration` с проверяемой привязки зарегистрированного Ed25519 device identity к MLS Credential/учётной записи; добавить тесты, что неизвестное, отозванное или чужое устройство не может получить/использовать MLS membership. Не подключать тестовый authentication service в production. До настройки D1/Worker Secrets не включать регистрацию и не заявлять, что реальная переписка уже работает.

## Checkpoint: проверка привязки MLS Credential к активному устройству — 6 декабря 2026 г.

- Ветка: `feature/account-registration`; PR #1 остаётся Draft против `main`, merge не выполнялся.
- Проверенный HEAD: `450bcf7e47a1eec41fbb3138d5d71d359156695d`.
- GitHub Actions run #90 для `32154bca` завершился успешно.
- GitHub Actions run #91 для текущего HEAD `450bcf7e` завершился успешно: TypeScript, полный набор тестов, migration check и Wrangler Worker dry-run.
- Render preview `sky-messenger-preview` развернул commit `450bcf7e` со статусом `live`; это только статический preview PWA, не Worker API и не production.
- Добавлен `test/mls-device-auth.test.mjs`: отдельный строгий test-only AuthenticationService для MLS проверяет, что CredentialBasic identity и signaturePublicKey совпадают с активной записью устройства; неизвестное/отозванное устройство и подмена signing key отклоняются.
- Важно: этот AuthenticationService существует только в тесте. Он не подключён к PWA, Worker или реальному MLS runtime. MLS package `ts-mls@2.0.0` по-прежнему остаётся devDependency, а существующий двусторонний interoperability test использует `unsafeTestingAuthenticationService` только в тестовой среде.
- Серверная регистрация Ed25519 device identity реализована отдельно в Worker, но клиент ещё не создаёт MLS Credential с тем же signing key, который был зарегистрирован сервером. Не считать устройства фактически связанными с MLS в работающем приложении.
- Не завершены: согласование формата MLS credential identity, безопасное хранение MLS signing private key внутри зашифрованного локального состояния, импорт/экспорт ключа между WebCrypto и ts-mls, серверный read-only endpoint активных устройств для проверки членства и реальный auth service для MLS.
- Не создавались новые Cloudflare D1 ресурсы или Worker Secrets. `main` и production Worker не изменялись.

### Следующий технический шаг

Перед добавлением MLS в production dependency изучить и протестировать совместимость формата Ed25519 private key в `ts-mls` с текущим WebCrypto verifier. Затем сделать отдельный криптографический тест: один и тот же device key должен пройти серверную регистрацию и создать MLS KeyPackage с тем же публичным signing key. Только после этого проектировать runtime credential validation и отзыв устройства; не использовать test-only auth service в приложении.


## Checkpoint: серверная проверка MLS credentials через реестр устройств — 6 декабря 2026 г.

- Ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit перед записью checkpoint: `09db779894fccc1d005827b1603b5a9fda544906`.
- `src/mls/device-identity.ts` проверяет строгий формат Basic Credential identity и совпадение SHA-256 fingerprint с Ed25519 signing public key.
- `src/mls/authentication-service.ts` реализует контракт ts-mls AuthenticationService без включения ts-mls в Worker runtime. Каждое удостоверение сверяется с `account_devices` + `accounts`; учитываются account public ID, device UUID, fingerprint, полный public key и `revoked_at IS NULL`. Ошибки D1 закрывают проверку (fail closed).
- Для `oldCredential` пока действует консервативная политика: предыдущая пара ключ/удостоверение должна оставаться активной для того же устройства. Безопасная ротация ключей не поддерживается до появления хранения истории ключей.
- `src/mls/handlers.ts` добавляет авторизованный same-origin POST `/api/v1/mls/credentials/validate-batch`. Запрос требует действующую cookie-сессию, принимает не более 32 credential items, а неизвестные и отозванные устройства получают одинаковый отказ.
- `src/index.ts` подключает маршрут Worker.
- `src/client/mls-authentication.ts` добавляет удалённый клиентский AuthenticationService для ts-mls: передаёт публичные credential identity/signing key через same-origin fetch с cookie-сессией и отклоняет невалидный ответ или сбой API.
- GitHub Actions run #102 (`47665325807`) для `09db779` завершился SUCCESS: TypeScript, 72/72 теста, migration checks, Vite production build и Wrangler Worker dry-run. Dry-run прочитал 9 файлов из `dist`; реального Cloudflare deploy не было.
- Render static preview `sky-messenger-preview` для `09db779` имеет статус LIVE (deploy `dep-dcanlvu7bikc73a28m6g`).
- Важное ограничение: удалённый AuthenticationService и Worker endpoint пока не подключены к фактическим MLS create/join/group lifecycle операциям приложения. Устройство пока также не регистрируется автоматически при первом входе. Это серверный и клиентский адаптеры, а не готовая E2EE-переписка.
- `ts-mls@2.0.0` остаётся devDependency; production Worker не импортирует эту библиотеку.
- D1 binding и Worker Secrets не создавались; `main` и production Worker не изменялись.

### Следующий незакрытый этап

1. Подключить remote AuthenticationService к фактическим MLS create/join/commit/message flows и проверить все места, где библиотека вызывает credential validation.
2. Реализовать жизненный цикл регистрации/отзыва устройства в клиенте; затем спроектировать отдельную безопасную модель истории ключей для ротации.
3. Поднять изолированное тестовое окружение с D1 после отдельного согласования и провести end-to-end сценарий двух независимых аккаунтов/устройств.
4. Не включать отправку сообщений и не заявлять E2EE готовым, пока нет успешного теста полного MLS обмена между двумя устройствами.


## Checkpoint: автоматическая регистрация клиентского MLS-устройства — 6 декабря 2026 г.

- Ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit: `cca912d764a35142fd1d440b0c9b89bc800bf600`.
- `src/client/key-envelopes.ts` шифрует signing private key MLS-устройства отдельным HKDF/AES-GCM назначением `device-signing-key`, включая account public ID, device UUID и публичный ключ в аутентифицированный ciphertext. Дешифрование проверяет формат и ожидает тот же account ID.
- `src/client/device-key-store.ts` хранит в IndexedDB только зашифрованный envelope; открытый signing private key в IndexedDB/localStorage не записывается.
- `src/client/device-registration.ts` восстанавливает или генерирует signing key pair через ts-mls, получает одноразовый challenge, подписывает привязанный к аккаунту/device ID challenge и подтверждает владение через Worker endpoint. При ошибке новый приватный ключ обнуляется; возвращённый session предоставляет dispose() для очистки signing key из памяти.
- `src/devices.ts` повторная регистрация активного устройства с тем же самым ключом обновляет только `last_seen_at`; попытка заменить ключ или восстановить отозванное устройство отклоняется.
- `src/client/main.ts` теперь запускает регистрацию/проверку устройства после входа и после завершения регистрации аккаунта; при выходе и pagehide активный signing key очищается из памяти. Если подтверждение устройства не прошло, UI сообщает об этом; MLS-групповые операции ещё не открыты.
- `ts-mls@2.0.0` перенесён в runtime dependencies PWA, так как клиентский device registration использует его генератор Ed25519 key pair и ciphersuite. Worker entry point остаётся независимым от ts-mls.
- Добавлен тест повторного входа: менеджер использует тот же зашифрованный ключ из хранилища и не создаёт второе устройство заново.
- GitHub Actions run #122 (`47666644248`) для `cca912d` завершился SUCCESS: TypeScript, 76/76 тестов, D1/SQLite migration checks, Vite build и Wrangler dry-run. Vite включил клиентский MLS module; Wrangler dry-run прочитал 20 файлов из `dist`; реального Cloudflare deploy не было.
- Render static preview `sky-messenger-preview` для `cca912d` имеет статус LIVE (deploy `dep-dcanrv4ipgvc73aju4ug`).
- `main` и production Worker не изменялись. D1 binding и Worker Secrets не создавались; регистрация аккаунтов на сервере остаётся закрытой до отдельной настройки.
- Ограничение: устройство получает и сохраняет signing identity, но клиентский AuthenticationService ещё не подключён к реальным MLS create/join/commit/process-message операциям; MLS KeyPackage и локальный зашифрованный MLS group/client state пока не реализованы. Это не готовая E2EE-переписка.

### Следующий незакрытый этап

1. Создать KeyPackage с помощью `generateKeyPackageWithKey`, передав тот же сохранённый signing key pair, и проверить совпадение `leafNode.signaturePublicKey` с зарегистрированным fingerprint.
2. Определить формат безопасного хранения MLS private KeyPackage, group state и ratchet state: только encrypted IndexedDB envelopes под account master key; не сохранять plaintext private state.
3. Подключить удалённый AuthenticationService к фактическим MLS group lifecycle вызовам и протестировать отказы unknown/revoked device на create/join/commit.
4. После этого провести двухаккаунтный/двухустройственный MLS handshake + send/receive тест; до успеха не заявлять E2EE готовым и не включать отправку сообщений в UI.


## Emergency checkpoint: MLS KeyPackage factory — 6 декабря 2026 г.

- Сохранённая ветка: `feature/account-registration`; текущий исходный HEAD перед записью: `21d66ba81fc50edd6b6bea684fed41e5b7086bc0`.
- PR #1 остаётся открытым Draft; merge не выполнялся. `main` и production не менялись.
- Добавлен `src/client/mls-key-package.ts`: фабрика `createDeviceKeyPackage(session)` вызывает ts-mls `generateKeyPackageWithKey` с уже зарегистрированным signing key pair устройства.
- Фабрика проверяет совпадение `leafNode.signaturePublicKey`, Basic Credential identity (account public ID, device UUID, registered signing-key fingerprint) и ссылку на тот же signing private key. При несовпадении обнуляет возвращённые HPKE private bytes и завершает операцию ошибкой.
- Добавлен тест в `test/device-mls-interop.test.mjs`, проверяющий фабрику приложения, не только прямой вызов библиотеки.
- Последний code commit: `21d66ba81fc50edd6b6bea684fed41e5b7086bc0` (`fix: narrow MLS credential type before reading identity`). Run `47667036459` для этого commit при создании checkpoint был `in_progress`; conclusion: `not completed`. Успех CI пока не подтверждён.
- Последняя полностью подтверждённая контрольная точка остаётся `cca912d764a35142fd1d440b0c9b89bc800bf600`: GitHub Actions #122 SUCCESS, 76/76 тестов, Render preview LIVE. После неё контрольная запись `43e281d75b3f5d6b70a803d39968c8e571583219` также имела CI SUCCESS и Render LIVE.
- Ранее успешно проверены серверный MLS credential registry и client adapter endpoint, автоматическая регистрация устройства, повторное использование зашифрованного Ed25519 key pair и PWA build.
- Важно: KeyPackage ещё не связан с реальным созданием/присоединением MLS-групп. PrivateKeyPackage и Group/ratchet state не должны сохраняться открытыми; безопасное envelope-хранилище для этих материалов ещё не реализовано. E2EE обмен между двумя аккаунтами пока не подтверждён.
- Следующий шаг после проверки CI: закончить тест KeyPackage фабрики; затем отдельно спроектировать шифрование private KeyPackage + ClientState/group state под account master key; только после этого связывать фабрику с MLS group lifecycle.



## Verified checkpoint: MLS KeyPackage factory passes CI — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`, merge не выполнялся.
- Кодовый commit: `f161e8f4a5fc248da156fe191efbb175709643bc` (`fix: narrow MLS credential union before identity check`).
- Исправлена проверка Basic Credential в `src/client/mls-key-package.ts`: TypeScript теперь сначала проверяет наличие поля `identity` через structural guard, затем сверяет credential type и байты identity.
- GitHub Actions run #128 (`47668865211`) завершился **SUCCESS** для этого commit; job `146143041281` завершён успешно. Typecheck, тесты, migration checks и Wrangler Worker dry-run пройдены.
- Render preview `sky-messenger-preview` для того же commit имеет статус **LIVE**, deploy `dep-dcao66s0916s73dsruh0`. Production Worker не разворачивался.
- Предыдущие CI runs #126/#127 завершились failure на ошибке TypeScript narrowing; исправление подтверждено успешным run #128. Более ранний emergency checkpoint не следует считать зелёным.
- KeyPackage factory по-прежнему не подключена к реальному MLS create/join/commit/message lifecycle. PrivateKeyPackage и ClientState/group/ratchet state не сохраняются; E2EE обмен между двумя независимыми аккаунтами пока не подтверждён.
- `main`, production Worker, D1 bindings и Worker Secrets не изменялись.

### Следующий незакрытый этап

1. Реализовать отдельное IndexedDB-хранилище MLS private state, не меняя существующий формат `device-keys`; каждую запись хранить только как AES-GCM envelope.
2. Добавить domain-separated purpose для PrivateKeyPackage и ClientState, использовать штатные ts-mls binary codecs и жёсткие лимиты размера до расшифрования/декодирования.
3. Проверить восстановление, tamper detection, account/group binding, удаление и отсутствие plaintext private state в IndexedDB.
4. Только после этого подключать create/join group и удалённый AuthenticationService; затем двухаккаунтный handshake и send/receive тест.


## Verified checkpoint: encrypted MLS private-state vault — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit: `9afad7568efa01ec4ac25ada7292310215a03150` (`feat: coordinate encrypted MLS state persistence`).
- `src/client/key-envelopes.ts` добавляет отдельные HKDF/AES-GCM назначение для `mls-private-key-package` и `mls-client-state`. Account public ID и record ID входят и в HKDF info, и в AES-GCM AAD; перенос ciphertext между аккаунтами/записями не должен расшифровываться. Старый лимит стандартных envelope не расширялся; для MLS задан предел 4 MiB plaintext и отдельная проверка увеличенного ciphertext.
- `src/client/mls-private-state.ts` использует официальные ts-mls TLS codecs для `PrivateKeyPackage` и `ClientState`, проверяет полное потребление serialized input, очищает временные plaintext-буферы и возвращает расшифрованные объекты с обязательным `dispose()` для очистки backing buffer.
- `src/client/mls-state-store.ts` создаёт отдельную IndexedDB базу `sky-messenger-mls-state-vault` с составным ключом account + record. Store сохраняет только encrypted envelope; прежняя база и схема `device-keys` не менялись.
- `src/client/mls-vault.ts` объединяет шифрование/дешифрование и store для PrivateKeyPackage и ClientState.
- GitHub Actions run #135 (`47669511698`) завершился **SUCCESS**: TypeScript, **79/79 тестов**, migration checks и Wrangler Worker dry-run; dry-run завершился без реального Cloudflare deploy.
- Render preview `sky-messenger-preview` для того же commit имеет статус **LIVE**, deploy `dep-dcao974ipgvc73akg9o0`.
- Проверка тестом подтвердила restore PrivateKeyPackage и ClientState, совпадение group context/key schedule/ratchet tree, отказ при изменённом ciphertext и неправильной account/record binding, а также очистку backing buffer через `dispose()`.
- MLS vault пока не подключён к интерфейсу или реальному group lifecycle. Реальный двухустройственный E2EE handshake и send/receive не выполнялись; готовую E2EE-переписку заявлять нельзя.
- `main`, production Worker, D1 bindings и Worker Secrets не изменялись.

### Следующий незакрытый этап

1. Добавить тесты orchestration `MlsStateVault` и реального IndexedDB store: только envelope попадает в базу, запись восстанавливается после повторного открытия, удаление и изоляция account/record работают.
2. Подключить vault к сохранению PrivateKeyPackage и ClientState только в тестовом/изолированном MLS lifecycle; пока не включать публичные сообщения в UI.
3. Подключить обязательный remote AuthenticationService ко всем credential-bearing MLS операциям и проверить unknown/revoked device rejection.
4. Провести handshake и encrypted send/receive между двумя независимыми аккаунтами/устройствами до включения пользовательской отправки сообщений.


## Verified checkpoint: MLS IndexedDB persistence and account isolation tests — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit: `568a5eed4b501105ac44e6a2843206c4f2095923` (`test: verify encrypted MLS vault persistence and isolation`).
- Добавлен `test/mls-state-store.test.mjs`: проверяется сохранение/повторное чтение/точечное удаление через IndexedDB API, составной ключ account + record, а также изоляция двух аккаунтов с одинаковым record ID.
- Тест через `MlsStateVault` проверяет, что в store лежит только encrypted envelope, приватные байты KeyPackage не встречаются в сохранённой записи, а восстановленный пакет совпадает с исходным.
- GitHub Actions run #137 (`47669721378`) завершился **SUCCESS**: TypeScript, **81/81 тестов**, migration checks и Wrangler Worker dry-run; реального Cloudflare deploy не было.
- Render preview `sky-messenger-preview` для того же commit имеет статус **LIVE**, deploy `dep-dcaoa68ae00c73e8iur0`.
- MLS private-state vault пока не используется UI и не включён в messaging flow. Два реальных аккаунта/устройства ещё не проходили MLS handshake или send/receive.
- `main`, production Worker, D1 bindings и Worker Secrets не изменялись.

### Следующий незакрытый этап

1. Создать тестовый MLS group lifecycle manager, который использует зарегистрированную device identity, созданный KeyPackage, remote `AuthenticationService` и новый vault.
2. Протестировать create/join/add-member/commit и restore ClientState после перезапуска, используя два независимых signing key pair и серверный registry stub; отдельно проверить отказ незарегистрированного/отозванного credential.
3. Только после прохождения этого теста связывать MLS group state с messaging transport. До полного двухаккаунтного encrypted send/receive UI отправки сообщений остаётся отключённым.


## Verified checkpoint: two-device MLS handshake, encrypted message and vault restore — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit: `c3748968fa63c94f6dd1b0f67252920fdbd8e66a` (`test: count MLS members through public state API`).
- Добавлен `test/mls-two-device-handshake.test.mjs`: два независимых signing key pair/аккаунта используют клиентскую фабрику `createDeviceKeyPackage` и реальный клиентский адаптер `createMlsAuthenticationService`; fetch stub моделирует серверный active-device registry с точной проверкой identity/fingerprint/public key.
- Сценарий успешно проверяет: создание MLS-группы; fail-closed отказ при удалении второго устройства из реестра; восстановление записи устройства в тестовом реестре; обработку KeyPackage; Add proposal + Commit; Welcome и join второго устройства; сверку Group ID/epoch и двух участников через публичный `getGroupMembers()`; зашифрованное application message и расшифровку вторым устройством.
- Затем оба ClientState шифруются и сохраняются через `MlsStateVault` с отдельными account master keys. Оба состояния загружаются из vault, и ещё одно зашифрованное сообщение проходит уже между восстановленными состояниями.
- В тесте очищаются все возвращённые ts-mls `consumed` секретные буферы; удалённый AuthenticationService остаётся fail-closed.
- GitHub Actions run #140 (`47670169458`) завершился **SUCCESS**: TypeScript, **82/82 теста**, migration checks и Wrangler Worker dry-run; реального Cloudflare deploy не было.
- Render preview `sky-messenger-preview` для того же commit имеет статус **LIVE**, deploy `dep-dcaocccipgvc73akkht0`.
- Это автоматизированный end-to-end протокольный тест в рамках одного CI процесса с независимыми аккаунтами/ключами и поддельным серверным registry/fetch transport. Он не подтверждает реальную работу Cloudflare D1, реальный сетевой transport между браузерами или production rollout.
- `main`, production Worker, D1 bindings и Worker Secrets не изменялись. UI отправки сообщений остаётся отключённым.

### Следующий незакрытый этап

1. Создать приложение-уровневый MLS group session manager, который использует зарегистрированную ActiveDeviceSession, клиентский удалённый AuthenticationService и MlsStateVault для create/load/add/join/send/process operations. Пока это отдельный модуль без включения UI/transport.
2. Обеспечить безопасный одноразовый lifecycle private KeyPackage: хранить его зашифрованным до Welcome/join, после успешного использования удалять локальную запись и очищать in-memory secrets по правилам ts-mls.
3. Добавить тесты manager на повторное открытие, смену аккаунта, обработку неверного Welcome, unknown/revoked credential и повторное использование одноразового KeyPackage.
4. После этого проектировать реальный encrypted message transport и двухбраузерный тест; UI отправки включать только после сквозной проверки через реальный серверный registry и transport.


## Verified checkpoint: application MLS group manager and buffer-safe messaging — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit: `2e3e8320f0f769e6d6dda4e90c43b0a0c77ea6c8` (`fix: accept optional MLS sender leaf index`); включает `src/client/mls-group-manager.ts`, manager integration tests and follow-up buffer-lifetime fixes.
- `createMlsGroupManager` создаёт context с клиентским remote AuthenticationService, использующим зарегистрированную ActiveDeviceSession.
- Manager поддерживает prepare one-time KeyPackage, create group, load persisted group, join from Welcome, process KeyPackage + Add/Commit, send application message and process incoming MLS message. Group/epoch state is saved to encrypted MlsStateVault and read back before operation returns.
- Одноразовый PrivateKeyPackage хранится только как encrypted vault record, расшифровывается для Welcome/join, удаляется после успешного сохранения и повторного чтения joined ClientState. При ошибке join остаётся доступен для retry.
- Операции группы сериализуются в очередь, чтобы параллельные send/process не использовали один sender ratchet state дважды. При неопределённой ошибке сохранения manager fail-closed и не продолжает на потенциально устаревшем epoch.
- Входящие и исходящие сообщения, Welcome/Commit и plaintext копируются из ts-mls result до dispose старого ClientState backing buffer. Это устраняет обнаруженный AEAD отказ: исходящее PrivateMessage могло содержать byte views на старое состояние, которое очищалось при смене lease.
- По контракту ts-mls успешная ветка очищает только `consumed`; `consumedOnReject` содержит буферы, потенциально используемые успешным новым ClientState, и не очищается в success path.
- В manager используется явно передаваемый Ratchet Tree из Add/Commit вместе с Welcome; joiner проверяет дерево относительно подписанного GroupInfo/tree hash средствами ts-mls.
- `test/mls-group-manager.test.mjs` проверяет двух аккаунтов: отказ при temporarily revoked/unknown credential, KeyPackage preparation and encrypted storage, add/commit/Welcome/join, one-time KeyPackage deletion, encrypted message round-trip, close/reload обеих сессий, обратное сообщение после восстановления и отказ при использовании чужого master key.
- GitHub Actions run #151 (`47671548412`) завершился **SUCCESS**: TypeScript, **83/83 теста**, migration checks и Wrangler Worker dry-run; dry-run без реального Cloudflare deploy.
- Render preview `sky-messenger-preview` для того же commit имеет статус **LIVE**, deploy `dep-dcaoijc9v7es7381t26g`.
- Это автоматизированный протокольный тест внутри CI: fetch/registry эмулируется, реальное D1, браузерный сетевой транспорт и пользовательский интерфейс не подключены. Production E2EE пока не включён, сообщения в UI остаются отключёнными.
- `main`, production Worker, D1 bindings and Worker Secrets не изменялись.

### Следующий незакрытый этап

1. Добавить wire-format transport boundary: кодирование/декодирование MLS Message по официальным ts-mls codecs с ограничениями размера и проверкой полной длины, сохраняя один раз serialized bytes для retry.
2. Добавить server-side opaque delivery/store для MLS public messages, Welcome и KeyPackages без доступа сервера к plaintext; связать с реальной D1 registry validation только после согласованной миграции и отдельного разрешения на production config.
3. Провести двух браузеровый тест через реальный preview Worker + D1/test database и реальный HTTP delivery, сохранив same-origin/session guards.
4. Только после этого подключать UI отправки сообщений. Не утверждать production-ready E2EE до реального end-to-end test.


## Verified checkpoint: bounded MLS wire-format boundary — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся открытым Draft против `main`; merge не выполнялся.
- Кодовый commit: `0fe51a59031d18e2edd74c033582a7315478005b` (`test: exercise MLS manager over serialized wire messages`).
- Добавлен `src/client/mls-wire.ts`: официальные `mlsMessageEncoder` / `mlsMessageDecoder` ts-mls 2.0.0, предел wire payload **4 MiB**, reject пустого/переполненного/обрезанного пакета и лишних байтов после одного MLS сообщения.
- Decoder работает на независимой копии входа, клонирует распарсенную структуру и затем очищает временный входной буфер. Возвращаемые значения не зависят от транспортного ArrayBuffer.
- `test/mls-wire.test.mjs`: KeyPackage round-trip, независимость от входного буфера, reject truncated/trailing/oversized/empty payloads.
- `test/mls-group-manager.test.mjs` теперь передаёт KeyPackage, Welcome и application messages между manager-сессиями через encode/decode MLS wire boundary, а не только внутренние JS объекты.
- GitHub Actions run #155 (`47671928039`) завершился **SUCCESS**: TypeScript, **85/85 тестов**, migration checks и Wrangler Worker dry-run; реального Cloudflare deploy не было.
- Render preview `sky-messenger-preview` для того же commit имеет статус **LIVE**, deploy `dep-dcaoka463mjs73akmmm0`.
- PR #1 Draft открыт, HEAD `0fe51a59031d18e2edd74c033582a7315478005b`; main/base SHA `3fea255d6eb3820854ad427d3fe5c9aa56a48a3e`.
- Wire-format boundary готов для клиентской сериализации и строгого парсинга, но реальный HTTP/серверный транспорт не реализован; сообщения UI остаются отключёнными.
- `main`, production Worker, D1 bindings and Worker Secrets не изменялись.

### Следующий незакрытый этап

1. Исследовать существующие Worker auth/session, D1 schema и messaging routes, чтобы встроить доставку без дублирования схемы и без изменения существующих endpoints.
2. Спроектировать opaque delivery contract для сериализованных MLS KeyPackages, Welcome, Commit и application messages: сервер может маршрутизировать/хранить байты, но не расшифровывает содержимое.
3. Реализовать API/DB изменения отдельно и покрыть тестами same-origin + authenticated-session, sender/recipient membership, payload size, replay/idempotency, rate limits, device revocation and expiry. Использовать только текущую ветку и тестовые/preview environment; production D1 config не трогать.
4. После этого провести двухбраузерный end-to-end через реальный HTTP delivery и реальную серверную проверку account_devices. Только затем возвращаться к UI.

## Checkpoint: проект контракта непрозрачной MLS-доставки — 6 декабря 2026 г.

- Рабочая ветка: `feature/account-registration`; PR #1 остаётся Draft против `main`.
- Исходный HEAD: `3c4525762f5baab736e9b294786d5ddbfaa37447`; новый коммит меняет только `docs/MLS_TRANSPORT_CONTRACT.md` и этот журнал.
- Подтверждена разница между существующим JSON `EncryptedEnvelope` messaging API и сериализованными MLS wire bytes; эти модели нельзя смешивать.
- Зафиксирован проект KeyPackage publish/list/one-time claim и отдельного opaque delivery/poll/ack API, с BLOB storage, ACL по conversation membership, idempotency по client ID + digest и ограничениями размера.
- Отдельно описан текущий account-scoped session boundary: пока нет proof-of-possession, нельзя называть транспорт device-bound.
- **Код Worker, миграции D1 и клиентский transport не менялись.** `main`, production Worker, D1 bindings, Worker Secrets и платные ресурсы не затрагивались.
- Следующий этап после согласования продуктовых ограничений: отдельная миграция `0004`, Worker endpoints и негативные/race/idempotency tests на `feature/account-registration`.


## Current checkpoint: opaque MLS transport and targeted Welcome routing — 6 декабря 2026 г.

- Рабочая ветка: feature/account-registration.
- PR #1: открыт, Draft, base main; merge не выполнялся.
- Кодовый HEAD перед записью этого checkpoint: 41e9c21477b71bbe25442d0c803e5e0dfec2fea4 (test: align MLS non-member fixture with delivery schema).
- Подтверждённый SHA main на момент checkpoint: 16ac1d585d3ec10473827c672263cfa67d96c4c7.
- Добавлена отдельная миграция 0004_mls_transport.sql: mls_key_packages, mls_deliveries, mls_delivery_receipts, mls_rate_limits. Payload сохраняется только как BLOB, лимит 256 KiB; KeyPackage TTL 7 дней, delivery TTL 30 дней. Миграция пока не применялась к Cloudflare D1.
- Worker API подключён в src/mls/transport.ts: публикация KeyPackage, список и одноразовый claim в контексте беседы, отправка/опрос/ACK opaque MLS deliveries. Для публикации KeyPackage проверяется Ed25519 attestation активного устройства. Доставка ограничена участниками беседы, имеет rate limits и идемпотентность по sender/client ID + digest + контексту.
- Для MLS welcome выделена адресная доставка: обязательны recipient public ID и UUID KeyPackage; Worker проверяет, что именно этот sender ранее забрал KeyPackage у этого получателя и устройство не отозвано. В БД адресат и пакет связаны FK/trigger. Для обычных proposal, commit, application receipts создаются остальным участникам, но не отправителю.
- Клиентский адаптер src/client/mls-transport-api.ts публикует и получает пакеты, проверяет digest и соответствие device signing key/fingerprint/credential, отправляет и получает сериализованные MLS wire bytes, проверяет размер и wire-format, подтверждает доставку.
- Добавлены route и client tests, включая подпись KeyPackage, одноразовый claim, идемпотентность, бинарную целостность, отказ cross-origin/unauthenticated, исключение отправителя из receipts и адресный Welcome после claim.
- Запуск для HEAD fcdfcfb94c8ff05d687b6b83b84289651c41e922 (47676511155) завершился FAILURE: 96/96 Node-тестов прошли; SQLite migration checker обнаружил старые колонки в negative insert. Первая фикстура исправлена в 41e9c21, но в том же запуске выявилась ещё одна устаревшая duplicate-id фикстура.
- Run 47676722605 для HEAD 41e9c21 завершился FAILURE: 96/96 Node-тестов прошли; SQLite checker остановился на duplicate-id insert (9 SQL placeholders при 11 аргументах). Эта вторая фикстура исправлена в текущем коммите; повторный CI для обновлённого HEAD ожидается.
- Последний полностью зелёный набор до targeted-Welcome расширений: run 47675395024 для dd52f536942e48e735694084c85710d1c7865819: 94/94 Node-теста, migration checks и Wrangler Worker dry-run пройдены. Это не включает более позднее изменение адресации Welcome.
- src/client/mls-transport-api.ts пока является API-слоем: отправка сообщений в пользовательском UI не подключалась. Реальный двухбраузерный round-trip через Worker + D1 ещё не выполнен.
- main, production Worker, production D1, Worker bindings/secrets и платные ресурсы не изменялись. Реальный Cloudflare deploy не выполнялся.

### Следующий незакрытый этап

1. Получить результат CI run 47676722605; исправлять только конкретные обнаруженные ошибки и снова фиксировать небольшими коммитами.
2. После зелёного CI проверить гонки/идемпотентность и lifecycle receipts/expiry на реальной тестовой D1, не применяя миграцию к production.
3. Реализовать надёжную локальную очередь serialized MLS deliveries/retry, чтобы сетевой обрыв не терял пакет и не приводил к повторной обработке ratchet state.
4. Провести двухбраузерный end-to-end через тестовый Worker + D1 и только затем подключать UI отправки сообщений.

## Checkpoint: MLS delivery SQL fixtures — 6 декабря 2026 г.

- Текущий кодовый HEAD перед этим документальным checkpoint: dffa1744a31f578477afee9e795ecbfb4b09888b (test: fix MLS routing constraint fixture bindings).
- Ветка feature/account-registration; PR #1 остаётся Draft, base main. main и production не изменялись.
- GitHub Actions run 47676869698 для HEAD 8345956 завершился failure после 96/96 успешных Node-тестов: SQLite checker обнаружил 11 placeholders и 10 значений в отрицательной проверке routing metadata.
- Исправлено в dffa174: в фикстуру добавлен отдельный client_message_id, теперь packet_type и payload стоят на своих местах. Run 47676979472 для dffa174 на момент записи выполняется; итог CI пока не подтверждён.
- Проверенный client transport API поддерживает publish/list/claim KeyPackage и send/poll/ack delivery; локальное IndexedDB хранилище MLS пока содержит только зашифрованные private-key-package и client-state записи.
- Следующая задача после зелёного CI: спроектировать локальную зашифрованную очередь исходящих/входящих deliveries с атомарными статусами и защитой от повторной обработки MLS ratchet state. Не включать автоматический retry после неопределённого результата без проверки идемпотентности сервера/сохранённого MLS state.
- Не выполнялись: D1 migration на Cloudflare, production deploy, merge в main, UI integration, реальный двухбраузерный round-trip.

## CI result update — 6 декабря 2026 г.

- Run 47676979472 для commit dffa1744a31f578477afee9e795ecbfb4b09888b: все основные шаги workflow завершились success — npm install, typecheck, 96/96 Node tests, SQLite migration checker, Vite build и Wrangler Worker dry-run.
- GitHub API пометил общий workflow run как cancelled, несмотря на success у всех семи шагов job, включая Complete job. Поэтому это подтверждение успешного выполнения проверочного шага, но не формальный зелёный conclusion всего run; причина итогового cancelled не установлена.
- Worker dry-run собрал 20 assets; общий размер upload 514.91 KiB (gzip 172.00 KiB). Binding в dry-run только ASSETS; реальный deployment не запускался.
- Не начинать очередь доставки до формального выяснения CI conclusion? Нет: технические проверки основного шага прошли, но отдельный следующий коммит должен сперва быть маленьким и тестируемым; production/D1 по-прежнему не трогать.

## Durable MLS queue design checkpoint — 6 декабря 2026 г.

- Добавлен документ docs/MLS_DURABLE_QUEUE.md (commit 1a1c429c38016be2b16071d03a1ea25dc90fbe54): описаны атомарная запись ClientState + outbox/inbox, шифрование очереди, неизменяемые retry bytes/idempotency ID, ACK без повторной обработки ratchet и crash/two-tab тесты.
- Важная текущая особенность кода: mls-group-manager.ts сохраняет новый ClientState до возврата outgoing/incoming результата; transport API вызывается отдельно. Это создаёт потерю outgoing packet при crash и replay-риск для inbound delivery. UI integration откладывается до устранения.
- Текущий CI run 47677095976 для commit afe70142863fd8a4b266bc804b1e2edd9a7a5930 завершился conclusion=success. Подтверждены typecheck, 96/96 Node tests, migration checker, Vite build и Wrangler Worker dry-run.
- Новый run 47677236182 для commit 1a1c429c38016be2b16071d03a1ea25dc90fbe54 на момент checkpoint queued.
- Последовательность реализации: (1) IndexedDB v2 + атомарный multi-store transaction, (2) отдельное шифрование queue envelopes и AAD binding, (3) atomic group-manager send/process, (4) retry/ACK worker, (5) crash/restart и multi-tab tests, (6) UI/two-browser E2E.
- Все изменения остаются в feature/account-registration; PR #1 открыт как Draft к main. Production Worker и D1 не затрагивались.

## Atomic local MLS storage primitive — 6 декабря 2026 г.

- Commit 3a63cd0689d3e2032729f68414e64575a8cf05e3 adds MlsStateStore.putBatch(records): validates a bounded batch (1–8), rejects duplicate compound keys, and writes encrypted records through one IndexedDB readwrite transaction.
- Added transport-outbox and transport-inbox record kinds. Added focused test for state + outbox record batch persistence and invalid batch rejection.
- This is a storage primitive only: no queue payload encryption API, group-manager atomic send/process integration, retry worker, or exactly-once guarantee yet. Existing IndexedDB schema remains version 1 and the current fake IndexedDB test only exercises successful batch persistence; transaction-abort behavior still needs stronger coverage.
- CI run 47677095976 for afe7014 is confirmed success. Run 47677272198 for design-doc commit 9aee1a2 is/was in progress; run 47677353351 for code commit 3a63cd0 is pending at this checkpoint.
- Branch remains feature/account-registration; PR #1 remains Draft. main, Cloudflare D1 and production Worker remain untouched.

## Encrypted MLS transport queue envelope — 6 декабря 2026 г.

- Commit 9209455cdb677eb83eb2d14df8e881d8fcadf56d adds a distinct MLS envelope purpose `mls-transport-queue`, with HKDF/AES-GCM key separation and AAD bound to accountPublicId + recordId.
- Added encryptMlsQueueBytes/decryptMlsQueueBytes with a 256 KiB plaintext cap and explicit caller-owned plaintext wiping contract.
- Added test coverage for encrypt/decrypt round-trip and rejection when the record binding changes. Queue envelope payload remains opaque; metadata/status schema and vault-level atomic API are not yet implemented.
- Run 47677396207 for b9430f7 completed success. New run for the queue-envelope commit is being scheduled; do not infer test success until GitHub reports completion.
- Current work remains on feature/account-registration. No production deployment, D1 migration, or main-branch change.

## Atomic vault queue persistence API — 6 декабря 2026 г.

- Commit f9302b6d62e72c34a535917c19bde9a60fead018 adds MlsStateVault.saveClientStateWithQueueRecord(...). It encrypts the next ClientState and the bounded opaque queue payload before opening IndexedDB, then submits both envelopes through one MlsStateStore.putBatch transaction.
- The method accepts explicit transport-outbox/transport-inbox record kind and uses independent purpose-separated envelope encryption. It is a primitive only: group-manager send/processIncoming do not call it yet, and the transport queue is not yet pumped or ACKed.
- Queue record metadata is not yet persisted separately (direction currently represented by the store kind); lifecycle state, delivery ID, immutable retry context and status transitions remain next work.
- Last confirmed successful workflow is run 47677396207 for b9430f7. Run for commit 9209455 is being checked; run for f9302b6 should be verified after completion.
- No changes to main, production Worker or D1.


## Atomic outgoing MLS send integration — 6 декабря 2026 г.

- GitHub Actions run 47677865373 для commit a7975147d721a01dcd5bac00edafa544d19571c7 завершился **SUCCESS**; job 146171786807 и все шаги workflow завершились success.
- MlsGroupManager.send() теперь сериализует application message один раз и формирует immutable outbox payload с clientMessageId, group/queue record IDs, packet type, timestamp и точными MLS wire bytes.
- Новый ClientState и encrypted transport-outbox record сохраняются через saveClientStateWithQueueRecord() в одной IndexedDB readwrite batch transaction. Только после успешной транзакции метод возвращает сообщение; при ошибке сессия переводится в poisoned state.
- Добавлен integration test: после send существует ровно одна зашифрованная outbox-запись, payload расшифровывается только с правильным AAD, а восстановленные wire bytes декодируются в тот же MLS пакет.
- Это закрывает crash gap для outgoing application send на уровне локальной атомарной записи. HTTP отправка, retry worker, ACK/удаление outbox, atomic Commit/Welcome и inbound delivery marker пока не подключены.
- Ветка feature/account-registration; main, production Worker, production D1 и Cloudflare secrets/bindings не изменялись. Реальный deploy не выполнялся.


## CI failure analysis and test corrections — 6 декабря 2026 г.

- Run 47678274448 для e2a52f49e705f69bf80f2c6939c4ae780012e60b завершился FAILURE: typecheck прошёл, но Node suite показал 96/98.
- Ошибка MLS queue assertion: тест фильтровал outbox по kind без accountPublicId, хотя fixture использует общий store для двух аккаунтов. Исправление ограничивает выборку accountA.
- Ошибка key-envelope tamper test: замена первого base64url символа на `A` могла оставить строку неизменной, если исходный символ уже `A`. Исправление гарантированно меняет последний символ ciphertext.
- Production и main не затрагивались; исправления ограничены тестами и журналом.


## Follow-up correction for queue integration test — 6 декабря 2026 г.

- Run 47678505579 для b7396ccc457a2a187524cabe6ba1906d84f645ad завершился FAILURE из-за оставшейся фикстуры: ранее в том же тесте намеренно сохраняется тестовая outbox-запись `outbox:group-one:message-one`.
- Выборка теперь дополнительно ограничена префиксом `outbox:${groupA.recordId}:`, чтобы проверять только очередь текущей группы, а не fixture записи.
- Остальные проверки этого запуска, включая tamper test с гарантированным изменением ciphertext, прошли.


## Atomic inbound MLS delivery marker — 6 декабря 2026 г.

- `MlsStateVault.loadQueueRecord()` читает и расшифровывает account-bound inbox/outbox записи с проверкой типа.
- `MlsGroupSession.processIncomingDelivery(message, deliveryId)` вычисляет SHA-256 digest точных MLS wire bytes и до вызова `processMessage()` проверяет durable inbox marker. Повтор с тем же ID и digest возвращает `null`; тот же ID с другим пакетом отклоняется как collision/corrupt marker.
- Для новой входящей доставки следующий ClientState и encrypted marker (`deliveryId`, digest, group ID, status=processed) сохраняются одной batch transaction. При ошибке persistence сессия poison-ится.
- Добавлены integration checks: marker зашифрован и сохранён, duplicate пропускается до ratchet, marker переживает close/reload.
- Это локальная атомарность и duplicate suppression, не exactly-once network delivery. ACK retry worker и реальный poll/ACK orchestration ещё не подключены.
- CI run 47678651252 для commit 083ef5ef85c9ab20954db10be7f480a780b370ec завершился SUCCESS; 98/98 Node tests, typecheck, migration checks и Worker dry-run пройдены.
- Только feature/account-registration; main, production Worker, production D1, bindings/secrets не менялись.


## Inbound delivery typecheck correction — 6 декабря 2026 г.

- Run 47678873222 для 66e41305d701aacf8902fbf90b2845d1a3a0b15f завершился failure на TypeScript: общий helper возвращает `MlsIncomingResult | null`, тогда как legacy `processIncoming()` без delivery ID должен возвращать только `MlsIncomingResult`.
- Исправление сужает результат legacy метода и явно отклоняет невозможный null; новый `processIncomingDelivery()` сохраняет nullable duplicate contract.


## Inbound delivery CI verification — 6 декабря 2026 г.

- Run 47678973693 для commit c7a95cbe1719fe2a84f20d4c0f4379116544ec47 завершился **SUCCESS**: TypeScript, Node tests, SQLite migration checks и Wrangler Worker dry-run пройдены.
- `processIncoming()` legacy API сохраняет не-null результат; `processIncomingDelivery()` использует nullable duplicate result.
- Следующая тестовая проверка расширяет сценарий: один deliveryId нельзя повторно привязать к другому wire payload.


## Outbox retry pump — 6 декабря 2026 г.

- Run 47679108986 для commit 308e69edce5afcab0de34dcc851687c914fedaeb завершился **SUCCESS**: TypeScript, тесты, migration checks и Wrangler dry-run пройдены.
- `MlsStateStore.listByAccount()` использует существующий IndexedDB by-account index; schema version не меняется.
- `MlsStateVault.listQueueRecords()` расшифровывает только выбранное направление очереди и очищает временные payload bytes.
- `MlsGroupSession.flushOutbox(conversationId)` отправляет только записи текущей группы в порядке createdAt, использует исходный clientMessageId и exact wire bytes, удаляет запись только после подтверждения API. При сетевой ошибке запись остаётся для idempotent retry.
- Тест симулирует неопределённый ответ сервера: первая попытка падает, повтор отправляет тот же ID и те же bytes, затем удаляет запись после idempotent duplicate response.
- Поддерживается flush только application packets. Commit/Welcome/Proposal routing, automatic background scheduler, inbound poll/ACK orchestration и UI wiring остаются следующими этапами.
- Только feature/account-registration; main, production Worker/D1 и secrets/bindings не изменялись.


## Outbox pump typecheck corrections — 6 декабря 2026 г.

- Run 47679626838 для commit 13d994e891daeb1d8080f117ecfbf178604efec0 завершился failure на TypeScript.
- `loadGroup()` не передавал новый transport dependency в `createGroupSession()`; добавлена передача того же injected/default transport.
- IndexedDB `getAll()` возвращает `IDBRequest<any[]>`; generic `runStoreOperation` уточнён до `MlsStateRecord[]` вместо `unknown`.


## Outbox pump CI and inbound ACK orchestration — 6 декабря 2026 г.

- Run 47679742277 для commit e07041cb7678476e8ae7598be7ca989d6c43c14e завершился **SUCCESS**: TypeScript, тесты, migration checks и Wrangler dry-run пройдены.
- `MlsGroupSession.syncInbox(conversationId, after, limit)` получает серверную страницу opaque deliveries, обрабатывает каждую через atomic inbox marker + ClientState transaction и отправляет ACK только после локального commit.
- При ошибке ACK метод прекращает страницу; повторный poll проходит через `processIncomingDelivery()`, видит durable marker, не вызывает MLS ratchet повторно и отправляет ACK снова.
- Добавлен тест с потерянным ACK-ответом: первая обработка уже зафиксирована локально, вторая доставка дедуплицируется и подтверждается без повторного ratchet.
- Транспортная интеграция пока является явным API уровня group session; автоматический scheduler/background worker и UI wiring ещё не включены.
- Только feature/account-registration; main, production Worker/D1 и secrets/bindings не изменялись.


## syncInbox fresh-delivery coverage — 6 декабря 2026 г.

- Run 47680024873 для commit ebf22f48a95aebecea96d1b85e3e6c36b2f4e190 завершился **SUCCESS**.
- Дополнительный тест проверяет fresh delivery через `syncInbox()`: метод обрабатывает MLS message, сохраняет encrypted inbox marker и только затем ACK-ает серверную доставку.
- Сценарий также проверяет, что после предыдущего ACK retry новый пакет под другим deliveryId корректно проходит через ту же загруженную группу.


## Outbox recovery after group-session restart — 6 декабря 2026 г.

- Run 47680208485 для commit f04c2b2b761a9e61d73362fd7e2ece1078691d4f завершился **SUCCESS**.
- Дополнительный сценарий закрывает исходящую MLS-группу после неопределённого результата POST, заново загружает ClientState и повторяет flush из зашифрованной outbox.
- Проверяется, что retry после reload использует тот же clientMessageId и те же wire bytes; queue item удаляется только после успешного idempotent ответа.


## Cross-tab MLS group state lock — 6 декабря 2026 г.

- Закрыт следующий риск перед UI wiring: несколько вкладок больше не могут одновременно открыть одну и ту же MLS-группу и независимо продвинуть ratchet state.
- Добавлен Web Locks guard с ключом, разделённым по account public ID и group record ID. Блокировка берётся до create/join/load и удерживается на всё время жизни decrypted group session.
- Метод close() освобождает lock только после завершения очереди операций; ошибки создания/восстановления и отсутствие сохранённого состояния также освобождают lock.
- При отсутствии Web Locks API или занятой группе операция завершается fail-closed. Небезопасного fallback без межвкладочной синхронизации нет.
- Добавлены unit checks для удержания/освобождения lock, изоляции account/group scope и отказа без Web Locks; MLS manager integration test проверяет конфликт второго экземпляра до восстановления после close.
- Изменения только в feature/account-registration. main, production Worker/D1, secrets/bindings и deploy не затрагивались.
- GitHub Actions run 47681875095 для commit 3a28d5fee943d0563c12572d4cc3e67abcb94f75 завершился SUCCESS: TypeScript, тесты, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47681875095.


## Encrypted MLS inbox message recovery — 6 декабря 2026 г.

- Входящая MLS application delivery теперь сохраняет не только processed-marker, но и расшифрованные application bytes вместе с authenticated data внутри purpose-separated AES-GCM queue envelope.
- Добавлен бинарный version-2 формат inbox record (magic + bounded JSON header + raw message bytes + raw AAD); base64 для plaintext тела не используется, действует прежний общий лимит 256 KiB.
- Новое ClientState и полный encrypted inbox record сохраняются одной IndexedDB batch transaction до серверного ACK.
- MlsGroupSession.listStoredMessages(conversationId, limit) восстанавливает локальную историю только из записей текущей MLS-группы, проверяет storage key/header binding и возвращает caller-owned byte arrays; вызывающая сторона обязана очистить их после использования.
- Старые version-1 JSON markers продолжают дедуплицировать повторные доставки, но не содержат тела и поэтому не восстанавливают старые сообщения.
- Добавлены codec tests для binary roundtrip, arbitrary bytes/AAD, legacy marker, malformed/truncated record и size limit; manager integration test проверяет отсутствие plaintext в raw IndexedDB record и восстановление сообщения после close/reload.
- Изменения только в feature/account-registration. main, production Worker/D1, secrets/bindings и deploy не затрагивались.
- Первый CI run 47682594041 выявил пропущенные в TypeScript-интерфейсе поля длины бинарного заголовка; исправлено в commit 6f5562bdc3a46751c80fbbb2f60efa8f5f26d2ee.
- Следующий run 47682729885 дошёл до 105/106 успешных тестов и выявил только устаревшую JSON-проверку в manager integration test; проверка переведена на бинарный декодер в commit dc3fe6aacbf64db665c9a9015cf75f93ea8e3bac.
- GitHub Actions run 47682866899 для commit dc3fe6aacbf64db665c9a9015cf75f93ea8e3bac завершился SUCCESS: TypeScript, все 106 Node tests, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47682866899.


## Durable MLS Commit and Welcome outbox — 6 декабря 2026 г.

- `MlsGroupSession.addMember(keyPackage, delivery)` теперь требует conversation ID, public ID получателя и ID claimed KeyPackage; без валидного контекста handshake не продвигается.
- Commit и targeted Welcome сериализуются один раз и сохраняются как две зашифрованные outbox-записи вместе с новым MLS ClientState в одной IndexedDB batch transaction.
- Идемпотентные clientMessageId создаются до построения Commit. Welcome сохраняет неизменяемые recipientPublicId/keyPackageId; Commit не может содержать recipient routing.
- `flushOutbox()` теперь отправляет application, Commit и Welcome; для Welcome передаёт исходные recipient/claimed-KeyPackage поля. Retry после неопределённого ответа повторяет тот же Commit, затем Welcome.
- Manager integration test проверяет совместную batch запись state+двух пакетов, точные wire bytes, targeted Welcome routing, retry после закрытия/перезагрузки группы и удаление каждого queue item только после приёма сервером.
- Только feature/account-registration. main, production Worker/D1, secrets/bindings и deploy не менялись.
- Первый run 47683588829 для commit a2d54cfb6b3f95575e9910f68be1df3fb4803876 завершился неуспешно только из-за слишком узкого ожидания `mls_public_message` в тесте; библиотека `ts-mls` выдала допустимый PrivateMessage Commit. Проверка исправлена в commit 026a5a739c8792135d5484c1de9f2d5d58f5a425, теперь допускает оба формата, разрешённые transport contract.
- GitHub Actions run 47683794783 для commit 026a5a739c8792135d5484c1de9f2d5d58f5a425 завершился SUCCESS: TypeScript, 106/106 Node tests, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47683794783.


## Self-contained Welcome ratchet tree — 6 декабря 2026 г.

- `addMember()` теперь создаёт Commit с включённым штатным `ratchetTreeExtension: true`; аутентифицированное дерево попадает в Welcome GroupInfo.
- Интеграционный тест больше не передаёт ratchetTree через отдельный канал: второй клиент успешно присоединяется по точному сериализованному Welcome и своему KeyPackage.
- Это закрывает зависимость Welcome доставки от out-of-band ratchet tree; автоматическое получение Welcome и локального KeyPackage ещё остаётся отдельным следующим шагом.
- Изменения только в feature/account-registration; production не менялся.
- GitHub Actions run 47684649235 для commit aa8ae262fb1c932e8756a3780a21dc380f40a0d7 завершился SUCCESS: TypeScript, 106/106 Node tests, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47684649235.


## MLS Welcome poll KeyPackage reference — 6 декабря 2026 г.

- Poll API возвращает `keyPackageId` для targeted Welcome и `null` для application/commit/proposal; поле берётся из server-side `mls_deliveries.key_package_uuid`.
- Клиент проверяет обязательный UUID для Welcome и запрещает KeyPackage routing metadata у остальных типов пакетов.
- Server/client transport tests покрывают targeted Welcome poll mapping и отсутствие metadata у обычных deliveries.
- Это позволяет после перезапуска сопоставить Welcome с локальным KeyPackage record; приватные ключи серверу не передаются. Полный join/bootstrap будет следующим этапом.
- Только feature/account-registration; production не менялся.
- GitHub Actions run 47684335076 для commit 6283fd2a52d7840250519c168a8ee5dd80401592 завершился SUCCESS: TypeScript, тесты, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47684335076.


## Durable local KeyPackage pair and idempotent publication — 6 декабря 2026 г.

- Added a distinct `mls-public-key-package` encryption purpose and `public-key-package` IndexedDB record kind; the public and private halves are separately authenticated under account/record AAD.
- `MlsStateVault.saveKeyPackagePair()` writes the private and public KeyPackage records in one IndexedDB batch transaction; each half can be independently reloaded and wiped through its decoded lease.
- `MlsGroupManager.publishKeyPackage(packageId)` creates the pair only once, persists it before network publication, and restores the same pair on retry after an uncertain HTTP response or manager restart. A partial pair fails closed rather than generating replacement keys.
- Worker KeyPackage publication now recognizes the exact same package ID + device + digest + Ed25519 attestation and returns the original metadata with `duplicate: true`; reusing the ID for different bytes/device/attestation remains a 409 conflict.
- Tests cover purpose/AAD separation, atomic pair storage, encrypted-at-rest private and public bytes, manager restart and byte-identical publication retry, and server idempotency vs changed-payload conflict.
- Только feature/account-registration; main, production Worker/D1, secrets/bindings и deploy не менялись.
- GitHub Actions run 47686332932 для commit add77fc86ad7a25fa07e447c8b73b4b5ce0548ea завершился SUCCESS: TypeScript, тесты, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47686332932.


## KeyPackage publication typecheck correction — 6 декабря 2026 г.

- Run 47685914232 выявил только несовместимость TypeScript BufferSource для `Uint8Array<ArrayBufferLike>` при вычислении fingerprint публичного MLS signing key.
- Перед Web Crypto digest ключ копируется в обычный `ArrayBuffer`; значение и алгоритм SHA-256 не меняются.
- Первый run 47685914232 выявил только BufferSource type mismatch при SHA-256 digest публичного MLS signing key; ключ копируется в обычный ArrayBuffer перед Web Crypto вызовом в commit ea0fed828f4f3ca51baa7b89614e5ffe9df15bb4.
- GitHub Actions run 47686143635 для commit ea0fed828f4f3ca51baa7b89614e5ffe9df15bb4 завершился SUCCESS: TypeScript, 108/108 Node tests, migration checks и Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47686143635.


## Targeted MLS Welcome acceptance and ACK recovery — 6 декабря 2026 г.

- Added `MlsGroupManager.acceptWelcomeDelivery(conversationId, deliveryId)`; it polls the target delivery, requires `type=welcome` plus a valid `keyPackageId`, and loads the matching local encrypted private/public package pair.
- The receiver verifies the stored KeyPackage Credential/device signing key against the active registered device and joins using the Welcome-embedded ratchet tree, with no out-of-band tree input.
- New ClientState and a version-2 processed inbox marker are committed together in one encrypted IndexedDB batch before local one-time KeyPackage records are removed or the server ACK is sent.
- On an uncertain ACK result, the next call finds and validates the durable marker and restored group state, repeats cleanup/ACK, and does not process the Welcome twice. Ordinary `syncInbox` rejects Welcome packets so they cannot be treated as application messages.
- Manager integration test now exercises recipient publish -> Welcome delivery -> first lost ACK -> duplicate-deduplicated ACK retry -> load joined group, using the encrypted local pair.
- Changes only on feature/account-registration; no main/production/D1/secrets/bindings/deploy changes.
- Run 47687123496 для кодового commit `041150feabd2b03a490cd5776c0c461e4c341597` был отменён следующим push, run 47687163356 для `053e3b6` также был отменён последующей документационной правкой.
- Run 47687215860 для `25176d71e4e1b170ffcda17e722b7a6f1104af9b` выявил SyntaxError в `test/mls-group-manager.test.mjs`: повторное объявление `publicPackageRecordId`. Исправлено отдельным тестовым commit `d686322c39b66be1d9b89c13122fcc1b88891c55` с раздельным именем для пакета участника.
- Run 47687350731 для `d686322c39b66be1d9b89c13122fcc1b88891c55` выявил неверное состояние test fixture: после Welcome ACK оставался `deliveryAcknowledged = true`, из-за чего следующая application delivery не проходила через ACK retry. Флаг и счётчик сбрасываются перед отдельным application-сценарием в commit `cb5fb079683d6e906992ef313a0ceada2e09fa69`.
- GitHub Actions run 47687452697 для HEAD `cb5fb079683d6e906992ef313a0ceada2e09fa69` завершился **SUCCESS** 6 декабря 2026 г. в 18:48:36 UTC: TypeScript, 108/108 Node tests, migration checks, Vite build и Wrangler Worker dry-run пройдены. Worker не публиковался. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47687452697.

## MLS KeyPackage discovery exposed through group manager — 6 декабря 2026 г.

- `MlsGroupManager.listKeyPackages(conversationId, limit)` открывает клиенту список свободных публичных KeyPackages, доступных через общий conversation.
- `MlsGroupManager.claimKeyPackage(conversationId, packageId)` предоставляет одноразовый claim через настроенный или default transport; возвращается только публичный `KeyPackage` (private HPKE/init keys остаются в encrypted vault получателя).
- `MlsGroupManagerOptions.transport` теперь допускает подмену методов list/claim для тестов и контролируемых клиентских окружений; старые transport implementations остаются совместимыми.
- Добавлен тест делегирования обоих запросов через manager и проверки точных аргументов.
- GitHub Actions run 47687748956 для HEAD `7542ff08f9e14adc204610347b48249e1b89e2f2` завершился **SUCCESS** 6 декабря 2026 г. в 18:51:26 UTC: TypeScript, 109/109 Node tests, migration checks, Vite build и Wrangler Worker dry-run пройдены. Worker не публиковался. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47687748956.
- Изменения только в `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не затрагивались.

## End-to-end KeyPackage discovery, claim and Welcome test — 6 декабря 2026 г.

- Двухучастниковый MLS manager integration test теперь использует полный публичный путь приглашения: аккаунт B публикует пакет; аккаунт A получает его через `listKeyPackages()`, затем забирает через `claimKeyPackage()` и передаёт `KeyPackage` в `addMember()`.
- Тест больше не читает публичный пакет приглашённого напрямую из его локального vault для передачи приглашающей стороне.
- Проверено, что после claim пакет исчезает из списка доступных; повторный claim тем же получателем возвращает тот же пакет (идемпотентный retry после потерянного HTTP-ответа).
- Дальше тот же сценарий проверяет targeted Welcome, durable group-state + inbox marker, потерянный ACK и успешный ACK retry, а также удаление одноразовой локальной пары после успешного join.
- GitHub Actions run 47688083494 для HEAD `8d15ae6b4c9303dc27d24aaf0043f575ffb51bf4` завершился **SUCCESS** 6 декабря 2026 г. в 18:55:05 UTC: TypeScript, 109/109 Node tests, migration checks, Vite build и Wrangler Worker dry-run пройдены. Worker не публиковался. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47688083494.
- Изменения только в `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не затрагивались.

## Детерминированная идентичность MLS-группы по SKY conversation — 6 декабря 2026 г.

- Добавлен domain-separated `mlsConversationGroupId(conversationId)`: UUID беседы нормализуется в lowercase и преобразуется в стабильный MLS Group ID с префиксом `SKY-MESSENGER|MLS-CONVERSATION|v1|`.
- `mlsConversationGroupRecordId(conversationId)` возвращает детерминированный ключ зашифрованной записи в IndexedDB; функции отклоняют некорректный UUID беседы.
- `createMlsConversationGroup(manager, conversationId)` и `loadMlsConversationGroup(manager, conversationId)` дают клиенту безопасный единый путь создания/восстановления группы без ручного выбора Group ID.
- Двухучастниковый интеграционный тест теперь создаёт группу приглашающего из conversation ID, принимает Welcome на втором аккаунте и восстанавливает группу по тому же conversation ID. Подтверждено совпадение record ID и MLS epoch на обоих устройствах.
- Добавлен отдельный тест стабильности lowercase/uppercase UUID, domain separation и отказа при невалидном ID.
- GitHub Actions run 47688321851 для HEAD `cb975772e449d02db8695f229b4dfabd8f441597` завершился **SUCCESS** 6 декабря 2026 г. в 18:57:19 UTC: TypeScript, 110/110 Node tests, migration checks, Vite build и Wrangler Worker dry-run пройдены. Worker не публиковался. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47688321851.
- Изменения только в `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не затрагивались.

## Encrypted local outgoing MLS message history — 6 декабря 2026 г.

- `MlsGroupSession.send(message, authenticatedData, conversationId)` теперь поддерживает conversation-bound history: при переданном `conversationId` исходящие plaintext bytes и authenticated data кодируются как version-2 binary message record с `direction: outbound` и `status: sent`.
- В одной атомарной vault-транзакции сохраняются новый MLS ClientState, immutable ciphertext outbox и локальная history-запись. Для истории используется тот же account/group-bound AES-GCM queue envelope; plaintext не записывается в IndexedDB.
- Outbox содержит только точные serialized MLS ciphertext bytes и idempotency ID. После подтверждения сервером удаляется только outbox; local history остаётся и доступна через `listStoredMessages()`.
- `listStoredMessages()` возвращает входящие и исходящие записи с полем `direction`. Для автоматической фиксации исходящей истории клиент обязан передавать `conversationId` третьим аргументом `send()`.
- Регрессионные проверки подтверждают восстановление исходящей истории после перезапуска, сохранение после server acceptance, отсутствие исходного plaintext в raw vault envelope и отсутствие plaintext в outbox payload.
- GitHub Actions run 47688908120 для code HEAD `9349d7a1ecd348e57905290f04b423de8a777163` завершился **SUCCESS** 6 декабря 2026 г. в 19:03:01 UTC: TypeScript, 111/111 Node tests, migration checks, Vite build и Wrangler Worker dry-run пройдены. Worker не публиковался. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47688908120.
- Дополнительный security assertion commit `530162ca84883cca0b71a34a78126b61bb1bd833` прошёл run 47689044165: **111/111 tests, SUCCESS**. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47689044165.
- Только `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не менялись.

## Conversation-level MLS orchestration service — 6 декабря 2026 г.

- Добавлен `src/client/mls-conversation-service.ts` — единый прикладной слой поверх `MlsGroupManager`: `prepareMlsConversationInvitation`, `acceptPendingMlsWelcomes`, `flushMlsConversationOutbox`, `sendMlsConversationMessage` и `syncMlsConversation`.
- Приглашение принимает конкретный заранее выбранный `packageId`; helper сначала выполняет claim, затем открывает/создаёт conversation-bound группу, атомарно ставит Commit + Welcome в очередь и закрывает group session в `finally`. Выбор устройства/пакета остаётся явным решением вызывающего UI.
- Сетевой flush отделён от epoch-changing шага приглашения. После неопределённой ошибки доставки нужно вызывать `flushMlsConversationOutbox`, не повторяя `addMember`. При неопределённом результате самого claim можно повторить claim с тем же `packageId`: сервер поддерживает идемпотентный повтор тем же получателем.
- `syncMlsConversation` принимает pending Welcomes по delivery ID до обычного inbox sync, затем возвращает локальную историю. Plaintext buffers принадлежат вызывающему коду и должны быть очищены после отображения.
- Добавлено 7 service-level тестов на порядок операций, отсутствие KeyPackage, последовательное принятие Welcome, освобождение group lock при ошибке flush, отправку/flush, sync и валидацию.
- GitHub Actions run 47689600460 для commit `796d74ce7c71370f2b91255ce3fc51dbfaaa6cd2` завершился **SUCCESS**: 118/118 Node tests, TypeScript, migration checks, Vite build и Wrangler Worker dry-run пройдены. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47689600460.
- Claim-order correction commit `5aebdcef4c034049060a0fc43b5496ee977e15ea` также прошёл run 47689796746: **118/118 tests, SUCCESS**. URL: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47689796746.
- Ограничение следующего этапа: сервис ещё не подключён к PWA UI. Также пока нет отдельного durable invitation-operation ledger для восстановления исхода, если вкладка аварийно завершится ровно после сохранения `addMember`, но до возврата результата UI; production UI нужно подключать после отдельного решения этой идемпотентности.
- Только `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не менялись.

## Interruption-safe checkpoint: invitation ledger investigation — 6 декабря 2026 г.

- Verified branch HEAD before checkpoint: `de30ebd9cba42dec487f0c390f8108eda2dc11e3` (`docs: record conversation-level MLS service checkpoint`).
- Последний кодовый этап — conversation orchestration service `src/client/mls-conversation-service.ts`; его исходная реализация `796d74c` и поправка порядка claim `5aebdce` прошли GitHub Actions: 118/118 тестов, TypeScript, миграции, Vite build и Wrangler dry-run.
- Документационный checkpoint `de30ebd` тоже прошёл CI run 47689978976: SUCCESS, 118/118 тестов. PR #1 остаётся Draft и направлен в `main`; merge не выполнялся.
- Изучены `mls-state-store.ts`, `mls-vault.ts`, `key-envelopes.ts` и `mls-group-manager.ts`. Уже существует атомарный `putBatch` для IndexedDB и отдельный purpose `mls-transport-queue`, но пока нет выделенного kind/purpose и vault API для durable invitation-operation ledger.
- В текущем прерванном рабочем проходе изменения кода не записывались и не коммитились. Следующий этап — отдельный `invitation-ledger` record kind + purpose-separated AES-GCM envelope, затем атомарная запись ledger вместе с group ClientState и двумя outbox-пакетами Commit/Welcome.
- Важный инвариант: если ledger фиксирует операцию как committed, восстановление только повторно отправляет сохранённые Commit/Welcome и никогда повторно не вызывает `addMember`. Повтор claim до коммита должен использовать тот же выбранный `packageId` и оставаться идемпотентным.
- Только ветка `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не затрагивались.


## Durable invitation-operation ledger — investigation checkpoint — 7 декабря 2026 г.

- Продолжение ведётся только в `feature/account-registration`; PR #1 остаётся draft против `main`. Production Worker, `main`, D1, Worker Secrets/bindings и deployment не затрагиваются.
- Повторно проверены существующие MLS persistence primitives: `MlsStateStore.putBatch()` атомарно пишет до 8 encrypted records; `MlsStateVault.saveClientStateWithQueueRecords()` атомарно сохраняет group ClientState и Commit/Welcome outbox; MLS envelopes уже используют HKDF-SHA-256 + AES-256-GCM с AAD, включающим purpose/account/record ID.
- Сейчас отсутствует отдельный `invitation-operation` record kind, purpose-separated envelope codec и vault API для сохранения/восстановления операции приглашения.
- Существующий `prepareMlsConversationInvitation()` выбирает KeyPackage, выполняет claim и затем `group.addMember()`; если вкладка завершится после атомарного сохранения нового epoch/outbox, но до возврата результата, UI не имеет operation ID/ledger для безопасного восстановления результата.
- Следующая реализация должна создавать стабильный operation ID до claim, хранить выбранные `conversationId`, recipient, `packageId` и device ID в зашифрованной записи, а переход в committed выполнять в одной IndexedDB транзакции с новым ClientState и точными Commit/Welcome outbox bytes. Восстановление committed операции должно только повторно отправлять сохранённые bytes и никогда не вызывать `addMember()` повторно.
- Необходимо отдельно обработать незавершённый claim: повторять только тот же `packageId` (серверный claim идемпотентен для того же получателя), а конфликтующие operation ID/metadata отклонять. Не хранить plaintext, приватные KeyPackage-ключи или recovery phrase в ledger.
- На этом checkpoint код не менялся; это зафиксированный план следующего небольшого кодового шага. CI для документационного коммита будет проверен после push.


## Invitation ledger persistence primitives — 7 декабря 2026 г.

- Добавлен отдельный HKDF/AES-256-GCM purpose `mls-invitation-operation` с account/record binding; сериализованные записи ограничены 16 KiB. Изменения: `src/client/key-envelopes.ts`.
- IndexedDB record kind расширен значением `invitation-operation`; существующая схема БД не требует миграции, поскольку kind хранится как значение записи. Изменения: `src/client/mls-state-store.ts`.
- Vault получил API для save/load/list зашифрованных invitation-operation records и отдельный batch API, который способен атомарно сохранить group ClientState, ровно два transport queue records и ledger entry в одной IndexedDB readwrite-транзакции. Изменения: `src/client/mls-vault.ts`.
- Проверенные коммиты этого подэтапа: `988e8eae36c97f038feae183b5d439b4d29bedc4`, `82785d0e86cea1e791a1d973d1bb45b41270b327`, `39ba3530a9a384455b5cc109754db5b14aa428db`.
- Эти изменения пока являются persistence primitives: orchestration и group-manager ещё не подключены, автоматическое восстановление операций ещё не реализовано. Следующий шаг — tests для encryption/vault, затем атомарно связать `addMember` с committed ledger и добавить list/recover API в manager/service.
- CI документационного checkpoint `29e490110eae759cb8d7815958674cd0f521d823` завершился SUCCESS (run 47690404649); Typecheck/tests/Worker dry-run job прошёл. Текущие три кодовых коммита ожидают собственного CI после следующего checkpoint.
- Только `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings и deployment не затрагивались.


## Durable MLS invitation ledger integration — 7 декабря 2026 г.

- Ledger подключён к реальному пути `MlsGroupSession.addMember()`: после создания Commit/Welcome менеджер кодирует committed operation и атомарно сохраняет новый MLS ClientState, оба неизменяемых outbox-пакета и encrypted ledger entry через один IndexedDB `putBatch`.
- `prepareMlsConversationInvitation()` теперь создаёт durable prepared operation до сетевого claim; operation ID можно передать явно, а если вкладка завершилась до возврата результата — UI может восстановить записи через `listMlsConversationInvitationOperations()`. Повтор операции с тем же ID/KeyPackage безопасен; committed запись возвращается без повторного claim или `addMember`.
- Защита от stale-write: prepared ledger entry намеренно не перезаписывается после claim. Device ID переносится только в in-memory payload; committed запись появляется атомарно вместе с MLS epoch и outbox. Это не позволяет параллельному старому запросу затереть уже committed статус.
- Внутри group session повторный вызов для уже committed operation ID блокируется до `processKeyPackage/createCommit`. Существующий retry транспортных пакетов остаётся отдельным действием и использует сохранённые точные ciphertext bytes.
- Добавлены проверки codec, отдельного криптографического purpose, encrypted vault save/load/list, service-level recovery без повторного claim, фильтрации записей и интеграционный тест, проверяющий committed ledger + оба outbox-пакета после одного атомарного добавления участника.
- CI run 47691281504 выявил TypeScript ошибку отсутствующего импорта `mlsConversationGroupRecordId`; исправление внесено в `e501d254279a5c5be436318fe0f6e7b1b0e57128`. Следующий CI должен подтвердить исправление и полный набор тестов; до успешного CI код не считается проверенным.
- Текущий кодовый HEAD перед этим checkpoint: `e2e85317cafa6e993d1620f61743d64d78a4bf7c`; текущая правка импорта находится в `e501d254279a5c5be436318fe0f6e7b1b0e57128`. PR #1 остаётся Draft; merge и production deploy не выполнялись.
- Только `feature/account-registration`; `main`, production Worker, D1, Secrets/bindings не менялись.


### CI feedback and test-fixture corrections — 7 декабря 2026 г.

- CI run 47691469506 завершился FAILURE после TypeScript/typecheck прохода и выполнения 125 Node tests: 123 passed, 2 failed в новых test fixtures, не в production code path.
- Причина теста service: mock сохранял ссылку на payload, который корректно обнуляется вызывающим service после завершения операции. Mock теперь копирует bytes до очистки: commit `8deb5d252058cfd14fd4e2060a3fdbdc4b63cacd`.
- Причина vault test: fake IndexedDB не реализовывал уже используемый реальным store index `by-account`; fixture теперь поддерживает `index().getAll()`: commit `247de623d5f1bb25f7a9e8d7fc053b75b8b4031e`.
- Следующий CI запускается на обновлённом HEAD; до его SUCCESS задача остаётся непроверенной. Новых изменений в production/Worker нет.


- CI run 47691642161 (run #263) прошёл TypeScript и остальные проверки до Node tests; результат 124/125. Единственный сбой — неверное ожидание в новом тесте: чтение ledger под чужим account ID корректно возвращает `null`, а не ошибку, поскольку составной ключ IndexedDB не находит запись. Исправлено в `c54592f99c13af5d80d760480b5c9c27294db8dd`.
- Следующий CI на актуальном HEAD должен подтвердить 125/125 тестов, migration checks, Vite build и Worker dry-run; до результата SUCCESS завершение этапа не заявляется.


### Durable invitation ledger CI verification — 7 декабря 2026 г.

- GitHub Actions run #265 (`47691763972`) для HEAD `4e2e372230764382ec90ac9f765d4e3e6b08e010` завершился **SUCCESS**.
- TypeScript typecheck прошёл; Node tests: **125/125 passed, 0 failed**; migration check, Vite build и Wrangler Worker dry-run завершились успешно. Worker не публиковался.
- Последний исправленный тест подтверждает, что другой account ID не видит чужую invitation-operation запись (возвращается `null` из-за account-scoped IndexedDB key).
- Текущий результат относится к ветке `feature/account-registration`; PR #1 остаётся Draft против `main`. Merge, production Worker deploy, D1 и Secrets/bindings не менялись.


### Invitation recovery workspace integration — 7 декабря 2026 г.

- После успешной проверки durable Invitation Ledger начато подключение его к PWA account workspace. `src/client/main.ts` теперь создаёт `MlsGroupManager` только после успешного подтверждения активного устройства; manager использует действующий account master key и зарегистрированную device session.
- После входа и завершения регистрации интерфейс повторно загружает контакты/переписки и читает зашифрованные invitation-operation записи для доступных conversation UUID через `listMlsConversationInvitationOperations()`. Отображаются committed/prepared статусы без вывода секретов и ciphertext.
- Для prepared операции кнопка восстановления вызывает `prepareMlsConversationInvitation()` с теми же operation ID, recipient ID и KeyPackage ID, после чего запускает flush. Для committed операции доступен только flush сохранённого outbox; повторный `addMember()` не вызывается. Ошибка оставляет запись в журнале и разрешает безопасный повтор.
- При logout/pagehide ссылка на manager очищается вместе с активной device session. Серверные API, схема D1 и Worker runtime не изменялись.
- UI implementation commits: `7302246473a426ccd9fbeeccae3e91a8b9847106` (main.ts) и `29226f487bbf9674729c962c3c1487a05e380a6b` (styles.css). CI run #268 / `47693373487` запущен для текущего кода; результат ожидается, поэтому этап пока не помечен как проверенный.
- Изменения только в `feature/account-registration`; PR #1 остаётся Draft. Merge и production deployment не выполнялись.


### Invitation recovery workspace — CI verification — 7 декабря 2026 г.

- UI recovery is now wired to the authenticated device lifecycle. `main.ts` creates an in-memory `MlsGroupManager` only after device registration succeeds, clears it on logout/pagehide, and refreshes recovery UI after login/registration device setup.
- Recovery reads the encrypted local ledger directly through new `listMlsInvitationOperations()`; it no longer depends on the remote conversations endpoint being available. Prepared entries retry the exact operation ID + recipient + KeyPackage; committed entries only flush the existing outbox. The refresh is performed before remote contacts/conversations fetch, so a network failure does not hide locally recoverable operations.
- Added UI panel with prepared/committed state and explicit recovery/delivery actions. Added service test for offline ledger listing and byte-buffer clearing.
- First CI run #270 exposed TS2345 because TypeScript inferred the default `crypto.randomUUID()` return as a UUID template literal. The service parameter is now explicitly `operationId: string` (commit `875a6ccf8cfb465a6c9a7f92b8505ab75d53c185`).
- A race in account setup was corrected: the initial `showAccount()` no longer starts a competing messenger refresh before device manager creation; login/registration now refresh once after device registration attempt (commit `4ec68b4bfb7523d7284fe25d1c10cb77300c3d4f`).
- Offline recovery listing implementation: `fc7f7d6ed18cebfe94c1ddab4dae7954ce941832`; UI consumes the full local ledger: `7d1a3761278993e8303eff661a83e02ac6cbfdca`; regression test: `65c4b7c7e97bc4f2dbe161d712426678a23325f8`.
- GitHub Actions run #274 (`47693800332`) on HEAD `65c4b7c7e97bc4f2dbe161d712426678a23325f8` completed **SUCCESS**: TypeScript, **126/126 Node tests**, migration check, Vite build, and Wrangler Worker dry-run. Worker was not deployed.
- UI commits: `7302246473a426ccd9fbeeccae3e91a8b9847106` (`main.ts`) and `29226f487bbf9674729c962c3c1487a05e380a6b` (styles). Current branch HEAD before this doc update: `65c4b7c7e97bc4f2dbe161d712426678a23325f8`.
- PR #1 remains Draft against `main`; no merge. Production Worker, D1, secrets/bindings remain untouched.


### Tested invitation recovery orchestration — 7 декабря 2026 г.

- Добавлен `recoverMlsConversationInvitation(manager, operation)`: validates the durable operation record; for `prepared`, resumes the same claim using the original operation ID + KeyPackage ID and then flushes; for `committed`, skips claim/group mutation entirely and only flushes the persisted outbox.
- PWA recovery buttons now call this shared orchestration helper instead of duplicating state-dependent logic in DOM handlers. The helper returns the number of packets accepted/confirmed by transport for user-visible feedback.
- Added tests for both branches: committed recovery proves there is no claim/create/addMember and only saved outbox flush occurs; prepared recovery proves the exact original package is claimed once, member is added once, then outbox flushes. Added local-ledger listing test without conversation API dependency.
- GitHub Actions run #278 (`47694077172`) on code HEAD `c3affe21613297f01334dbb1149b081529d52ffd` completed **SUCCESS**: TypeScript, **128/128 Node tests**, migration check, Vite build and Wrangler Worker dry-run. Worker was not deployed.
- Commits in this increment: `10b32365aad625fe1b0df27ab6ff861a7536867e` (recovery service helper), `443e9ded050075cb33c7f3697abb349107749e50` (UI uses helper), `c3affe21613297f01334dbb1149b081529d52ffd` (prepared/committed recovery tests). Current branch HEAD before this documentation update: `c3affe21613297f01334dbb1149b081529d52ffd`.
- PR #1 remains Draft; merge not performed. Only `feature/account-registration` changed; `main`, production Worker, D1 and secrets/bindings remain untouched.

 
### User-facing KeyPackage invitation and Welcome acceptance — 7 декабря 2026 г.

- Added an MLS connection panel inside each direct conversation: publish this device's one-time public KeyPackage, list other members' available device packages, explicitly invite one selected device, and manually/periodically sync targeted Welcome deliveries.
- The owner publishes with `MlsGroupManager.publishKeyPackage(crypto.randomUUID())`; the private/public KeyPackage pair is encrypted in the local vault before publication. The server exposes only packages owned by another member of the shared conversation; the client displays owner SKY ID, shortened device ID and expiry metadata.
- Invitation action calls the durable orchestration service with the exact selected package ID, then flushes the persisted Commit + targeted Welcome outbox. The recipient side polls for Welcome and calls the existing safe Welcome acceptance flow; the local one-time KeyPackage pair is consumed only by the manager after the joined state/inbox marker are durable.
- A deterministic initiator rule avoids split-brain bootstrap: the user who accepted the contact request (contact direction `incoming`) is the sole group initiator; the original requester (`outgoing`) publishes their device KeyPackage and waits for Welcome. Invite/list controls are hidden for the non-initiating side. Unknown role fails closed and does not expose either setup action.
- While a direct conversation is open, the client syncs MLS deliveries every 5 seconds; ordinary server message rendering/sending remains separate and sending stays disabled until actual MLS message round-trip is wired and verified. This is connection/bootstrap UI only, not a claim of production-ready E2EE.
- Added safe cleanup of active conversation/role/timer references on logout and pagehide. No Worker handler, route, D1 migration, secrets, bindings, or Cloudflare deployment changed.
- UI code commits: `be4627eae9319e279954e1cb6c888fffb83b3da6` (conversation panel markup), `2743665458435a986573bac7ffcd4e8124f599a2` (styles), `3dd4c64ec27ec30262c0b7032d6df67fe84c763c` (KeyPackage publish/list/invite + Welcome sync), `2a88a90d2649b772b5c45039215c345027c21cf6` (logout/pagehide cleanup), `9c3c8b8228e002e0353ad0ee7b6b55e2e692af89` (restore prepare service import + contact direction map), `441ff0a8d686e6bc665d1af8fedc4998d2b3b307` (role guards), `28f14de15db87f647e93c23043509988b0a15e30` (deterministic initiator role in direct conversation UI).
- Initial run #283 exposed a missing import of `prepareMlsConversationInvitation`; fixed in `9c3c8b8`. Final GitHub Actions run #286 (`47694835552`) for code HEAD `28f14de15db87f647e93c23043509988b0a15e30` completed **SUCCESS**: TypeScript, **128/128 Node tests**, migration check, Vite build and Wrangler Worker dry-run. Total dry-run upload 515.76 KiB / gzip 172.14 KiB. No deploy.
- Current code HEAD before this documentation commit: `28f14de15db87f647e93c23043509988b0a15e30`. PR #1 remains Draft against `main`; no merge. `main`, production Worker, D1, Secrets/bindings and paid resources remain untouched.
- Remaining before a real MVP claim: run the inviter/recipient flow across two actual browser sessions through a real test Worker+D1; verify KeyPackage publication, claim, exact Commit/Welcome delivery, receiver join/restart/retry; then wire MLS application send/receive to UI and run a two-device ciphertext round-trip. Platform testing on Android/iOS and security review remain separate release gates.

 
### Multi-device Welcome routing and plaintext lifetime — 7 декабря 2026 г.

- Confirmed Worker poll receipts are account-scoped, while each targeted Welcome is bound to a single claimed KeyPackage. Therefore another device on the same account can see the same pending Welcome but cannot join with its own local state.
- Added `MlsWelcomeKeyPackageNotFoundError` for the precise case where both local halves of the targeted private/public KeyPackage pair are absent. An incomplete one-sided pair remains a hard storage error; it is not treated as "belongs to another device".
- `acceptPendingMlsWelcomes()` now records accepted and skipped Welcome metadata separately. A device without the matching one-time KeyPackage skips the delivery without ACK; only the selected device can join and ACK it. The original owner can still retry after a lost ACK because `acceptWelcomeDelivery()` checks its durable processed marker before requiring the deleted one-time pair.
- PWA status reports Welcome accepted on this device vs left unacknowledged for another account device. Existing account-level Worker routes and D1 schema remain unchanged.
- `syncActiveMlsConversation()` explicitly zeroes caller-owned plaintext message and authenticated-data buffers returned by `syncMlsConversation()` even though the current setup panel does not render them yet.
- Tests added: service-level skip/continue behavior for a non-target device, plus a group-manager integration check proving a same-account device with no matching KeyPackage throws the dedicated condition and sends no ACK.
- GitHub Actions run #293 (`47695476523`) for code HEAD `ae3923807bec179d351eae345c340405e82a52ac` completed **SUCCESS**: TypeScript, **130/130 Node tests**, migration checks, Vite build and Wrangler Worker dry-run. No Worker deployment.
- Commits for this security hardening: `3f6cf607e7f594b2d3cc0fda3ab367c37f3d0641` (typed not-target-device condition), `8136617832aab1704b0363b7a3a2e2fb69f16fa9` (service skip + surfaced metadata), `cabb9d9164ef73636f223fb7da5a3a9e9cb4f269` (service regression test), `cd76c144cc27931c0ba6d3b4e80c297112770d10` (UI status), `ae3923807bec179d351eae345c340405e82a52ac` (manager-level non-target device test), and `d9d4d159b82395b45e75f13158237cc9ff678984` (plaintext buffer zeroing).
- Current code HEAD before this documentation commit: `ae3923807bec179d351eae345c340405e82a52ac`. PR #1 remains Draft against `main`; no merge. `main`, production Worker, D1, Secrets/bindings and paid resources remain untouched.
- Multi-device Welcome isolation is still client-side on an account-scoped receipt API. The full real two-browser / multi-device HTTP test remains a release gate; this does not establish production-ready E2EE.

 
### Multi-device Welcome isolation CI checkpoint — 7 декабря 2026 г.

- Added an explicit manager error for a Welcome whose target KeyPackage has no local pair on the current device. A partial private/public pair still fails as corrupted storage and is not silently skipped.
- Conversation orchestration now keeps such Welcome deliveries unacknowledged and continues processing other pending Welcome items. The intended device can later poll, join and ACK; another device cannot consume or accidentally ACK its package. The PWA reports accepted vs skipped Welcome counts.
- Added regression coverage at both service and manager levels: service continues after the non-target-device result; a same-account device with no matching pair proves no server ACK is sent.
- Added explicit wiping of plaintext and authenticated-data buffers returned by MLS sync after the UI consumes status metadata; the text composer remains disabled until message UI work is completed.
- GitHub Actions run #293 (`47695476523`) for code HEAD `ae3923807bec179d351eae345c340405e82a52ac` completed **SUCCESS**: TypeScript, **130/130 Node tests**, migration checks, Vite build and Wrangler Worker dry-run. No deployment.
- Latest focused commits: `3f6cf607e7f594b2d3cc0fda3ab367c37f3d0641`, `8136617832aab1704b0363b7a3a2e2fb69f16fa9`, `cabb9d9164ef73636f223fb7da5a3a9e9cb4f269`, `cd76c144cc27931c0ba6d3b4e80c297112770d10`, `ae3923807bec179d351eae345c340405e82a52ac`, `d9d4d159b82395b45e75f13158237cc9ff678984`.
- Current branch HEAD before this document commit: `16d988d550713fe725a494c749895e1dc582dc1c`. PR #1 remains Draft against `main`; no merge. `main`, production Worker, D1, Secrets/bindings, DNS and paid resources remain untouched.
- Still not a production-ready E2EE claim: actual two-browser exchanges over the real Worker+D1 transport, MLS application message UI, and testing on real Android/iOS clients remain release gates. Welcome routing remains account-scoped at the server; the client skips non-target device Welcomes without ACK.


### MLS message composer and durable send preparation — 7 декабря 2026 г.

- Started the next milestone: user-facing MLS application messages. The UI now has a dedicated composer shell, textarea, send/retry controls and message status region in the conversation view; the CSS for the composer and message bubbles is committed. The UI controls are intentionally not yet wired to send plaintext until the safe queue/flush split is completed.
- Split application message service into `queueMlsConversationMessage()` and `flushMlsConversationOutbox()`. Queue step opens the joined local MLS group, calls conversation-bound `group.send()` (which atomically persists the advanced MLS state, exact immutable ciphertext outbox bytes and encrypted local history), then closes the group without attempting network delivery. Network retries can therefore call flush separately and cannot regenerate an MLS message from the advanced ratchet.
- Kept the convenience `sendMlsConversationMessage()` API, now implemented as queue followed by flush. `syncMlsConversation()` explicitly returns `joined: boolean` so UI can tell a device that has not joined the MLS group from an empty but valid history.
- Added service regression tests proving queue-only does not invoke `flushOutbox`, send convenience performs separate queue/flush sessions, and a device without a local joined group receives `joined: false`.
- Commits for this checkpoint: `2fdbfc04910e94a499f3c03069dd728599741ad0` (queue/flush service separation), `cea589a2a9401fc78f667aea9b3e6ed0b8e82ce0` (service tests), `98f16930681d27584e0b7e5f8753320dd566addb` (composer markup), `3721f492632c7e3ab4d49b910bd9c1bf8c4333f3` (composer styles).
- The latest push run for HEAD `3721f492632c7e3ab4d49b910bd9c1bf8c4333f3` is GitHub Actions #299 (`47695979212`), still in progress at checkpoint time. Earlier push runs for this increment were cancelled by newer pushes; only the full result for #299 should be used to decide whether these changes are green.
- Current UI status: the composer markup exists but `main.ts` does **not yet** import/call `queueMlsConversationMessage()`; plaintext MLS history is also not yet rendered in the PWA. No claim of message UI completion is made here.
- Next: wire submit to queue locally first, wipe the caller plaintext buffer, then attempt flush; when flush fails expose a retry button that calls only `flushMlsConversationOutbox()`. Render `syncMlsConversation().messages` into the history with text decoding and always wipe returned message/authenticated-data buffers in `finally`. Never use the legacy account-level plaintext message API for message body content.
- Only `feature/account-registration` is modified. PR #1 remains Draft against `main`; no merge, no Worker deployment, no D1/secrets/binding changes, no paid resources. Real two-browser Worker+D1 exchange, Android/iOS device validation and security review remain release gates.


### User-facing MLS message send and paginated inbox sync — 7 декабря 2026 г.

- PWA conversation UI now renders decrypted MLS history from `syncMlsConversation().messages`, distinguishing local outbound vs inbound messages and displaying message timestamps. Rendered text uses textContent, not HTML injection. Caller-owned plaintext and authenticated-data arrays are zeroed in `finally` after rendering.
- Added a protected message composer. It remains hidden until `syncMlsConversation()` confirms this device has joined the deterministic conversation group. The UI never posts message plaintext/envelope to the legacy account-level messaging endpoint.
- Send flow: encode textbox content to a temporary UTF-8 byte array; call `queueMlsConversationMessage()` to advance MLS state and atomically persist exact ciphertext outbox bytes plus encrypted local plaintext history; clear the temporary byte array; then call `flushMlsConversationOutbox()`. If the transport fails, the composer reports that local encrypted queueing succeeded and exposes a retry button that calls only `flushMlsConversationOutbox()`, never `group.send()` again. The retry path reuses exact bytes and stable idempotency IDs.
- The queue-only service and retry/flush sequence are separately tested. Added `joined: boolean` to sync result so UI fails closed for a device that has not joined. The old account-level message history fetch is no longer used for message body rendering.
- Additional reliability fix: account-scoped Worker receipts may expose Welcome targeted at a different device. `listPendingWelcomes()` now uses the same opaque pagination cursor as normal sync; `syncInbox()` skips non-target Welcome without ACK rather than throwing and blocking later application deliveries. UI maintains an in-memory cursor per open conversation and advances it across pages. Targeted Welcome is still only accepted by the device holding the matching local private/public KeyPackage pair.
- CI results: run #301 (`47696183214`) succeeded for initial composer/outbox wiring with **132/132 tests**; run #302 (`47696309412`) succeeded after the immediate-history refresh/transport receipt wording fix; run #307 (`47696597550`) succeeded for cursor propagation and Welcome pagination, also **132/132 tests**, migration checks, Vite build and Worker dry-run. No production Worker deployment.
- Main implementation commits: `e0951626713dd5b1b4127d749cd7874ac9851da8` (composer + history rendering + durable queue send/flush), `04b95b81270f8acd9e5dd7f6747a0a67e584a2e4` (post-send refresh and accurate transport acceptance status), `a7cae454888781c3e0b19f541ad82202e9e0d75a` (skip non-target Welcome + cursor in manager), `c4b759569be696f1db7dbfb854484c60f23099ac` (service cursor propagation), `58d2bd19b523d54f577405046348265a44c807e9` (PWA cursor lifecycle), `cd7e8960b4b439c55a2ac227fafcba0812400446` (service cursor test), `8cf974b8eefd8f89cbeb6270dc9b21116c724e25` (manager non-target pagination test).
- UI foundation from previous commit series remains: `be4627eae9319e279954e1cb6c888fffb83b3da6` (panel markup), `2743665458435a986573bac7ffcd4e8124f599a2` (styles), `3dd4c64ec27ec30262c0b7032d6df67fe84c763c` (KeyPackage publish/list/invite + Welcome sync), `28f14de15db87f647e93c23043509988b0a15e30` (deterministic initiator role). Code before the previous docs checkpoint also includes local invite recovery and multi-device isolation.
- Current code HEAD before this documentation commit: `8cf974b8eefd8f89cbeb6270dc9b21116c724e25`. PR #1 remains Draft against `main`; no merge. `main`, production Worker, D1, Secrets/bindings, DNS and paid resources remain untouched.
- Remaining release gates: run inviter + recipient on two independent browsers through the real Worker+D1 HTTP transport; verify KeyPackage publication, claim, exact Commit/Welcome delivery, receiver join, text send/receive, restart and retry; test real Android APK / iOS PWA; complete independent security review. Until then this is an integration-ready development path, not a production-ready E2EE release.


### MLS Commit delivery exclusions and migration fixture correction — 7 декабря 2026 г.

- Добавлена миграция `0005_mls_commit_delivery_exclusions.sql`: отдельная долговременная запись сохраняет получателя-исключение и UUID использованного KeyPackage для предыдущего MLS Commit. Запись остаётся после удаления одноразового KeyPackage и не создаёт FK на уже удаляемую строку пакета.
- Worker transport принимает исключение только для Commit, проверяет SKY ID получателя и UUID KeyPackage, а затем проверяет принадлежность пакета исключаемому участнику, факт claim отправителем и срок действия. Существующие участники продолжают получать Commit; новый участник присоединяется через Welcome.
- Клиентский transport API ограничивает маршрутизацию Welcome и Commit, проверяет UUID и запрещает некорректные сочетания параметров. Добавлены проверки срока действия KeyPackage и Commit exclusion в transport/client tests.
- На HEAD `1af4d20d49fac1a0e7ed6c59f0c299b954ae0948` CI #321 выявил ошибку фикстур в `scripts/check_migration.py`: значение `package-welcome-test` не удовлетворяло CHECK `length(key_package_uuid) = 36`. Негативная фикстура `package-claim-test` также имела неправильный формат и могла проходить проверку по неверной причине.
- Исправлен только `scripts/check_migration.py`: все ссылки на фикстуру Welcome заменены согласованным UUID `00000000-0000-4000-8000-000000000001`, а фикстура для негативной проверки — `00000000-0000-4000-8000-000000000002`. Логика приложения и миграции не менялись.
- Исправление сохранено коммитом `acb0897c9f57a1ecd55d0aa814222fb2aa3886c9` (`test: use valid UUIDs for MLS package fixtures`), изменён ровно один файл.
- GitHub Actions run #322 (`47698721571`) для этого HEAD завершился **SUCCESS**: TypeScript, **134/134 Node tests**, migration checks и Wrangler Worker dry-run. Bundle: 518.96 KiB / gzip 172.52 KiB. Dry-run не является production deployment; Worker не публиковался.
- Текущий кодовый HEAD перед этим документационным коммитом: `acb0897c9f57a1ecd55d0aa814222fb2aa3886c9`. PR #1 остаётся Draft в `main`; merge не выполнялся. `main`, production Worker, D1, Secrets/bindings, DNS и платные ресурсы не изменялись.
- Следующие release gates без изменений: реальный обмен между двумя независимыми браузерами через Worker+D1 (KeyPackage claim, Commit/Welcome, join, отправка/получение сообщения, restart/retry), проверка Android/iOS и независимый security review. До этого проект не заявляется как production-ready E2EE.


### Client-to-Worker MLS KeyPackage HTTP integration test — 7 декабря 2026 г.

- Added an integration test in `test/mls-transport.test.mjs` that uses the production `createMlsTransportApi()` client and `handleMlsTransportRequest()` Worker handler through an HTTP-style fetch adapter, backed only by an isolated in-memory D1 test double.
- Two separately registered test account/device sessions are used. The receiving device creates a real MLS KeyPackage with its registered Ed25519 credential, publishes it with the signed attestation, and the sender discovers it through the real list endpoint.
- The sender claims the package through the real claim endpoint. The test verifies owner SKY ID, device ID, digest, and exact decoded KeyPackage; repeats the claim to verify idempotent recovery; and checks that an account outside the conversation receives `conversation_not_found`.
- Extended the in-memory D1 test double to model the real package-list/claim metadata and multiple account/device identities. No production Worker, production D1, secrets, bindings, DNS or paid resources were used.
- Test code commits: `27bd63361718f334d844040ed98e045594dc5e91` (D1 test-double metadata/list support) and `370613e33aaa37f44cc6e12c259f5583971a35aa` (client + Worker HTTP integration test).
- GitHub Actions run #325 (`47699090716`) for code HEAD `370613e33aaa37f44cc6e12c259f5583971a35aa` completed **SUCCESS**: TypeScript, **135/135 Node tests**, auth/messaging/device/MLS migration checks and Wrangler Worker dry-run. Bundle: 518.96 KiB / gzip 172.52 KiB. No deployment.
- Current code HEAD before this documentation commit: `370613e33aaa37f44cc6e12c259f5583971a35aa`. PR #1 remains Draft against `main`; no merge. `main`, production Worker, D1, Secrets/bindings, DNS and paid resources remain untouched.
- This is still a test-double HTTP integration, not a live Cloudflare Worker + D1 or two-browser test. Next: connect two real `MlsGroupManager` instances to this HTTP handler and exercise publish → claim → Commit exclusion → targeted Welcome → join → encrypted application send/receive → restart/retry. Real Worker+D1 and Android/iOS device checks remain release gates.


### Постоянный локальный контур Worker + D1 — 7 декабря 2026 г.

- Начата настройка постоянного локального окружения, а не временного стенда: конфигурация `local/wrangler.jsonc` использует тот же Worker entrypoint, тот же binding `DB` и полный каталог `migrations/`. D1 namespace: `sky-auth-local`; назначение — локальный persistent state. Все миграционные команды для этой конфигурации должны использовать `--local`; удалённая D1 и production не являются целями этого контура.
- Конфигурация добавлена коммитом `8abd2bbb9a2c9b1b454ad94e97a6d604c9e6cf22` (`build: add isolated local Worker and D1 environment`). CI run #328 был отменён следующим push до получения полного результата; локальная конфигурация ещё нуждается в проверке Wrangler CLI/schema и реальным стартом локального Worker.
- Добавлен `scripts/generate-local-secrets.mjs`: одноразово создаёт локальные OPAQUE server setup, dummy record, HMAC secret и owner bootstrap token в игнорируемом Git файле `local/.dev.vars`; независимо закрепляет публичный OPAQUE key в `.env.local`. Повторный запуск не ротирует существующую identity; при наличии локальных D1 данных и отсутствии секрета генерация отказывается создавать новую identity. Секреты не выводятся в терминал.
- Генератор сохранён коммитом `652b1c6e0eca624424c60f4a3dc48ceb36a7fb92` (`build: add one-time local OPAQUE secret provisioning`). Сам генератор ещё не запускался: локальные секреты и D1 не создавались этой операцией. CI run #330 завершился FAILURE не из-за генератора, а потому что в новом `test/mls-transport.test.mjs` оказался TypeScript non-null assertion `capturedBytes!`, синтаксически недопустимый в JavaScript-файле.
- Ошибка теста исправлена только в `test/mls-transport.test.mjs`: явная runtime-проверка `capturedBytes` заменяет TypeScript assertion. Коммит: `de1f7d143523990651d38378f99a966a057d9185` (`test: remove TypeScript assertion from JavaScript fixture`). Новый CI для этого коммита ещё не подтверждён.
- Параллельно расширен двухклиентский MLS сценарий в `test/mls-transport.test.mjs`: два независимых GroupManager публикуют/claim KeyPackage, обмениваются Commit/Welcome и зашифрованными приложениями через реальный Worker transport handler, проверяют повтор после потери HTTP-ответа с теми же ciphertext bytes/idempotency key и продолжают работу после восстановления manager из того же test vault. Это всё ещё тестовый D1 double, не live Cloudflare Worker/D1 и не браузерный тест.
- До того как считать локальный контур готовым, проверить Wrangler config на фактической установленной версии, выполнить local D1 migrations, запустить Worker с локальными secrets, пройти OPAQUE owner registration + login через HTTP и выполнить двухпользовательский flow через HTTP к Worker с реальной локальной D1. Не использовать `wrangler deploy`, `--remote` или production secrets для этих проверок.
- Текущий кодовый HEAD перед этим документационным коммитом: `de1f7d143523990651d38378f99a966a057d9185`. PR #1 остаётся Draft против `main`; merge и production deploy не выполнялись. Следующий шаг — дождаться CI на исправленном HEAD и продолжить только после его результата.


### Двухклиентский MLS обмен через Worker HTTP handler — 7 декабря 2026 г.

- В `test/mls-transport.test.mjs` добавлен end-to-end сценарий двух независимых `MlsGroupManager` с настоящими `createMlsTransportApi()` клиентами и настоящим `handleMlsTransportRequest()` Worker handler. D1 пока изолирован и эмулируется в памяти; это не live Cloudflare Worker/D1.
- Поток проходит полностью: публикация KeyPackage получателем с Ed25519 attestation → обнаружение и claim отправителем → Commit с durable exclusion для нового аккаунта → адресный Welcome → join группы получателем → отправка и расшифровка MLS application сообщений в обоих направлениях.
- Проверяется, что присоединяемый аккаунт не получает предыдущий Commit, но получает Welcome; старое и новое состояние группы остаются совместимыми.
- Проверяется неоднозначный HTTP исход: Worker успевает принять application ciphertext, но тестовый fetch adapter выбрасывает ответ. Повтор outbox отправляет те же точные байты и тот же idempotency ID; Worker отвечает duplicate, а в D1 остаётся ровно одна доставка.
- Проверяется восстановление обоих менеджеров из прежнего зашифрованного vault, чтение локальной истории и продолжение обмена после рестарта.
- JavaScript fixture syntax error исправлен в коммите `de1f7d143523990651d38378f99a966a057d9185`; дублирующий patch не создавался.
- GitHub Actions run #332 (`47699687545`) для HEAD `51c94ac3af3024f37fb4c4b67a8b535ea453e613` completed **SUCCESS**: TypeScript, **136/136 Node tests**, auth/messaging/device/MLS migration checks and Wrangler Worker dry-run. Bundle: 518.96 KiB / gzip 172.52 KiB. No deployment.
- Latest tested code HEAD перед этим документальным коммитом: `51c94ac3af3024f37fb4c4b67a8b535ea453e613`. PR #1 остаётся Draft против `main`; merge не выполнялся. `main`, production Worker, D1, Secrets/bindings, DNS и платные ресурсы не менялись.
- Следующий технический шаг: использовать подготовленный `local/wrangler.jsonc` для локального persistent D1 + Worker и повторить тот же two-client flow через реальный локальный HTTP процесс и SQLite/D1 runtime. Сначала проверить Wrangler CLI/config на установленной версии; миграции и запуск только с `--local`. Не использовать deploy, `--remote` или production secrets. Android/iOS device testing и независимый security review остаются release gates.


### Требования владельца к конечному релизу и дисциплине сохранения — 7 декабря 2026 г.

- Владелец подтвердил целевой результат: нужен конечный полноценный рабочий продукт, а не демо, макет, визуальная демонстрация или временный прототип. Нельзя планировать одноразовую архитектуру с обещанием переписать её позднее. Поэтапная реализация разрешена только как последовательное построение конечного продукта.
- Жёсткое правило: проверенный прогресс сохраняется в GitHub не реже одного раза в 60 секунд активной работы. Нельзя копить несохранённый diff и ждать просьбы о сохранении. После каждого коммита проверяются SHA, список изменённых файлов и актуальный HEAD. Если сохранение не подтверждено, нельзя продолжать накапливать изменения или сообщать, что они сохранены.
- Официальный стандарт добавлен в `docs/DELIVERY_STANDARD.md`, commit `a904a0cf3a7e4ec7fe7b16949f6f859c5c3c35d2`. Он определяет конечные критерии: полные пользовательские пути, проверенное E2EE, живые межустройственные сценарии, production инфраструктура, резервное копирование/восстановление, monitoring/abuse controls, Android/iPhone validation и независимый security review.
- README обновлён фактическим статусом и release gates: commit `47b99622f313f64c84eb23eccaba3cae296060f8`. Продуктовая спецификация синхронизирована со статусом реализации: `0072d277378700798e01757541811507e8bc00f0`. Заголовок технической архитектуры обновлён: `d0bf04ccd4125ad1942bb58f263fb1697ce7506d`.
- Последняя подтверждённая полная проверка кода — GitHub Actions #332 (`47699687545`), HEAD `51c94ac3af3024f37fb4c4b67a8b535ea453e613`: **136/136 Node tests**, TypeScript, миграции и Wrangler Worker dry-run — SUCCESS. Этот результат включает двухклиентский MLS HTTP-handler test, но его D1 является in-memory test double; live локальный/Cloudflare D1 ещё не был подключён.
- Production `main`, production Worker, D1, Secrets/bindings и DNS остаются нетронутыми. PR #1 остаётся Draft.
- Текущий кодовый HEAD перед этим журналированием: `d0bf04ccd4125ad1942bb58f263fb1697ce7506d`. Следующая работа должна продолжить подготовку постоянной конфигурации local Worker+D1 в рамках той же целевой архитектуры, проверить её фактическим Wrangler CLI, а затем провести OPAQUE registration/login и межпользовательский MLS flow через реальную локальную D1. До проверки нельзя называть этот контур готовым.


### Исправление совместимости MLS transport с реальным Cloudflare D1 BLOB — 7 декабря 2026 г.

- Live локальный Worker + настоящий локальный D1 test runner добавлен отдельным коммитом `9bc15e75ee0ceb193437920affacb211f98a9766` (`test: add isolated local Worker and D1 MLS end-to-end runner`). Сценарий запускает Wrangler Worker на loopback, применяет миграции к изолированному локальному D1, подготавливает две учётные записи/устройства, выполняет MLS KeyPackage publish/claim, Commit/Welcome, двусторонний обмен, восстановление истории и обмен после restart. Временная база runner удаляется в finally; production не используется.
- CI #347 (`47700331637`) подтвердил, что local Worker+D1 setup/migrations проходят успешно, затем выявил настоящий runtime-дефект: при чтении D1 BLOB Worker binding возвращает `number[]`, а `src/mls/transport.ts` принимал только TypedArray/ArrayBuffer. Ошибка проявилась на KeyPackage claim как `key_package_storage_invalid`. Общий запуск завершился FAILURE: 137/138 тестов прошли; ошибка была в новом local Worker+D1 E2E.
- Исправлен production Worker transport: `asBytes()` теперь принимает массивы только при проверке, что каждый элемент — целый байт 0..255 и размер не превышает лимит payload. Исправление сохранено коммитом `82a147a54476ede8a2bb997ed88bc530e73315f1` (`fix: decode D1 BLOB byte arrays in MLS transport`), изменён только `src/mls/transport.ts`.
- Регрессионный in-memory D1 test double приведён к фактическому формату Cloudflare D1 BLOB и теперь возвращает `number[]` для двух payload paths. Коммит `194c27ddaea0ded235ef27d32ba4a580fe289dd0` (`test: model Cloudflare D1 BLOB reads as byte arrays`), изменён только `test/mls-transport.test.mjs`.
- Для исправленного HEAD запущен CI #351 (`47700525537`). На момент сохранения: workflow in progress; установка зависимостей ещё выполнялась. Успех пока не заявляется.
- Постоянный локальный контур уже проверен предыдущим CI #347: отдельный шаг `Verify permanent local Worker and D1 environment` завершился SUCCESS — локальные OPAQUE secrets создан/повторно считан без ротации, migrations применены/список проверен. Общий job позже упал только в двухпользовательском E2E на D1 BLOB decoding.
- Текущий кодовый HEAD перед этим документационным коммитом: `194c27ddaea0ded235ef27d32ba4a580fe289dd0`. PR #1 остаётся Draft против `main`; merge и production deploy не выполнялись. Следующий шаг — дождаться CI #351; при новой ошибке чинить конкретный runtime-дефект и сохранять отдельным коммитом. Production Worker/D1/Secrets/DNS не трогать.


### Реальный local Worker + D1 MLS E2E — 7 декабря 2026 г.

- Добавлен scripts/test-local-worker-mls-e2e.mjs: создаёт временный Wrangler config, временный .dev.vars, временную D1 SQLite persistence-папку и seed SQL под .wrangler/sky-local-e2e-*. Весь временный каталог удаляется в finally; постоянные local/.dev.vars и local/.wrangler не читаются и не меняются.
- Runner использует установленный Wrangler CLI, применяет все миграции через wrangler d1 migrations apply с --local и --persist-to, загружает тестовые аккаунты/сессии/устройства через wrangler d1 execute с --local и --persist-to, запускает Worker на loopback без --remote и без deploy.
- Через HTTP к реальному локальному Worker и D1 проверены два независимых аккаунта и реальные подписанные MLS устройства: публикация KeyPackage, list/claim, Commit и адресный Welcome, вступление получателя в группу, двусторонние зашифрованные application-сообщения, восстановление истории после пересоздания GroupManager и продолжение отправки после рестарта.
- Первый local E2E прогон CI #347 выявил runtime-несовпадение: D1 BLOB пришёл из Worker binding как number[], а asBytes() не принимал этот формат. Исправление ограничено валидированным преобразованием байтового массива с проверкой каждого значения 0..255 и максимального размера в src/mls/transport.ts (коммит 82a147a54476ede8a2bb997ed88bc530e73315f1). Регрессионный test double теперь повторяет формат D1 (коммит 194c27ddaea0ded235ef27d32ba4a580fe289dd0).
- Временный E2E config задаёт AUTH_ENABLED=true и случайные локальные placeholders только внутри удаляемой тестовой папки; тест сидит две тестовые сессии напрямую в локальную D1. Это не проверка OPAQUE registration/login HTTP handshake; отдельный end-to-end OPAQUE сценарий остаётся следующим этапом.
- npm run check включает новый check:local-e2e. Workflow сначала проверяет постоянную local конфигурацию/миграции в изолированном GitHub runner, затем запускает полный набор.
- GitHub Actions run #352 (47700572697) для HEAD 4f0e8b6c0917101c9a7699a47399a2304e63e601 завершился SUCCESS: 138/138 Node tests, TypeScript, миграционные проверки, Wrangler Worker dry-run; внутри test script явно напечатано Local Worker + persistent D1 MLS E2E passed. Dry-run bundle 519.26 KiB / gzip 172.62 KiB. Никакого deployment не было.
- Текущий кодовый HEAD перед этим документным коммитом: 4f0e8b6c0917101c9a7699a47399a2304e63e601. PR #1 остаётся Draft против main; merge не выполнялся. main, production Worker/D1, production Secrets/bindings, DNS и платные ресурсы не тронуты.
- Следующий незакрытый блок: полноценный OPAQUE registration start/finish + login start/finish через локальный Worker и ту же реальную локальную D1, с проверкой одноразового bootstrap владельца, login pin, восстановления master key и сессионных cookie. Затем — реальный браузерный PWA тест и платформенные Android/iOS сценарии. Нельзя объявлять мессенджер готовым продуктом только по этому CI.

### Локальная OPAQUE-регистрация и вход через Worker + D1 — 7 декабря 2026 г.

- Серверный gate `AUTH_ENABLED` теперь проверяется непосредственно всеми auth endpoints, а не только API status. Исправление: `b1f38195ff0b1e3526917b4d2f8513003378db98`; тест закрытого режима: `f731032be81af2f6dc35bc430f5e2f4cf4a6a5d9`; fixture для проверки отсутствующей D1 синхронизирован с gate: `94efa7ffd158262a66e5cab533c7ebb15d5f60b7`.
- Добавлен `scripts/test-local-worker-auth-e2e.mjs`: настоящие OPAQUE client/server функции, HTTP к реальному локальному Wrangler Worker, изолированная локальная D1 и временные случайные secrets. Никаких SQL-seed аккаунтов для этого auth flow не используется.
- Сценарий проверяет одноразовый bootstrap владельца, регистрацию первого аккаунта с ID 1 и ролью owner, password/recovery/private-profile envelopes, создание второго обычного аккаунта с девятизначным ID, session cookie, /auth/me, отказ неверного пароля и последующий успешный password login. Проверяется, что пароль, номер телефона и recovery phrase не попадают в HTTP request bodies.
- Первый реальный D1 прогон подтвердил, что запись аккаунта, сессии и удаление registration challenge происходили успешно, но API возвращал ложный 409 из-за зависимости от `meta.changes` внутри `D1.batch`. Исправление: сессия вставляется только при ещё действующем одноразовом challenge; после batch код читает точную пару account + session token. Таким образом повторное использование challenge не может создать вторую сессию. Commit: `e64898cb3b278e8f041ec4adad835c2cd72547ca`.
- Исправлен CI test discovery: `node --test "test/**/*.test.mjs"` ограничивает общий тестовый набор каталогом `test/`, а отдельные локальные Worker+D1 E2E runner вызываются по одному явными обязательными командами. Коммит: `9b927652bd8d7412bef2faa9c20c91b0ba038000`.
- GitHub Actions run #371 (`47702335238`) на кодовом HEAD `e64898cb3b278e8f041ec4adad835c2cd72547ca` завершился **SUCCESS**: OPAQUE owner/user registration + login E2E и MLS Worker+D1 E2E прошли. В логе явно выведены строки `Local Worker + D1 OPAQUE E2E passed` и `Local Worker + persistent D1 MLS E2E passed`.
- GitHub Actions run #373 (`47702668550`) на HEAD `9b927652bd8d7412bef2faa9c20c91b0ba038000` завершился **SUCCESS**: постоянная конфигурация local Worker/D1 и миграции, typecheck, unit/regression tests, migration checks, Vite build, Wrangler dry-run и оба обязательных локальных E2E завершились успешно. Worker bundle: 520.08 KiB / gzip 172.76 KiB. Deployment не выполнялся.
- Текущий кодовый HEAD перед этой записью: `9b927652bd8d7412bef2faa9c20c91b0ba038000`. PR #1 остаётся открытым Draft против `main`; merge не выполнялся. `main`, production Worker/D1, production Secrets/bindings и DNS не изменялись.
- Этот milestone доказывает OPAQUE authentication и MLS transport между тестовыми client/device flows через локальный Worker+D1. Он **не** доказывает production readiness, browser-level PWA user journey на реальных браузерах, Android/iPhone device validation, полноценное восстановление аккаунта/истории, звонки, истории, ботов или admin panel.

### Следующий незакрытый этап

1. Добавить browser-level end-to-end проверку собранного PWA: загрузка реального `dist`, доступность функций по pinned OPAQUE key/status, регистрация через формы, показ и подтверждение 12 recovery words, вход, выход и отказ неверного пароля. Использовать только локальный Worker + временную D1; production не подключать.
2. Проверить поведение после обновления/перезагрузки PWA и явно реализовать безопасное продолжение/разблокировку сессии, не сохраняя пароль, recovery phrase или extractable key material.
3. Реализовать спроектированный сценарий восстановления на новом устройстве: получение нужного зашифрованного backup envelope после аутентификации, локальная проверка полной BIP-39 фразы и восстановление ключей; recovery phrase не передавать серверу.
4. После этого продолжить управление устройствами и синхронизацию истории. Отдельно остаются Android/iPhone target testing, threat-model review и независимый security review.

### Chromium PWA authentication E2E и исправление CSP для OPAQUE WebAssembly — 7 декабря 2026 г.

- В CI добавлен pinned Playwright `1.65.2` и установка Chromium через `npx playwright install --with-deps chromium`. Коммиты: `e52f35b3d2cbf7c4e5a1d9affdb46af23a18988d` (package.json) и `7c9bd8b10dde53349b52e11eb307458ee4fbba1a` (CI workflow).
- `scripts/test-local-worker-auth-e2e.mjs` теперь собирает реальный Vite PWA с тем же временным `VITE_OPAQUE_SERVER_PUBLIC_KEY`, который использует одноразовый локальный OPAQUE Worker. Browser E2E исполняется на настоящем Chromium и временной локальной D1; production не используется.
- В браузере проверены реальные пользовательские действия: открыть форму регистрации, создать обычный аккаунт без owner token, показать ровно 12 recovery words, запросить три контрольных слова, завершить регистрацию, создать криптографическое устройство и получить защищённую session cookie.
- Проверен locked reload: после обновления страницы account UI не восстанавливает master key автоматически из cookie. Пользователь должен повторно войти паролем; это сохраняет master key в памяти только после успешной локальной расшифровки.
- Проверены отказ неверного пароля, повторный вход верным паролем, восстановление той же локальной зашифрованной device signing identity из IndexedDB, повторное подтверждение устройства и logout с удалением session cookie.
- Browser runner проверяет, что пароль, номер телефона и полная recovery phrase не встречаются в POST body к API, а также что в браузере не произошло необработанных page errors.
- Первый Chromium прогон обнаружил отдельный CSP runtime blocker: текущая строгая `script-src 'self'` блокировала `WebAssembly.compile()`, необходимый OPAQUE browser runtime. Исправление ограничено добавлением `'wasm-unsafe-eval'` к `script-src`; общий `'unsafe-eval'` не добавлялся. Commit: `4916f4baf6aeeba75d2ff54fe6f204340c7be2cd`.
- Добавлен регрессионный тест `test/pwa-csp.test.mjs`, который требует разрешение WebAssembly и явно запрещает общий `unsafe-eval`. Коммиты теста: `6723f2b516d28f43b0deadfe252951d6379a8390` и исправление regex escaping `f492a81a4b9fbac32152cdbe7b065b45da4b9070`.
- GitHub Actions run #383 (`47703990355`) на HEAD `f492a81a4b9fbac32152cdbe7b065b45da4b9070` завершился **SUCCESS**. Лог явно содержит:
  - `PWA CSP permits WebAssembly without enabling general JavaScript eval` — unit/regression test passed;
  - `Local Worker + persistent D1 MLS E2E passed`;
  - `Local Chromium PWA E2E passed: registration form, twelve-word recovery confirmation, device registration, locked reload, wrong-password rejection, password login, device-key restore and logout.`;
  - `Local Worker + D1 OPAQUE E2E passed`.
- Bundle Worker dry-run: 520.08 KiB / gzip 172.76 KiB. Никакого deployment не было.
- Текущий кодовый HEAD перед этой записью: `f492a81a4b9fbac32152cdbe7b065b45da4b9070`. PR #1 остаётся открытым Draft против `main`; merge не выполнялся. `main`, production Worker/D1, production Secrets/bindings и DNS не изменялись.
- Это подтверждает браузерный PWA authentication journey, но не закрывает полный account/device recovery after total device loss, transfer from a trusted device, complete history backup/restore, Android/iPhone native testing, calls, stories, bots, admin panel или независимый security review. Продукт не объявляется готовым.

### Следующий незакрытый этап

1. Реализовать полный recovery journey для нового/потерянного устройства: после обычной аутентификации скачать только зашифрованный recovery backup, локально проверить все 12 BIP-39 слов/checksum, восстановить account master key и device identity. Ни фраза, ни seed, ни plaintext ключи не должны отправляться серверу.
2. Отдельно пройти восстановление в Chromium на чистом профиле/новом browser context, чтобы доказать сценарий без прежнего IndexedDB.
3. После этого продолжить QR-подтверждение нового устройства доверенным старым устройством, отзыв устройств и безопасную синхронизацию истории. Target Android/iPhone tests и independent security review остаются release gates.

### Phrase-based account recovery на чистом Chromium — 7 декабря 2026 г.

- Добавлен отдельный Ed25519 recovery verifier, вычисляемый локально из BIP-39 seed через purpose-separated HKDF-SHA-256. Публичный ключ отправляется при регистрации; private seed, mnemonic и master key не отправляются. Используется pinned `@noble/ed25519@3.2.0`, для Worker verification установлен strict RFC 8032 mode `zip215: false`.
- D1 migration `0006_recovery_auth.sql` добавляет nullable unique `accounts.recovery_public_key` и одноразовые recovery challenges (hash ID, nonce, dummy flag, TTL и consumed marker). Legacy аккаунты остаются с NULL до безопасного enrollment; migration checker проверяет unique/length constraints, dummy path, replay, expiry и unenrolled legacy behavior.
- Добавлены server routes `POST /api/v1/auth/recovery/start` и `POST /api/v1/auth/recovery/finish`. Start возвращает одинаковую структуру для неизвестного логина и аккаунта без recovery key. Finish проверяет одноразовую подпись над canonical challenge + nonce, атомарно гасит challenge, создаёт Secure/HttpOnly/SameSite=Strict session и проверяет точный session row readback. Recovery response содержит только account metadata и encrypted recovery/private-profile envelopes.
- Клиентский `AuthFlow.recover()` валидирует все 12 слов и BIP-39 checksum локально до первого API-запроса, отправляет только login/challenge ID/signature, локально расшифровывает master key и приватный профиль. Форма PWA очищает 12 слов из textarea после завершения. При восстановлении создаётся новая device identity; старая identity не объявляется восстановленной.
- `scripts/test-local-worker-auth-e2e.mjs` расширен новым независимым Chromium BrowserContext без cookie и IndexedDB первого устройства. В чистом контексте восстановлен тот же SKY ID по логину + recovery phrase, выдана новая cookie, создана и подтверждена новая device identity, затем выполнен logout. Проверено, что фраза не попадает в API request bodies.
- GitHub Actions run #410 (`47706412057`) на code HEAD `9b88d2299ddfeb0ffe4909d36bebb41c6152df7b` завершился **SUCCESS**. Полный лог подтверждает: 146/146 unit/regression tests, recovery migration checks, Wrangler Worker dry-run, Local Worker+D1 MLS E2E, OPAQUE owner/user registration/login E2E и **Local Chromium PWA E2E с phrase-only recovery на чистом browser context**.
- В ходе #409 migration checker сначала выявил ошибку собственного fixture (проверка уникальности ссылалась на аккаунт, создаваемый позже); исправление теста сохранено в `9b88d2299ddfeb0ffe4909d36bebb41c6152df7b`. Production migration не менялась.
- Текущий кодовый HEAD перед этой записью: `9b88d2299ddfeb0ffe4909d36bebb41c6152df7b`. PR #1 остаётся открытым Draft против `main`; merge не выполнялся. Production Worker/D1/Secrets/bindings/DNS не менялись.
- Ограничения остаются: recovery пока не восстанавливает старую MLS историю и прежние device private keys — для этого требуется отдельный encrypted backup/transfer protocol. Legacy accounts с NULL recovery key пока требуют отдельного защищённого enrollment flow; текущий `recovery/enroll` ещё не должен считаться включённым для реального использования. Независимый cryptographic/security audit, Android/iPhone native tests и остальные функции продукта не закрыты. SKY не объявляется готовым продуктом.

### Следующий незакрытый этап

1. Укрепить legacy recovery enrollment: отдельный session-bound enrollment challenge, подпись публично заявленным recovery key, atomic consume и одноразовая установка только в NULL поле. Клиент должен сначала локально расшифровать существующий recovery envelope успешной 12-word phrase, затем подписать challenge; сервер получает только public key и signature.
2. Убрать или оставить закрытым текущий прямой `recovery/enroll` endpoint до перехода на challenge proof.
3. Добавить тесты: wrong enrollment key, wrong signature, stale session, replay, concurrent completion, legacy account without key, and no secret in request/log.
4. После legacy enrollment перейти к encrypted MLS-state/history backup с restore на чистом устройстве; до этого старые сообщения не обещать восстановленными.

### Контрольная точка после legacy recovery enrollment и чистого Chromium — 7 декабря 2026 г.

- Подтверждённый HEAD рабочей ветки `feature/account-registration`: `c257ddefd030be62d2fced3bccaddbc855cd922a`. Последний commit синхронизирует актуальные messaging changes из `main` в feature-ветку; compare показывает feature branch ahead на 464 commits и behind на 0. PR #1 остаётся Draft, открыт, не merged.
- GitHub Actions CI run #443 (`47752624242`) для этого HEAD завершился **SUCCESS**. Все шаги job завершены успешно, включая установку Chromium, постоянную local Worker/D1 environment verification, type/protocol/route/Worker checks, оба local Worker+D1 E2E и browser E2E.
- Полный лог #443 подтверждает: Local Worker + persistent D1 MLS E2E passed; Local Chromium PWA E2E passed; Local Worker + D1 OPAQUE E2E passed. Worker dry-run прочитал 20 assets, upload bundle 557.00 KiB / gzip 180.12 KiB. Наблюдается предупреждение Vite о JS chunk больше 500 KiB и предупреждение GitHub Actions о Node 20 в используемых actions; это не провал CI, но технический долг для оптимизации.
- Browser E2E теперь также проверяет старый аккаунт без recovery verifier: ввод корректной по BIP-39 checksum, но чужой 12-словной фразы должен быть отклонён локально до запроса `/api/v1/auth/recovery/enroll/start`; поле очищается, затем исходная фраза успешно проходит enrollment. После этого новый чистый BrowserContext без cookie и прежнего IndexedDB восстанавливает тот же SKY ID по исходной recovery phrase. Полная фраза не встречается в API request bodies.
- Ранее проверенная legacy enrollment логика требует, чтобы прежняя фраза локально открыла уже существующий recovery envelope и восстановила тот же master key, что и активная парольная сессия; только после этого клиент получает одноразовый session-bound challenge и подписывает его. Сервер получает public key и signature, но не phrase/seed/master key.
- Ветка содержит локальный Worker + настоящую локальную D1 проверку OPAQUE registration/login, а также отдельный двухпользовательский MLS flow через реальный локальный Worker/D1: KeyPackage publish/claim, Commit/Welcome, двусторонний ciphertext, восстановление истории в рамках сохранённого локального MLS vault и продолжение после restart. Эти тесты не означают, что история/MLS private state синхронизируется или восстанавливается на новом устройстве.
- `main`, production Worker/D1, production secrets/bindings, DNS и платные ресурсы не изменялись. Никакого deploy не выполнялось.
- Следующий незакрытый технический блок: безопасный перенос/восстановление зашифрованного MLS state и истории на новом устройстве после phrase-based account recovery. Перед реализацией нужно определить versioned opaque backup contract, привязку backup к account/device/group/epoch, anti-rollback и конкурентное обновление, лимиты размера/частей, atomic upload/download, а также поведение при отзыве устройства и потере/ротации ключей. Сервер не должен видеть plaintext MLS state, message content, recovery phrase или приватные ключи. Сначала — отдельный контракт и threat-model tests, затем небольшая вертикальная реализация с local Worker+D1 и чистым Chromium context.
- Это checkpoint автоматизированной проверки текущих сценариев, а не утверждение production readiness. Android/iPhone target validation, независимый security review, production D1/secrets/backups/monitoring и остальные функции полной спецификации остаются release gates.

### Контрольная точка: зашифрованный MLS history archive codec — 7 декабря 2026 г.

- Подтверждённый кодовый HEAD: `d472943e789c5f82cf96f39125c9c3c3916f0494`, ветка `feature/account-registration`; PR #1 открыт как Draft, не merged, base `main`.
- GitHub Actions CI #462 (`47753954285`) на этом HEAD завершился **SUCCESS**: **160/160 Node tests**, TypeScript, миграционные проверки, Worker dry-run, local Worker + persistent D1 MLS E2E, local Worker + D1 OPAQUE E2E и Chromium PWA E2E прошли. В логах явно подтверждены все три local/browser E2E. Dry-run bundle: 557.00 KiB / gzip 180.12 KiB.
- Добавлен `docs/MLS_HISTORY_BACKUP_CONTRACT.md`: phrase-only restore должен переносить только завершённую историю, но не клонировать MLS ClientState/ratchets/private KeyPackages/device signing keys и незавершённые queue operations. Документ отдельно фиксирует лимиты, chunk staging/finalize, device signature, CAS, rollback limitation и требование group rejoin для нового устройства.
- Добавлен `src/client/mls-history-backup.ts`: детерминированный bounded binary codec, который выбирает только version-2 завершённые application-message records с корректной привязкой storage key; legacy markers и non-application state markers исключаются. Decoder повторно проверяет формат, сортировку, дубликаты, размеры и тип каждого record.
- В `src/client/key-envelopes.ts` добавлено отдельное purpose `mls-history-backup` с AES-256-GCM/HKDF, account + snapshot + revision AAD binding и пределом, учитывающим 16-byte GCM tag. High-level create/restore функции очищают plaintext snapshot buffer best-effort после шифрования/дешифрования.
- Добавлены тесты round-trip, фильтрации history vs transient MLS state, storage-key substitution, duplicate IDs, truncation, unknown version, trailing bytes, неверного account/snapshot/revision и проверки size limit. Последний CI подтвердил 160/160.
- **Граница реализации:** это пока только локальный codec и криптографический формат. Экспорт ещё не подключён к MLS vault, отдельное IndexedDB archive namespace не создано, Worker/D1 backup API и Chromium clean-context backup/restore ещё не реализованы. Нельзя говорить, что история уже восстанавливается на новом устройстве.
- В CI остаются неблокирующие предупреждения: Vite JS chunk больше 500 KiB, deprecated punycode dependency и GitHub Actions actions на Node 20, которые runner принудительно запускает на Node 24.
- Отдельно: Cloudflare Workers Builds preview check для синхронизирующего commit `c257ddefd030be62d2fced3bccaddbc855cd922a` сообщил **Failed / Not deployed**. Это отдельная проверка Cloudflare, не GitHub Actions; никакого deployment не произошло. Причину нужно разобрать до merge/release.
- `main`, production Worker/D1, production Secrets/bindings, DNS и платные ресурсы не изменялись.
- Следующий шаг: подключить codec к account-scoped vault export и отдельному encrypted IndexedDB archive store, обеспечить атомарный import без смешения с активным MLS group state; затем реализовать local Worker/D1 chunk upload/download с device signature/CAS и только после этого Chromium two-context restore E2E.

### Контрольная точка: export из MLS vault — 7 декабря 2026 г.

- Кодовый HEAD: `1de174a1c21ad2fe92c0017e39f4a2c9ca739e64`, ветка `feature/account-registration`; PR #1 остаётся Draft/open/not merged.
- GitHub Actions CI #470 (`47754563927`) завершился **SUCCESS** на этом HEAD: **161/161 Node tests**, TypeScript, migration checks, Worker dry-run, local Worker+D1 MLS E2E, local Worker+D1 OPAQUE E2E и Chromium PWA E2E прошли.
- `createEncryptedMlsHistoryBackupFromVault` теперь читает decrypted queue records через существующий MlsStateVault только с kind `transport-inbox`, передаёт их в history-only codec и очищает все decrypted payload buffers в `finally`, в том числе при ошибке. Test fixture подтверждает, что transient `newState` marker не попадает в archive и исходные буферы обнулены.
- Источник истории теперь соединён с локальным vault; snapshot зашифрован отдельным AES-GCM/HKDF purpose и привязан AAD к account/snapshot/revision. Размер ограничен с учётом GCM tag.
- **Остаётся незавершённым:** encrypted snapshot пока возвращается вызывающему коду и не сохраняется в отдельном IndexedDB archive namespace; нет Worker/D1 upload/download endpoints, device-signed manifest/CAS и реального clean-browser backup restore. Нельзя обещать, что история уже синхронизируется на сервер или восстанавливается на новом устройстве.
- Следующий шаг: отдельное локальное archive snapshot store с атомарной записью/чтением и тестами quota/corruption; после него — local Worker+D1 staging/chunk/finalize/download API с device signature и CAS. Не переносить active MLS ratchets/private KeyPackages в новый device.
- Production, `main`, production Worker/D1, Secrets/bindings, DNS и paid resources не изменялись; deploy не выполнялся.
### Контрольная точка: локальный зашифрованный MLS archive store — 7 декабря 2026 г.

- Подтверждённый кодовый HEAD: 34f35a445dbf48ff66f880b8f9161b6a43e15035, ветка feature/account-registration; PR #1 открыт, Draft, не merged, base main.
- GitHub Actions CI #488 (47756511257) завершился **SUCCESS** на этом HEAD: **171/171 Node tests**, TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS E2E, local Worker+D1 OPAQUE E2E и Chromium PWA E2E прошли. Chromium проверил регистрацию, 12 слов, legacy recovery enrollment, чистый recovery browser context и device identity. Worker dry-run bundle 557.00 KiB / gzip 180.12 KiB.
- Добавлен отдельный IndexedDB database sky-messenger-mls-history-archive с object store для активного encrypted snapshot. В нём хранится только account ID, UUID snapshot, revision, createdAt и AES-GCM envelope; отдельная database не затрагивает существующий MLS private-state store.
- createIndexedDbMlsHistoryArchiveStore поддерживает validated read, compare-and-swap revision advance и compare-and-delete. Один аккаунт имеет один active snapshot; stale writer не может перезаписать более новую ревизию. Quota/transaction failures пробрасываются, повреждённые metadata отвергаются.
- saveMlsHistoryBackupFromVault теперь связывает MLS vault export с IndexedDB archive store: читает завершённые inbox history records, очищает расшифрованные буферы, шифрует snapshot с account/snapshot/revision AAD и атомарно записывает следующую ревизию. restoreMlsHistoryBackupFromStore читает active snapshot и возвращает только повторно проверенные history records; он не импортирует ClientState, ratchets, private KeyPackages или device credentials.
- Дополнительные тесты проходят реальный crypto/envelope path и интеграцию codec → vault → encrypted IndexedDB store → restore. Также проверены stale revision, competing writer, delete guard, malformed metadata, quota failure и отсутствие plaintext message content в сохранённой записи.
- **Граница реализации:** архив сейчас сохраняется локально. Он ещё не передаётся между устройствами: не реализованы D1 backup tables, Worker upload/chunk/finalize/download API, device-signed manifest/CAS на сервере и Chromium clean-context remote backup restore. Это следующий технический этап.
- Неблокирующие CI предупреждения остаются: Vite JS chunk больше 500 KiB, deprecated punycode dependency и GitHub Actions actions, рассчитанные на Node 20 и запускаемые runner под Node 24.
- main, production Worker/D1, production Secrets/bindings, DNS и paid resources не изменялись; deployment не выполнялся.
- Следующий шаг: versioned D1 schema и opaque Worker backup endpoints. Worker должен принимать загрузку только после Ed25519 подписи manifest активным зарегистрированным устройством, ограничивать 8 MiB / 32 × 256 KiB chunks, проверять все chunk hashes/total digest, публиковать snapshot через CAS и отдавать только active snapshot. Затем — client upload/download API и local Worker+D1 + Chromium two-context restore E2E.
### Контрольная точка перед продолжением server-side MLS history backup — 7 декабря 2026 г.

- Последний закоммиченный кодовый HEAD перед этой записью: 5c12146806c26feef33f4f138c0e5d7ca8f9e211, ветка feature/account-registration. PR #1 остаётся Draft/open, не merged.
- Последний завершённый CI #511 (run 47758268499) на этом HEAD: **SUCCESS**, 176/176 тестов, D1 миграции, Worker bundle, local Worker+D1 MLS/OPAQUE E2E и Chromium PWA E2E прошли.
- Уже сохранены D1 миграции 0009_mls_history_backups.sql и 0010_mls_history_backup_manifest_revision.sql. Схема staging/active/chunks/rate limits ограничивает архив 8 MiB / 32 чанками по 256 KiB; staging привязан к активному устройству; staging chunks удаляются при очистке/отзыве устройства, active encrypted archive остаётся доступен для восстановления.
- Уже сохранён канонический manifest в src/mls/history-backup-protocol.ts: доменно-разделённая кодировка, account/device/snapshot IDs, revision + expectedRevision, chunk count/size/digest, salt/nonce, строгая Ed25519 verifyAsync с zip215=false и canonical base64url. Тесты покрывают изменение подписанных полей, неверную подпись, кодировку -___ и validation. CI #511 подтвердил всё зелёным.
- scripts/check_migration.py проверяет миграции 0009/0010, ограничения размеров/ревизий, активное устройство, удаление staging chunks и сохранение active archive после отзыва исходного устройства.
- **Не сохранён в коде:** начатая в чате черновая реализация Worker endpoint handler. Последнее незакоммиченное содержимое не следует считать частью HEAD. Следующий шаг — заново получить актуальный src/mls/handlers.ts, auth resolver и D1 contracts, затем отдельным небольшим commit добавить src/mls/history-backup-handlers.ts: start upload, PUT bounded chunk, finalize hash verification + Ed25519 + D1 CAS, active manifest/chunk download. Все API routes должны требовать сессию, активный device UUID и подтверждать подпись именно ключом из account_devices; старый active snapshot остаётся доступен до успешной CAS-публикации.
- Никаких изменений main, production Worker/D1, Secrets/bindings, DNS или deployment не было.
### Контрольная точка: клиентский MLS history backup API и реальный upload/download E2E — 7 декабря 2026 г.

- Проверенный кодовый HEAD: eeb9728975df2b20f82295353ebb1d5bd5859217, ветка feature/account-registration. PR #1 открыт, Draft, не merged, base main.
- CI #539 (run 47760949280) завершился **SUCCESS** на этом HEAD: **177/177 Node tests**, TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS E2E, local Worker+D1 OPAQUE E2E и Chromium PWA E2E прошли.
- Добавлен src/client/mls-history-backup-api.ts: browser client upload/download API. Upload получает active revision, экспортирует и шифрует только завершённую историю из MLS vault, подписывает canonical manifest штатным MLS ciphersuite signer, загружает ciphertext чанками 256 KiB и финализирует через Worker CAS. Download проверяет Ed25519 manifest signature, размер/чанки/общий SHA-256, расшифровывает через account/snapshot/revision AAD и возвращает только history records.
- Добавлена интеграция через настоящий local Worker + D1 в scripts/test-local-worker-mls-e2e.mjs: client API загрузил архив из двух устройств/группы и восстановил **3 completed history records** на скачивающем клиенте. Проверены signed multipart upload, manifest/chunk download, digest verification и authenticated history restore.
- IndexedDB archive cache теперь разрешает импорт более поздней удалённой ревизии в новое локальное хранилище, сохраняя правило monotonic revision и CAS-конфликты. CI #533 подтвердил **177/177** тестов после исправления тестовых фикстур.
- API возвращает remote upload success, даже когда stale local cache не может принять новую ревизию; в этом случае cachedLocally=false. Локальный кэш остаётся вторичным относительно уже зафиксированного удалённого snapshot.
- **Осталось до полноценного пользовательского backup/restore:** добавить интерфейс/настройки для явного запуска backup/restore, устойчивое возобновление незаконченного staging upload после закрытия браузера (сейчас staging истекает через 10 минут), обработку конфликтов и тест восстановления в чистом втором Chromium context с локальным IndexedDB cache. Также не выполнены production security review, production secrets/bindings, Android/iPhone validation и deploy.
- Production и main не изменялись. PR остаётся Draft; deployment не выполнялся.
### Контрольная точка: PWA backup controls и возобновление interrupted upload — 7 декабря 2026 г.

- Проверенный кодовый HEAD: acfa056b31e6f7b687029b8f840521cc37d16474, ветка feature/account-registration; PR #1 открыт, Draft, не merged, base main.
- CI #553 (run 47763815648) завершился **SUCCESS** на этом HEAD: **179/179 Node tests**, TypeScript, D1 migration checks, Wrangler Worker dry-run, local Worker+D1 MLS E2E, local Worker+D1 OPAQUE E2E и Chromium PWA E2E прошли.
- PWA account panel теперь содержит ручные действия «Создать копию на сервере» и «Скачать и проверить архив». Они скрыты до входа, disabled до подтверждения криптографического устройства; скачивание отображает безопасный предпросмотр не более 50 сообщений, не импортируя их в active MLS group. Предпросмотр очищается при logout/pagehide, logout блокируется во время upload/download.
- IndexedDB archive database поднята до version 2 и содержит отдельный object store pending-uploads. Запись pending включает account ID, createdAt, canonical manifest, подпись активного устройства и AES-GCM encrypted envelope. Нет plaintext сообщений, MLS ratchets, ClientState или private KeyPackages. Store проверяет account/context/canonical manifest/envelope/signature shape; competing pending snapshot не может молча заменить текущую запись.
- Client upload API сначала сохраняет pending encrypted snapshot до начала сетевой отправки. Повторный запуск на том же device проверяет подпись, master-key/AAD decrypt, total SHA-256 и revision context; после этого повторяет тот же start/chunk/finalize с тем же snapshot ID. Если сервер уже активировал snapshot, несмотря на потерянный ответ finalize, клиент сверяет active manifest/signature и очищает pending без повторной публикации. Устаревший pending конфликт с изменившейся active revision удаляется и возвращается явная ошибка.
- Локальный Worker+D1 E2E имитирует network interruption после того, как первый чанк уже записан сервером, затем повторяет upload через новый API instance и проверяет завершение того же snapshot. CI #553 подтвердил полный сценарий; суммарно 179/179 тестов и все проверки прошли.
- **Осталось:** отдельный clean second-browser archive restore E2E, безопасный group rejoin для нового устройства и решение, как показывать историю в реальном диалоге после rejoin. Сейчас восстановленная история остаётся предпросмотром, не подмешивается в active MLS group и не восстанавливает старые ratchets.
- main, production Worker/D1, Secrets/bindings, DNS и deployment не изменялись; PR остаётся Draft.

### Контрольная точка: clean second-browser encrypted history restore E2E — 7 декабря 2026 г.

- Кодовый HEAD с реализацией теста: `639d0679ff92fb64c4a0734c77fd54c8af113bc0` (`test: isolate clean browser restore from secure cookie transport`). После этого сохранён документационный commit README `0ac7292f20fafad6dfc5b550f5c579ee58db94ee`; актуальный HEAD ветки на момент следующей записи должен проверяться отдельно. PR #1 остаётся открытым Draft против `main`, merge не выполнялся.
- GitHub Actions push #563 (`47782574884`) и PR #564 (`47782584660`) на кодовом HEAD `639d0679ff92fb64c4a0734c77fd54c8af113bc0` завершились **SUCCESS**. Полный job прошёл: установка Node/dependencies/Chromium, проверка local Worker+D1, type/protocol/route/Worker checks и все local/browser E2E. В тестовом логе подтверждены **179/179 Node tests**, **0 failures** и отдельное сообщение `Clean second-browser MLS history restore E2E passed`.
- Clean second-browser backup E2E открывает отдельный Chromium BrowserContext без предварительных cookies, IndexedDB и localStorage. Browser fixture получает remote active snapshot через local Worker API, проверяет manifest/device signature, chunks, digest и account/snapshot/revision AAD, расшифровывает архив и записывает его в собственную новую IndexedDB. CI подтвердил восстановление **3 history records**.
- Важно о границе теста: он проверяет восстановление encrypted backup в чистом browser context, но пока не полный PWA пользовательский маршрут регистрации/phrase recovery/login на втором устройстве. Тестовый Vite proxy добавляет ephemeral session header только к запросам локального Worker; Secure `__Host-sky_session` production-cookie не ослаблялась и не проверяется этим HTTP fixture.
- Предыдущий эксперимент с прямым `browserContext.addCookies` для Secure `__Host-sky_session` на HTTP localhost был неуспешен (CI #561/#562, SHA `f46ef3e...`). Этот вариант не считать рабочим. Исправленная архитектура теста сохранена в `639d067...`; промежуточный патч `f46ef3e...` в итоге заменён следующим коммитом.
- Реализация сохраняет исходные ограничения контракта: backup содержит только completed history records; он не импортирует старые MLS ClientState/ratchets/private KeyPackages и не возвращает новое устройство в старые группы. Безопасный group rejoin остаётся отдельной задачей.
- Неблокирующее предупреждение Vite о JS chunk больше 500 KiB остаётся. Wrangler dry-run является проверкой сборки, не production deployment.
- PR #1 остаётся Draft; `main`, production Worker/D1, production Secrets/bindings, DNS и платные ресурсы не изменялись. Deployment не выполнялся.

#### Следующий незакрытый этап

1. Реализовать пользовательский PWA сценарий phrase recovery/login на новом устройстве и подключить restored archive к UI реальной переписки как архив, не смешивая его с активным MLS ClientState.
2. Реализовать и проверить безопасный MLS group rejoin для нового device через штатный MLS flow; не копировать старые ratchets или private device keys.
3. После этого проверить полный browser-to-browser journey на двух независимых browser contexts; затем отдельно планировать Android/iPhone validation и security review.

### Контрольная точка: устранено дублирование CI и выбран условный путь клиентской архитектуры — 7 декабря 2026 г.

- Stage 1/23 закрыт: удалён параллельный `push` trigger из `.github/workflows/ci.yml`. При открытом PR единственный автоматический полный CI запускается на `pull_request`; `workflow_dispatch` сохранён. Это устраняет два одинаковых полных CI на один feature commit. Новая схема проверена на commit `1bd4b569f81fd45292236bdd11b29547f2ba3348`: push run для него не создан, PR run #569 (`47790451175`) завершился **SUCCESS**, 179/179 Node tests, 0 failures, local Worker+D1 MLS/OPAQUE E2E и Chromium PWA E2E прошли. `main` остался на `16ac1d585d3ec10473827c672263cfa67d96c4c7`.
- Stage 2/23: изучены текущая Vite/TypeScript PWA, распределение Android APK + iPhone PWA и API/криптографические интерфейсы существующего `ts-mls@2.0.0`. Создан архитектурный decision record `docs/CLIENT_ARCHITECTURE_DECISION.md`.
- Условное направление: сохранить существующий Vite/TypeScript PWA как общий web client и предпочесть текущий Capacitor major (официальная документация — v9 на 7 декабря 2026 г.) как Android packaging/native bridge layer. Официальная среда Capacitor 9 требует Node.js 24+ и Android Studio 2026.1.4+, Android runtime поддерживает API 26+; существующий web CI на Node 22 пока не меняется. Решение не считается окончательно закрытым до native crypto proof-of-concept.
- Критический gate: существующая регистрация устройства расшифровывает Ed25519 signing private-key bytes в JavaScript. В `ts-mls@2.0.0` `PrivateKeyPackage` сохраняет три byte fields: `initPrivateKey`, `hpkePrivateKey`, `signaturePrivateKey`; первые два экспортируются из HPKE `CryptoKey`, третий хранит device signing key. Текущий vault шифрует сериализованный пакет, но при использовании ключи доступны JS-runtime. Поэтому доказать нужно весь lifecycle Ed25519 + X25519/HPKE и восстановление после перезапуска, а не только подпись. Custom `CryptoProvider` существует, но его signature interface принимает `Uint8Array`, HPKE использует `CryptoKey` плюс export/import private bytes; native handle adapter остаётся гипотезой до POC.
- Android KeyMint поддерживает Curve25519 для Ed25519 signatures и X25519 agreement на Android 13+ с KeyMint v2; hardware backing есть только на устройствах с соответствующей реализацией KeyMint. Tracker update от 6 мая 2026 г. также указывает на исправление alias retrieval bug для Ed25519, rollout которого идёт с Android 17. Минимальный Capacitor API 26+ не определяет минимальный поддерживаемый уровень криптографической защиты; проверять реальные устройства и KeyInfo/attestation.
- До прохождения gate не устанавливать Capacitor зависимости, не генерировать Android project/APK и не ослаблять MLS/ключевую защиту. Web-first validation остаётся обязательной перед Android packaging.
- Следующий шаг Stage 2: изолированный POC. Сначала проверить Capacitor v9 local asset shell отдельно от MLS. Затем проверить native Ed25519 device signing и всю `PrivateKeyPackage` цепочку, включая два X25519 HPKE key handles, encode/encrypt/restart/decode/re-resolve; проверить hardware-backed security level, cross-client MLS interoperability и fail-closed revoke/missing handle. Не писать собственный HPKE. Если полный native HPKE путь не подтверждается без экспорта raw private keys, остановить Capacitor release path и сравнить Kotlin/Rust/OpenMLS вариант. После успешного POC архитектуру можно фиксировать.
- В рамках этой работы не менялись `main`, production Worker/D1, Secrets/bindings, DNS, платные ресурсы или deployment. PR #1 остаётся Draft/open/not merged.


### Android MLS opaque-key POC — first incremental checkpoint — 7 December 2026

- Added `src/client/mls-native-key-handles.ts`: fixed-width SKYKH v1 handle encoding (39 bytes), purpose-to-algorithm binding and a narrow native bridge type contract. Handle IDs are random 32-byte references, never aliases or key material.
- Added `test/mls-native-key-handles.test.mjs`: round-trip checks for Ed25519 device signing and X25519 MLS init/HPKE handles; defensive-copy checks; malformed/raw-key bytes, unknown version/purpose, zero ID and algorithm mismatch rejection.
- Added `docs/ANDROID_MLS_KEY_HANDLE_POC.md` defining the bridge contract and exact remaining Android/MLS gates.
- Important: this is an isolated codec/contract, not an Android KeyStore implementation. It is not wired into production auth/MLS code. No claim is made that the Android proof has passed.
- The POC explicitly includes the four private-state locations found in the pinned `ts-mls@2.0.0`: `PrivateKeyPackage.initPrivateKey`, `hpkePrivateKey`, `signaturePrivateKey`, and `ClientState.signaturePrivateKey`.
- Next smallest step: integrate the codec with a fake bridge/provider test and prove the exact ts-mls PrivateKeyPackage + ClientState round-trip before writing native Kotlin code. Do not modify the active web crypto path.


### Android MLS opaque-key POC — Ed25519 signature adapter checkpoint — 7 December 2026

- Added `src/client/mls-native-signature-provider.ts`: a deliberately signature-only `ts-mls` CryptoProvider wrapper for the current SKY Ed25519 ciphersuite. It uses opaque handles for keygen/sign, standard Ed25519 verification, and rejects raw-byte signing keys or unsupported ciphersuites.
- Added `test/mls-native-signature-provider.test.mjs`: test-only fake native bridge uses a non-exportable WebCrypto Ed25519 key behind a scope-checked map. Tests cover a real `ts-mls` KeyPackage signature, handle retention in `PrivateKeyPackage`, handle copy into `ClientState.signaturePrivateKey`, encrypted vault restore and signature after restore, cross-account rejection and fail-closed raw-key rejection.
- This remains a test POC, not Android Keystore: test bridge reports software-backed. Default ts-mls HPKE still uses software X25519 private bytes; HPKE/native integration is not implemented and remains a mandatory no-go gate.


### Android MLS opaque-key POC — signature test API correction — 7 December 2026

- The POC test now verifies signatures through the public `ts-mls` Signature interface. The non-public internal `verifyKeyPackage` helper is not imported.
- Real KeyPackage generation still executes through the custom native signature provider; the fake bridge asserts that ts-mls invoked its signing operation.
- No production path is changed. Full HPKE/Keystore work remains a separate gate.


- POC implementation commit: `efec9578c15917c1454d17e2f2f4ebb54aa1fa8a` (SKYKH v1 codec + handle tests), followed by `25e0a03ff4db5fa9dca9134e0468f2eade25ee4f` (signature-only provider) and `8108032b469256a6520dd47c286de3bd2372c662` (public-API test correction). These changes remain isolated from runtime auth/MLS.


### Android native device-registration integration saved — 7 December 2026

- The POC scope is now only the long-lived Ed25519 device identity key. The previous X25519/MLS-init/MLS-HPKE handle idea has been removed from the current codec because ts-mls uses generic HPKE key generation for both persisted KeyPackages and transient/tree-derived operations.
- Encrypted device-key record plaintext v1 (existing raw-key format) remains supported; plaintext v2 stores `keyFormat: "native-handle"` plus the opaque 39-byte Ed25519 handle. The outer AES-GCM envelope remains version 1.
- `createNativeDeviceRegistrationManager` now creates the native signature provider with the exact account/device scope, stores the handle in the encrypted record, restores it on the next login, and deletes a newly generated native key if vault persistence fails.
- The default browser manager continues using software keys for v1 records and rejects v2 native handles with an explicit error. No silent fallback or replacement identity is allowed.
- Added an integration test that checks the real challenge/register payload with `verifyDeviceRegistration`, saves/restores the same handle across logins, and verifies browser fail-closed behaviour. The fake bridge remains software-backed test infrastructure only.
- MLS HPKE/X25519 implementation and ciphersuite remain unchanged; ephemeral MLS private material stays in the account-bound encrypted MLS vault.


- Saved implementation commit: `f8cc0f371df4d70e662014a1349baf250b20aa18` (native Ed25519 handle in encrypted device-key record v2, native device-registration manager, browser fail-closed behaviour, tests and scope correction).
- Follow-up test correction commit: `7d2efd9826a4e1d24de7b20b6b165e4e908f61a5` (asserts the machine-readable device-registration error code).


- CI follow-up: `f8cc0f3` exposed TypeScript definite-assignment errors after provider selection was moved behind stored-key format detection. Fixed by making the optional assignment explicit, wiping a restored key on provider-selection failure, and requiring a resolved signing pair before challenge/register. Commit: `c98f8a612392c51fa6e83c39f60acf63c4e576ab`.


- Follow-up cleanup fix: the registration `finally` block now wipes the narrowed, definitely assigned `activeSignatureKeyPair` instead of the optional pre-narrowing variable. This addresses the remaining TS2454 definite-assignment diagnostic found by the first native integration CI run.


### Точная проверка cleanup diff — 7 декабря 2026 г.

- Сравнение `src/client/device-registration.ts` на `c98f8a6` и branch HEAD `2db89f2` подтвердило единственную исходниковую разницу: в последнем `finally` cleanup optional variable заменена на `activeSignatureKeyPair`, уже суженную TypeScript.
- Commit: `e3c23f4104fafd2cbffa4b94569f0ffd79cd8f4b`; GitHub Actions PR #581 / run `47797432977` на exact code SHA завершился **SUCCESS**.
- Не запускать повторный полный CI без новых изменений. Следующий native proof gate — отдельный Kotlin AndroidKeyStore harness; он ещё не добавлен и не проверен на физическом устройстве.


### Standalone AndroidKeyStore POC source added — 7 декабря 2026 г.

- Added isolated android-poc/ Gradle project and Kotlin AndroidKeyStore harness. This is not the SKY product Android app and contains no Capacitor dependency or network access.
- Native code generates Ed25519 with AndroidKeyStore, validates alias retrieval, signs/verifies the exact device registration payload, enforces account/device scope, exposes actual KeyInfo security level, and deletes the test key. No software fallback.
- Added separate path-filtered workflow .github/workflows/android-keystore-poc.yml; it assembles a debug POC only, with no artifact publication. Existing web CI remains unchanged.
- Gradle build result pending; local container has no Gradle/Android SDK. Physical KeyMint/security-level testing has not yet been performed. Therefore native Android key proof is still not complete.


## Checkpoint: trusted browser session restore — 8 декабря 2026 г.

- Проверенный кодовый HEAD: `7fc856f817708cd624518773e2bd2bf854966e7f` (`test: verify remembered browser key lifecycle`), ветка `feature/account-registration`. PR #1 остаётся открытым Draft против `main`, не слит.
- Добавлен отдельный IndexedDB account-key vault: сохраняет только неэкспортируемый HKDF `CryptoKey`, account ID, временную метку и зашифрованную account-bound проверку. Пароль, OPAQUE export key и 12 слов не сохраняются.
- При запуске PWA сначала выполняется `GET /api/v1/auth/me` по существующей Secure/HttpOnly cookie; только затем проверяются локальный verifier и device identity, загружаются чаты/контакты и архив истории.
- По умолчанию «Запомнить это устройство» выключено; пользователь явно включает его на экране авторизации. При выключенной опции прежняя сохранённая запись аккаунта удаляется.
- Ручной logout удаляет текущий сохранённый account key и закрывает cookie-сессию. Истёкшая/отозванная cookie не позволяет использовать локальный ключ для API.
- Добавлен purpose-separated HKDF/AES-GCM verifier с AAD, привязанным к account ID. Неверный ключ или перенесённая запись не проходят локальную проверку.
- Дополнен Chromium E2E: после opt-in проверяются точный набор полей IndexedDB (`accountPublicId`, `masterKey`, `proof`, `savedAt`), `CryptoKey.type=secret`, `extractable=false`, HKDF и единственное usage `deriveKey`; после reload запись сохраняется; после logout удаляется; password login с выключенной опцией не сохраняет её повторно.
- GitHub Actions run `48117477113` для точного code HEAD завершился **SUCCESS**: **221/221 Node tests**, 0 failures, TypeScript, D1/SQLite migration checks, Wrangler Worker dry-run, local Worker+D1 MLS E2E, local Worker+D1 OPAQUE E2E, Chromium PWA E2E и two-user Chromium PWA messaging E2E прошли.
- Изолированный Preview Worker `https://sky-messenger-pr-1.sky-messenger.workers.dev` успешно развернулся; browser app, `/health` и auth/status smoke-check прошли. Это тестовый Preview, не production deployment.
- Важно: non-extractable CryptoKey снижает риск простой выгрузки ключа из IndexedDB, но не защищает от XSS или вредоносного same-origin JavaScript. Запоминать устройство следует только в личном защищённом браузере.
- `main` остался на `16ac1d585d3ec10473827c672263cfa67d96c4c7`; production Worker/D1, Secrets, DNS и deployment не менялись. PR #1 не слит.
