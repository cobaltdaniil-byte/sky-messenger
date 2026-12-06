# SKY — настройка основы OPAQUE-авторизации

Дата: 6 декабря 2026 г.  
Статус: серверные OPAQUE-маршруты и миграция готовы в feature-ветке; регистрация для пользователей пока отключена.

## Используемая библиотека

- npm-пакет: `@serenity-kit/opaque` версии `1.1.0` (опубликованный релиз).
- Протокол OPAQUE по RFC 9807; пакет распространяется под MIT.

## Что уже реализовано в ветке

- OPAQUE registration start/finish.
- OPAQUE login start/finish.
- OPAQUE серверный public key включается в ответы; клиентский модуль проверяет его до завершения handshake и сверяет ключ ещё раз с результатом библиотеки.
- В БД хранится только HMAC-индекс скрытого логина, OPAQUE registration record и зашифрованные конверты.
- Телефон принимается только внутри privateProfileEnvelope; открытые phone, phoneNumber и phone_number API отвергает.
- Неизвестные логины проходят через фиктивную OPAQUE registration record, чтобы стартовый ответ не раскрывал наличие аккаунта.
- Сессия выдаётся через Secure; HttpOnly; SameSite=Strict cookie.
- API закрыт ответом 503, пока не настроены D1 и секреты.

Это серверная основа и начальный PWA-клиент, но не готовая пользовательская регистрация. Vite собирает клиент в `dist`; экраны входа и создания аккаунта пока отключены. OPAQUE client handshake реализован отдельным модулем, но он отказывается работать, пока в сборке не закреплён `VITE_OPAQUE_SERVER_PUBLIC_KEY`. Формы ещё не подключены к API, локальное шифрование envelopes и экран восстановления не реализованы.

## 1. Создание D1

В Cloudflare Dashboard создай D1 database с именем:

**sky-auth**

После создания Cloudflare покажет database_id. До создания базы и получения этого ID не добавляй фиктивное значение в wrangler.jsonc.

После согласования подключения добавляется binding:

    {
      "d1_databases": [
        {
          "binding": "DB",
          "database_name": "sky-auth",
          "database_id": "<DATABASE_ID>",
          "migrations_dir": "migrations"
        }
      ]
    }

Затем миграция применяется отдельно:
- локально: npx wrangler d1 migrations apply sky-auth --local
- к удалённой базе: npx wrangler d1 migrations apply sky-auth --remote

Удалённую миграцию выполнять только после проверки ID базы и целевой среды.

## 2. Генерация криптографической конфигурации

После установки зависимостей в корне репозитория запусти:

    npm run generate:opaque-setup

Скрипт генерирует:
- OPAQUE_SERVER_SETUP — долгосрочный секрет OPAQUE-сервера.
- OPAQUE_DUMMY_REGISTRATION_RECORD — фиктивную OPAQUE-запись для защиты от перечисления логинов.
- AUTH_INDEX_SECRET — отдельный секрет HMAC-индекса логинов и rate-limit.
- OPAQUE_SERVER_PUBLIC_KEY — публичный ключ, который не является секретом, но должен быть закреплён в клиентском приложении.

Секреты добавляются в Cloudflare Worker Secrets, а не в Git:
- OPAQUE_SERVER_SETUP
- OPAQUE_DUMMY_REGISTRATION_RECORD
- AUTH_INDEX_SECRET

Публичный ключ будет прописан в клиентском коде после его реализации. Пока pinning не добавлен, клиентскую регистрацию включать нельзя.

## 3. Первоначальный владелец

Отдельно запусти:

    npm run generate:owner-token

Скрипт выдаст случайный OWNER_BOOTSTRAP_TOKEN. Сохрани его в Cloudflare Worker Secret и введи только в процессе первоначального создания своего аккаунта.

Первый аккаунт получает:
- публичный ID 1;
- роль owner;
- статус верификации.

После успешного создания владельца system_state.owner_claimed становится равным 1; последующие аккаунты не могут получить ID 1 или роль владельца через обычную регистрацию.

## 4. Секреты нельзя терять или менять произвольно

- OPAQUE_SERVER_SETUP: замена делает существующие OPAQUE registration records непригодными для входа.
- AUTH_INDEX_SECRET: замена лишает сервер возможности находить существующие аккаунты по сохранённому HMAC-индексу логина.
- OPAQUE_DUMMY_REGISTRATION_RECORD: должен быть создан на том же OPAQUE_SERVER_SETUP.
- OWNER_BOOTSTRAP_TOKEN: нужен только до первого аккаунта владельца.

