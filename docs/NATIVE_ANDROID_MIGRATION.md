# Переход SKY Android на полностью нативный клиент

## Цель

Android-приложение должно быть самостоятельным Kotlin-клиентом. В финальном Android APK не должно быть WebView, Capacitor, загрузки PWA-ресурсов или исполнения браузерного клиентского кода.

Браузерная/PWA-версия, ПК-клиент, сервер и VDS остаются отдельными продуктами и этим этапом не меняются.

## Что уже сделано

1. MainActivity заменена на обычную Android Activity без BridgeActivity.
2. Убраны Gradle-зависимость capacitor-android и подключение модуля Capacitor.
3. Удалены Capacitor bridge-плагины, Capacitor config и упакованные Android web assets.
4. Добавлен отдельный Kotlin HTTPS health-check клиент.
5. Добавлена отдельная GitHub Actions workflow для native Android build.
6. Добавлен документ docs/OPAQUE_ANDROID_INTEROP.md с точным OPAQUE-контрактом текущего сервера и тестами совместимости.

**Подтверждённая проверка:** GitHub Actions run [49355814318](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/49355814318) завершился SUCCESS. JDK/Android SDK/Gradle настроены, проверка отсутствия Capacitor/WebView и упакованных web assets прошла, :app:assembleDebug успешно скомпилировал нативный Kotlin Android-модуль. Это техническая debug-сборка для CI, не APK для установки владельцем.

## Актуальная инвентаризация нативной ветки (15 декабря 2026)

Проверено непосредственно по исходникам выбранной ветки:

- `android-app/native-opaque/` уже содержит Rust `cdylib` на `opaque-ke = 4.0.0` и JNI-операции регистрации, входа и подписи recovery challenge.
- `SkyOpaqueClient.kt`, `SkyNativeAuthRepository.kt`, `SkySessionStore.kt`, `SkyAccountMasterKeyStore.kt` и `SkyEnvelopeCrypto.kt` уже реализуют значительную часть нативной OPAQUE/auth/storage основы.
- Workflow `.github/workflows/android-native-compile.yml` запускает Rust tests, собирает arm64 JNI библиотеку и выполняет Android unit tests/compile. Workflow при сборке читает OPAQUE public-key pin с VDS в read-only режиме; это не разрешение менять VDS. Значения секретов не выводить.
- Наличие этих исходников и зелёной компиляции само по себе **не доказывает** успешную регистрацию/авторизацию на реальном аккаунте. Нужна отдельная interop-приёмка против действующего VDS.
- В `android-app/` на текущем HEAD нет нативного MLS engine, MLS group-state store, MLS outbox/inbox, MLS transport repository и экранов переписки. `MainActivity.kt` остаётся health-check scaffold.
- Действующий протокол транспорта и MLS wire contract описаны в `docs/MLS_TRANSPORT_CONTRACT.md`, `docs/MLS_DURABLE_QUEUE.md`; существующий клиент использует `ts-mls@2.0.0` в `src/`. Эти файлы разрешено читать как спецификацию, но не изменять в рамках Android-only задачи.

### Следующий инженерный gate

До реализации UI необходимо доказать, что выбранный нативный MLS engine обменивается RFC 9420 wire messages с текущим SKY/ts-mls клиентом: KeyPackage, Welcome, Commit и Application. Нужны двусторонние interoperability fixtures, проверка epoch и signature/credential validation. Нельзя считать простую компиляцию Rust-библиотеки доказательством MLS-совместимости. После этого реализуются нативное зашифрованное состояние и атомарные outbox/inbox переходы, затем Kotlin transport, экраны и физическая двухустройственная приёмка. Web-версия, ПК-клиент, сервер и VDS не изменяются.

## Подтверждённый контракт существующего VDS backend — 15 декабря 2026

По исходникам выбранной ветки подтверждено, что нативный auth-клиент обращается к `https://msg.cobaltinc.ru`. VDS entrypoint `server/index.ts` требует `DATABASE_URL`, создаёт PostgreSQL Pool и передаёт его через `PostgresD1Database`; status сообщает `stage: vds-postgresql` и `database: postgresql`. Следовательно, Android-клиент должен использовать HTTP API этого backend и существующие PostgreSQL-данные. APK не получает `DATABASE_URL`, DB credentials или прямой сетевой доступ к PostgreSQL.

### HTTP API, проверенный по реализации сервера