Сделай защищённую резервную копию этих значений отдельно от GitHub. Не отправляй их в чат, issue, commit или CI-лог.

## 5. Модель данных

D1 не хранит:
- открытый пароль;
- открытый логин;
- телефон;
- телефонную книгу;
- сообщения или медиа.

D1 хранит:
- HMAC-индекс логина;
- OPAQUE registration record;
- публичный ID и отображаемое имя;
- password_key_envelope — клиентский шифротекст;
- recovery_key_envelope — клиентский шифротекст;
- private_profile_envelope — клиентский шифротекст профиля и телефона;
- публичный ключ восстановления;
- краткоживущие OPAQUE challenge и хеши сессий.

phone_source (manual или android_hint) является заявленным клиентом источником и не доказывает владение номером.

## 6. Ограничения текущей реализации

- Ни D1, ни Worker Secrets в Cloudflare пока не создавались этой веткой.
- Есть PWA-каркас на Vite: экран входа/регистрации и проверка `/api/v1/status`; submit-кнопки намеренно отключены.
- Есть локальный helper BIP-39 (`src/client/recovery.ts`): генерация 12 слов и проверка checksum.
- Есть тест первичной проверки слов №3, №5 и №11; экран показа/проверки фразы пока не подключён.
- Есть OPAQUE client registration/login handshake (`src/client/opaque-client.ts`); он fail-closed без `VITE_OPAQUE_SERVER_PUBLIC_KEY`.
- Build-time pin проверяется до `finishRegistration`/`finishLogin` и сверяется с ключом, вычисленным OPAQUE-библиотекой.
- Сам публичный ключ ещё не задан ни в `.env.local`, ни в release build; его нельзя заменить ключом, присланным тем же API-ответом.
- Нет клиентского шифрования key envelopes; KDF/схема обёртки recovery backup key не выбрана.
- Нет полного password reset / account recovery flow; BIP-39 helper пока отдельно генерирует и проверяет фразу, но не расшифровывает backup.
- Нет независимого криптографического аудита.

До закрытия этих пунктов регистрация остаётся отключённой. Не используй эти endpoint с реальными пользовательскими данными.


## Клиентский recovery helper — первый этап

- Ветка содержит локальный модуль `src/client/recovery.ts` на `@scure/bip39@2.4.0`.
- Генератор создаёт 12 английских BIP-39 слов из 128 бит случайной энтропии; валидация проверяет все слова и checksum.
- Первичная проверка требует слова №3, №5 и №11 и не считается восстановлением аккаунта.
- Модуль не отправляет, не сохраняет и не журналирует фразу. Пользовательский экран показа/проверки и криптографическое обёртывание ключа ещё не подключены.
- Конкретная схема шифрования резервного ключа остаётся отдельным решением после криптографической проверки; этот этап не реализует KDF или key envelopes.


## Проверенный статус клиентского каркаса — 6 декабря 2026 г.

- Vite 8.4.1 собирает клиент в `dist`; Wrangler Static Assets читает собранные файлы из `dist`.
- Service Worker кэширует только статические GET-ресурсы и явно исключает `/api/*` и `/health`.
- В клиентском UI вход и создание аккаунта отображаются, но отправка форм отключена до завершения pinning и клиентской криптографии.
- `src/client/recovery.ts` использует `@scure/bip39@2.4.0`; recovery phrase не отправляется и не сохраняется этим helper.
- Не реализованы: клиентский OPAQUE protocol flow, закрепление server public key, локальные key envelopes, восстановление ключей из фразы и подключение реального аккаунта.


## 7. Клиентский OPAQUE pin — текущее состояние

- Клиентский модуль: `src/client/opaque-client.ts`.
- Публичный ключ задаётся при Vite-сборке переменной `VITE_OPAQUE_SERVER_PUBLIC_KEY`.
- Шаблон локальной конфигурации находится в `.env.example`; для локальной работы скопируй его в `.env.local` и добавь публичный ключ, полученный из той же пары `OPAQUE_SERVER_SETUP`.
- Публичный ключ не секрет и попадёт в клиентский bundle. Это ожидаемо. Секреты `OPAQUE_SERVER_SETUP`, `AUTH_INDEX_SECRET`, `OWNER_BOOTSTRAP_TOKEN` и любые пароли нельзя помещать в `VITE_*`.
- Если pin отсутствует или ключ из ответа сервера не совпадает, OPAQUE-клиент отказывается начинать/завершать handshake.
- В текущей feature-ветке pin намеренно не задан: реальный OPAQUE server setup/Worker Secrets ещё не создавались.
- CI проверяет fail-closed поведение при пустом pin и совпадение ключей в тестовом handshake; это не является настройкой production-ключа.

### OPAQUE password stretching

`src/client/opaque-client.ts` явно передаёт `keyStretching: "memory-constrained"` в OPAQUE registration/login. Параметры профиля: 64 MiB, 3 итерации, параллелизм 4. Библиотека описывает его как более быстрый, но менее строгий, чем RFC-recommended профиль; последний требует почти 2 GiB памяти и может не подходить браузерам/телефонам. Перед включением регистрации нужно измерить время/память на реальных Android и iPhone и подтвердить, что этот профиль подходит проекту. Не менять его молча ради скорости.

Регистрация/вход через PWA, генерация и отправка envelopes, хранение master key и восстановление пока не подключены.


## 8. Последняя проверенная архитектурная точка

- OPAQUE client pin задаётся только через build-time `VITE_OPAQUE_SERVER_PUBLIC_KEY`; при пустом значении handshake заблокирован.
- `keyStretching: "memory-constrained"` задаётся явно и должен пройти реальные device performance tests до включения пользовательской регистрации.
- BIP-39 helper не создаёт backup key и не задаёт KDF. Конверты `password_key_envelope`, `recovery_key_envelope` и `private_profile_envelope` ожидают отдельный клиентский криптографический модуль.
- Recovery phrase никогда не отправляется API. Проверка №3/№5/№11 — только onboarding transcription check; восстановление требует всех 12 слов с checksum.
- До настройки D1, Worker Secrets и закреплённого реального server public key API остаётся fail-closed.


## 9. Клиентские key envelopes — первый прототип

Файл: `src/client/key-envelopes.ts`.

Схема первого прототипа:

1. Клиент получает стабильный OPAQUE `exportKey` после успешной регистрации/входа.
2. Клиент создаёт случайный 32-byte account master key.
3. Из OPAQUE export key через HKDF-SHA-256 выводится AES-256-GCM key, который оборачивает account master key в `passwordKeyEnvelope`.
4. Recovery phrase преобразуется стандартной BIP-39 PBKDF2-HMAC-SHA512 процедурой в 64-byte seed; HKDF-SHA-256 выводит отдельный AES-256-GCM key для `recoveryKeyEnvelope`.
5. Сам master key импортируется как non-extractable HKDF `CryptoKey`; для `privateProfileEnvelope` из него выводится отдельный AES-256-GCM key.
6. Все три envelope используют версию 1, независимый случайный 16-byte salt, независимый 12-byte nonce, AES-GCM tag 128 bit и AAD, привязывающий ciphertext к назначению (`password-key`, `recovery-key`, `private-profile`).

Сервер получает только три envelope-объекта с полями `version`, `salt`, `nonce`, `ciphertext`; plaintext приватного профиля и recovery phrase остаются в клиентском коде. Перестановка purpose envelopes должна приводить к ошибке аутентификации.

Ограничения и обязательные следующие проверки:

- Это прототип схемы, не независимый криптографический аудит и не готовый production key-management.
- OPAQUE exportKey используется только после успешного client handshake и проверки закреплённого server public key.
- Временные raw secrets очищаются через `fill(0)` best-effort; JavaScript/браузер не гарантирует удаление всех копий из памяти.
- Master `CryptoKey` пока только in-memory. Нельзя перезагрузить страницу и ожидать, что ключ сохранился; постоянное защищённое хранение ещё не реализовано.
- Нужно проверить round-trip через фактический OPAQUE handshake, браузеры Android/iOS, ограничения памяти и восстановление после чистой установки.
- Recovery phrase нельзя помещать в logs, analytics, URL, clipboard, push или API.


## 10. Уточнение после CI

- Первый запуск конвертов выявил TypeScript incompatibility для HKDF `info`; код исправлен передачей данных через `ArrayBuffer`.
- Интеграционный тест `test/key-envelopes.test.mjs` дополнен полным тестовым OPAQUE registration/login handshake, чтобы проверять фактический base64url `exportKey`, а не только тестовую строку.
- Временный JSON buffer приватного профиля и промежуточный raw key material очищаются через `fill(0)` best-effort; память JavaScript runtime не даёт абсолютной гарантии стирания.


## 11. Проверенные key-envelope tests

Последний проверенный code HEAD: `3587fc468abc134b5c88790500d56ef0f24fff49`.