- Авторизация: `GET /api/v1/status`, OPAQUE `POST /api/v1/auth/login/start` и `/login/finish`, текущая сессия `GET /api/v1/auth/me`; сервер выдаёт Secure + HttpOnly + SameSite=Strict cookie `__Host-sky_session`. Нативный `SkyNativeAuthRepository` уже выполняет этот flow и сохраняет cookie через AndroidKeyStore-backed `SkySessionStore`.
- Контакты: `GET /api/v1/contacts` — список запросов/контактов аккаунта.
- Список чатов: `GET /api/v1/conversations` — direct/group metadata, member count и время последнего сообщения.
- Legacy encrypted-envelope history: `GET /api/v1/conversations/{id}/messages?before={timestamp}&limit={1..100}` — возвращает `envelope_json` как opaque encrypted envelope. Важная особенность существующего endpoint: GET также отмечает подходящие сообщения как delivered. Этот JSON envelope не является MLS TLS wire packet.
- MLS transport — отдельный протокол: KeyPackage endpoints и `/api/v1/conversations/{id}/mls/deliveries` для opaque binary KeyPackage/Welcome/Commit/Application deliveries, polling и ack. MLS transport подписывает запросы активным Ed25519 device key; обычная account session cookie не заменяет device proof-of-possession. Нативный Kotlin signing/MLS transport ещё не подключён и не должен отправлять такие запросы только с cookie.

### Состояние нативной интеграции

- `SkyNativeMessagingRepository.kt` добавляет read-only Kotlin доступ к существующим `contacts`, `conversations` и legacy encrypted-envelope history через тот же VDS API и сохранённую session cookie. Запросы ограничены GET, UUID, page size и размером ответа.
- Это первый слой интеграции с данными, а не готовая MLS-переписка: он не расшифровывает envelope, не создаёт MLS state и не читает/обрабатывает MLS deliveries. Для реальной переписки обязательны нативный RFC 9420 engine, device-signed MLS transport и сохранение durable state/outbox/inbox.
- Сервер, PostgreSQL schema/data, VDS configuration, DNS и production этим изменением не затрагиваются.

## Следующие этапы

1. **OPAQUE JNI.** Собрать Rust cryptographic core для Android с точной конфигурацией действующего @serenity-kit/opaque 1.1.0, вызвать его из Kotlin через JNI. Не менять существующий сервер и не переводить браузерную версию.
2. **OPAQUE interop.** Проверить native registration/login против текущего TypeScript server runtime. Совпадение sessionKey и exportKey, закрепление server public key, неверный пароль и malformed messages должны быть тестами.
3. **Ключи и зашифрованные данные.** Использовать Android Keystore напрямую из Kotlin. Реализовать существующий HKDF-SHA256/AES-256-GCM/BIP-39 envelope contract без изменения формата аккаунтов.
4. **Нативная сессия и локальная база.** Безопасная native cookie/session handling, зашифрованное хранилище, миграция и защита существующих пользовательских данных.
5. **MLS.** Перенести MLS-движок/состояние и проверить KeyPackage, Welcome, Commit, application messages, epoch, очередь доставки и восстановление против текущего серверного транспорта.
6. **Нативные экраны.** Вход, восстановление, список чатов, личные/групповые чаты, настройки и диагностика на Android Views/Compose.
7. **Системные Android функции.** Уведомления, контакты, камера/микрофон, звонки и управление аудио.
8. **Приёмка на Samsung SM-S721B / Android API 37.** Регистрация/вход существующим аккаунтом, отправка и получение реальных E2EE сообщений, повторный запуск, фоновые уведомления и сохранность данных.
9. **APK в самом конце.** Сохранить applicationId com.sky.messenger.app, исходный release signing certificate и обеспечить versionCode выше установленного. Установка только поверх предыдущей версии; не удалять приложение и не очищать его данные.

## Криптографическое решение для OPAQUE

Проверен upstream source tag @serenity-kit/opaque 1.1.0: opaque-ke = 4.0.0, OPRF Ristretto255, TripleDH/Ristretto255/SHA-512, Argon2id v1.3 с настройками memory-constrained (3 iterations, 65,536 KiB, parallelism 4), Base64URL без padding.

Проверенная companion-обёртка serenity-kit/react-native-opaque не используется как готовая зависимость: в её опубликованном Rust manifest указан opaque-ke = 3.0.0-pre.4, что отличается от закреплённой версии SKY. SKY использует нативный Rust core/JNI и Kotlin API без React Native runtime.

## Ограничения

Никакая текущая сборка не является готовым мессенджером. Ветка не должна запускать production deploy, не должна менять VDS/Cloudflare secrets/server APIs, browser/PWA или desktop build. Release APK нельзя выдавать до OPAQUE, envelope, MLS и in-place data migration acceptance tests.