- 23/23 tests passed in GitHub Actions run `47653305033`.
- Есть реальный тест с `@serenity-kit/opaque`: registration создает exportKey, login возвращает тот же exportKey, им можно открыть password envelope и затем private profile.
- Recovery phrase проходит проверку checksum; BIP-39 seed через `mnemonicToSeedWebcrypto` открывает recovery envelope.
- Подмена purpose envelope, неверный export key/recovery phrase и изменение ciphertext приводят к отказу аутентификации.
- Отдельный integration test проверяет случайные salt/nonce и неextractable master CryptoKey.

Ограничение: проверка CI — не независимый cryptographic audit. Master key пока in-memory, нет постоянного защищённого хранения; UI не подключён, реальные D1/Worker Secrets и OPAQUE pin ещё не созданы.


## 12. Recovery setup UI component

Файл: `src/client/recovery-setup.ts`.

- `createRecoverySetupSession()` создаёт короткоживущую in-memory сессию с 12 словами и проверкой №3/№5/№11.
- `mountRecoverySetup()` показывает нумерованную фразу, затем прячет её и запрашивает три слова.
- Фраза передаётся только callback для локальной подготовки encrypted recovery envelope; компонент сам не выполняет запросы и не сериализует phrase в API.
- После успешного callback сессия очищается best-effort. После ошибки callback разрешён повтор, пока пользователь сам не отменит.
- Component ещё не смонтирован в `main.ts` и не подключён к регистрации. Не считать его готовым onboarding flow до интеграции и browser-level проверки.
- UI не может запретить фотографии экрана внешним устройством. Он объясняет хранение офлайн и не предлагает копирование/экспорт.

Последняя проверка: GitHub Actions run `47653548423`, 27/27 тестов, TypeScript и Vite/Worker dry-run.


## 13. Auth API adapter и orchestration

- `src/client/auth-api.ts` — typed same-origin API adapter для текущих маршрутов Worker.
- `src/client/auth-flow.ts` — orchestration OPAQUE + server API + key-envelope modules.
- Перед регистрацией/входом flow проверяет независимый build-time OPAQUE key pin и server status feature flag.
- Registration finish payload не содержит recovery phrase, открытый телефон или private profile; только ciphertext envelopes и phoneSource.
- Login unwraps password envelope на клиенте после успешного OPAQUE exchange.
- Компоненты пока не соединены с основным UI, и текущий Worker всегда возвращает features registration/authentication = false. Не включать реальные формы до настройки D1/secrets/pin и прохождения CI.
- CI для auth-flow commit `58822c6` ещё не получен; не считать реализацию проверенной.



## 14. PWA auth UI integration — текущее состояние

- Основной экран находится в `src/client/main.ts`; он использует typed API adapter и auth orchestration.
- Кнопки входа/регистрации включаются только при наличии `VITE_OPAQUE_SERVER_PUBLIC_KEY`, настроенном сервере и разрешающем feature flag.
- Регистрация просит имя, логин, телефон и пароль; номер попадает в локально зашифрованный `privateProfileEnvelope`, не в открытый API payload.
- Recovery setup подключается после OPAQUE registration response и перед registration/finish. Фраза передаётся только локальному key-envelope helper, не API.
- Во время recovery flow вкладки скрыты; pending ticket и recovery state очищаются при отмене/pagehide.
- После регистрации/входа master `CryptoKey` остаётся in-memory. После reload пользователь должен заново пройти OPAQUE login. Persistent storage ещё не реализовано.
- Настоящая регистрация пока закрыта: production server returns false for both registration/authentication, D1 и Worker Secrets не созданы, OPAQUE pin пустой.
- Текущий UI integration commit не имеет подтверждённого свежего GitHub Actions run; не считать его протестированным до появления нового CI результата.


## 15. UI/API integration notes

- PWA forms call `authFlow` only after status and pinned-key gates pass.
- The signup form requires a phone number and passes it only as private profile content to the client-side envelope builder; API receives ciphertext only.
- Recovery onboarding is shown after OPAQUE registration-start; completion builds envelopes locally and only then calls registration-finish.
- During recovery, navigation tabs are hidden. Cancel/pagehide disposes both the local recovery session and pending registration state.
- Login restores the account master key in memory after OPAQUE succeeds and the server password envelope is unwrapped.
- Logout always clears the local master key. The UI only says that server-side session revocation succeeded after a successful logout API response; network failure is reported as unconfirmed.
- Master key persistence is not implemented. After a reload, the user must authenticate again.
- Current production/server status flags and missing OPAQUE key pin keep actual auth disabled. Recent UI changes are not CI-verified until a new Actions run appears.
