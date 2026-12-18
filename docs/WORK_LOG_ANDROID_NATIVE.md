# SKY native Android checkpoint

Дата: 2026-12-15

## Контекст
- Рабочая ветка: `native/android-kotlin-foundation-2026-12-14`.
- Кодовый коммит: `646e4d8bb614b6039773cac9b29cf3787df60aba`.
- Этап: 19 из 23 — нативная регистрация/ключи и MLS foundation; работа продолжается.
- Единственная цель: нативный Android-клиент Kotlin + Rust OpenMLS.
- Web/PWA/desktop не изменялись. VDS, PostgreSQL, backend API/schema, DNS, production и secrets не изменялись. VDS использовался только для read-only получения закреплённого публичного OPAQUE ключа в CI.
- APK пользователю не выдавался и на устройство не устанавливался.

## Подтверждённый результат CI
- GitHub Actions run: `49532598309`.
- Job: `152500510355`.
- Tested code HEAD: `646e4d8bb614b6039773cac9b29cf3787df60aba`.
- Итог: `completed / success`.
- Успешные шаги:
  1. OpenMLS ciphersuite + SQLCipher dependency foundation tests.
  2. OPAQUE Rust core tests + Android ARM64 JNI compilation.
  3. Read-only retrieval of pinned OPAQUE server public key from verified VDS.
  4. Gradle setup.
  5. Android module check: no Capacitor, WebView or web assets dependency.
  6. Kotlin unit tests + `:app:assembleDebug`.
- Новый тест `openmls_group_state_persists_across_sqlcipher_reopen` успешно прошёл: создаёт настоящую тестовую OpenMLS-группу, сохраняет в SQLCipher, закрывает/открывает БД и сравнивает group ID, epoch, ratchet tree и exporter secret.
- Ранее добавленный тест `openmls_signature_key_persists_across_sqlcipher_reopen` также прошёл.

## Ограничения результата
- Это CI compile/test, не release APK и не пользовательская установка.
- Реальные пользовательские MLS группы и account master key ещё не подключены к этому SQLCipher store.
- Не доказана безопасная ротация/миграция реального пользовательского состояния.
- OPAQUE и JNI compile success не означает завершённый login/master-key flow.
- Полный нативный чат, Welcome/Commit/Application exchange, доставка и UI ещё не реализованы/не приняты.

## Следующий безопасный шаг
Продолжить этап 19: исследовать и реализовать изолированный JNI boundary для Rust OpenMLS storage/provider и Kotlin key ownership, с тестами на передачу/очистку буферов и ошибках. Не подключать реальные пользовательские MLS state или account master key, пока не доказаны end-to-end key derivation, native signer callback, SQLCipher open/reopen и recovery behavior. Не менять сервер и не собирать/устанавливать финальный APK до этапа 23.


## Контрольная точка — 16 декабря 2026, продолжение Android MLS receive/ACK

- Рабочая ветка: `native/android-kotlin-foundation-2026-12-14`.
- Текущий HEAD на момент записи: `12470c872d66641fdf6935ebc70f933283f89101`.
- Предшествующая проверенная контрольная точка: коммит `76554e13ec390bab5f60c7c844a593c126a2c244`, GitHub Actions `49761918984` — `completed / success`.
- Более ранний extractor-коммит `62700f9912fac3c4968a105eefef422b016da56e` также успешно прошёл CI `49750269759`; статус «выполняется» в исторических абзацах выше устарел и заменён этой записью.
- В текущем Android-коде уже есть SQLCipher pending-validation queue, совместное сохранение MLS ratchet state и записи очереди в транзакции, retry credential validation, обработка состояний pending/validated/rejected, восстановление ACK после перезапуска и fail-closed для неподдерживаемых control packets. Не начинать реализацию этой очереди повторно.
- Проверен путь `SkyNativeMlsConversationRepository.receive()`: приложение повторно читает незавершённые ACK из SQLCipher, использует сохранённую очередь вместо повторной обработки уже продвинувшегося MLS ratchet, валидирует credential до помещения plaintext в историю.
- Найдена и исправлена точечная ошибка: обработчик `Welcome` ранее игнорировал JSON-ответ ACK и мог продолжить обработку страницы без явного подтверждения сервера. Коммит `12470c872d66641fdf6935ebc70f933283f89101` меняет только `android-app/app/src/main/kotlin/com/sky/messenger/android/SkyNativeMlsConversationRepository.kt` и требует `ok: true`, иначе выбрасывает `mls_delivery_ack_not_confirmed`. Файл перечитан после commit; blob SHA `d2c5cf8593ea86d678b9ea3acd12ed9f0676b97b`.
- CI для точного HEAD `12470c872d66641fdf6935ebc70f933283f89101`: run `49772866661`, на момент записи `in_progress`, job `153335806166`; активный шаг — установка Android SDK/NDK. Не считать проверку завершённой, пока run не завершится.
- Ограничения: фактический обмен на двух физических устройствах не проверялся; live ACK/credential requests к VDS вручную не запускались; Proposal/Commit пока остаются fail-closed; APK не собирался и остаётся этапом 23.
- Следующий конкретный шаг после завершения run `49772866661`: если CI успешен — изучить и закрыть crash/retry-gap для Welcome после локального join, не меняя сервер и не повторяя уже реализованную application pending queue. Если CI падает — исправлять только конкретную ошибку из лога.
- Никаких изменений Web/PWA/desktop, VDS/backend/API, production DB, DNS, secrets или `main` в этом действии не было.


## Уточнение нумерации плана — 16 декабря 2026

Ранее в заголовке этого журнала была указана формулировка «Этап 19 из 23». Она не соответствует нумерации в корневом `Этап.md`: этап 19 — проверка протокола звонков; этап 23 — финальный подписанный APK. Текущая нативная работа с перепиской, MLS receive, credential validation, SQLCipher history и ACK относится к реализации переписки и истории (этапы 8–14). Реальный обмен между двумя устройствами и регрессия всё ещё необходимы; этап 19 (звонки) не начат.

## Stage 10 — OpenMLS AndroidKeyStore instrumentation test (2026-12-16)

- Added `SkyNativeMlsAndroidKeyStoreIntegrationTest` under `src/androidTest`. This is an Android runtime test, not a host-JVM mock.
- The test creates a fresh random device UUID and temporary Ed25519 AndroidKeyStore key, then passes the real `SkyNativeMlsSigningCallback` to `SkyNativeMlsNative.generateKeyPackage`. That calls the OpenMLS JNI builder and forces the native `Signer` adapter to obtain its signature from the AndroidKeyStore callback.
- It validates the returned KeyPackage using the native validator, flips one byte and confirms the modified package is rejected, then reopens the temporary SQLCipher store.
- Cleanup erases temporary byte buffers and deletes only the alias derived from the random handle created by the test. The SQLCipher file is created under app cache and only that file plus its journal/WAL/SHM companions are deleted. No stored user identity, real device handle, session, server KeyPackage publication or live account is accessed.
- Added AndroidX Test runner dependencies and a CI emulator step. CI builds x86_64 JNI variants for the disposable emulator while keeping existing ARM64 JNI compilation for the production device.
- Code commits: `6a7af476b4e8b999700a2b700d676361e1ea97b9`, `71944d186e2d61cd46d3f8983b24f8955ac17239`, `d0b91573359326767ab1557850599ae1c5395bef`, `b929f4d97f9b89d527d470cba6ecbf54587a280e`.
- CI run `49775915054` tests exact source HEAD `b929f4d97f9b89d527d470cba6ecbf54587a280e`. At checkpoint it was in progress in Android SDK/NDK setup; no result is claimed yet.
- Stage 10 remains open until the instrumentation test passes. A separate Galaxy S24 FE smoke test using only a new test scope remains required; do not touch the existing user identity/alias. Stage 11 publish/claim remains gated. APK remains stage 23.


## Исправление disposable Android emulator CI — 16 декабря 2026

- CI run `49775915054` проверял кодовый коммит `b929f4d97f9b89d527d470cba6ecbf54587a280e`.
- OpenMLS/SQLCipher Rust tests, OPAQUE Rust tests, ARM64 и x86_64 JNI-сборки, read-only проверка VDS pinned public key, native-only guard, Kotlin unit-тесты и Android source compilation завершились успешно.
- Run завершился ошибкой только на подготовке Android emulator: `avdmanager` не распознал переданное action значение `Pixel_2` (`No device found matching --device Pixel_2`). Эмулятор не был создан; instrumentation test не запускался. Это ошибка идентификатора CI AVD profile, а не провал OpenMLS/AndroidKeyStore теста.
- В workflow исправлен идентификатор профиля на регистрозависимый `pixel_2`. Следующий push запускает повторную проверку; Stage 10 остаётся открытым до успешного выполнения самого instrumentation test и отдельной проверки на Galaxy S24 FE с временным тестовым scope.
- Не собирались пользовательский/release APK, не использовались live identity и существующие AndroidKeyStore aliases, не выполнялись публикации KeyPackage. Web/PWA/desktop, VDS/server/API/database/production и `main` не изменялись.


## Повторный CI после исправления Android emulator profile — 16 декабря 2026

- Branch code/documentation head at run start: `884fdb58316c5c8fc7d70cc26e79cb8290089375`.
- Run: `49777736000`, job: `153352652699`.
- На момент текущей записи успешно завершились: Android SDK/NDK и Rust toolchain setup; OpenMLS/SQLCipher dependency tests; OPAQUE Rust tests; Android ARM64 JNI compilation.
- Выполняется сборка x86_64 JNI-библиотек для disposable emulator. Сам инструментальный AndroidKeyStore test пока не запускался.
- Не делать вывод о закрытии Stage 10 до успешного результата instrumentation test и последующей отдельной проверки на Galaxy S24 FE с новым временным test scope.
- Текущий коммит обновляет только документацию. Рабочий Android-код, Web/PWA/desktop, VDS/server/API/database/production, live account/identity/aliases и `main` не затронуты. Release APK не собирался.


## Functional increment — atomic Welcome join and ACK recovery — 16 Dec 2026

- Added \`join_group_from_welcome_and_stage_ack\` using the existing SQLCipher transaction provider. OpenMLS joined-group persistence, immutable conversation/group mapping and the Welcome delivery ACK marker are committed or rolled back together.
- Added durable \`sky_mls_welcome_deliveries\` state with digest, group ID and acknowledged flag. Pending ACKs recover after process restart. Acknowledged rows are retained as replay markers so a repeated poll page cannot try to join the same group twice.
- Added Rust storage helpers and test coverage for initial join, durable mapping, ACK retry, acknowledged replay and subsequent application-message decrypt.
- Added JNI entry points and Kotlin store-manager wrappers; wired both receive-start retry and live Welcome processing to use the durable path. The old split join-then-save mapping flow is no longer used for inbound Welcome.
- New CI is required for this source increment. The previous run already passed Rust/OpenMLS, OPAQUE, ARM64 and x86_64 JNI builds, VDS read-only pin fetch, no-WebView guard and Kotlin compilation; the disposable AndroidKeyStore emulator test was running when this code increment was started.
- No live KeyPackage publish, server/VDS/API/database/production, Web/PWA/desktop, user identity or AndroidKeyStore alias changes, main merge, or release APK.


## CI correction — Welcome delivery storage row types — 16 December 2026

- CI run `49779782510` failed at Rust compilation in `find_mls_welcome_delivery_on_connection`: rusqlite could not infer the owned tuple field types, producing cascading unsized `[u8]` diagnostics.
- The query closure now explicitly reads `String`, `Vec<u8>` and `i64`, with the result typed as `Option<(String, Vec<u8>, i64)>`. Serialized GroupId comparison now uses `.as_slice()`.
- Cleaned duplicated adjacent documentation comments introduced by the previous insertion.
- This is a narrow compile correction; no transport, backend or user data changes. A fresh CI run must pass before the Welcome recovery code is considered verified.


## JNI compile correction — 16 декабря 2026

- CI run 49780385950 на коммите dcf08688f2ff2549fcabaf8a88e2809bba8c72d3 завершился ошибкой на этапе Rust/OpenMLS: при вставке нового JNI-обработчика в jni_bridge.rs рядом с #[no_mangle] продублировалась часть объявления markPendingMlsValidationValidated. Rust остановился на синтаксической ошибке; последующие шаги CI были пропущены.
- Исправление сохранено отдельным коммитом cc8aed4d639c379a87a8ca51a689c79bd1a9531d: оставлен один атрибут #[no_mangle] и одно корректное объявление JNI-функции. Это исправление компиляции; Welcome recovery ещё не считать проверенным до нового успешного CI.
- Ни Web/PWA/desktop, VDS/server/API/database/production, main, пользовательская identity/AndroidKeyStore aliases, ни release APK не затронуты.


## Crash-safe outgoing MLS outbox — 16 декабря 2026

- Подготовлен нативный outbox в SQLCipher: conversation/client message ID, sender, timestamp, serialized MLS GroupId, MLS ciphertext и исходный plaintext хранятся вместе до подтверждения доставки.
- Новый Rust-путь `encrypt_application_message_and_stage_outbox` выполняет `MlsGroup::create_message` и вставляет outbox-строку через один `with_transactional_provider` SQLCipher transaction. Повтор с тем же message ID проверяет исходный sender/time/group/plaintext и возвращает ранее созданный ciphertext, не продвигая ratchet повторно.
- Для сохранения порядка разрешён только один не подтверждённый отправленный MLS-пакет на conversation. Пока старый пакет не принят сервером, следующий пакет не шифруется; это защищает ratchet от параллельной отправки в неправильном порядке.
- После ответа VDS об успешном приёме completion одной SQLCipher-транзакцией сохраняет plaintext в историю и удаляет outbox row. Если процесс закрывается раньше, retry повторяет тот же ciphertext с тем же `Idempotency-Key`; серверная часть не менялась.
- Kotlin receive/send path восстанавливает очередь перед опросом и перед шифрованием нового текста. Транспорт получает только MLS ciphertext; decoder SKYO1 проверяет длины, UUID, UTF-8 и очищает временные буферы.
- Добавлен Rust roundtrip/retry/completion test и Kotlin SKYO1 decoder test.
- Retry frame SKYO1 теперь содержит только `clientMessageId` и opaque ciphertext. Plaintext и group ID не отправляются в Kotlin retry frame и остаются внутри SQLCipher до атомарного переноса в историю.
- Весь outbox source-блок сохранён атомарным коммитом `8f32b3c17736c730a9bfee7492436154cd0993f2` в native Android-ветке.
- Полный CI для этого коммита — run `49786025094` — запущен. Предыдущий run `49783156211` отменён новым коммитом до получения результата AndroidKeyStore emulator test; Stage 10 пока не закрыт.
- В run `49786025094` уже прошли Rust/OpenMLS/SQLCipher tests и OPAQUE Rust + ARM64 JNI build. Сейчас выполняется x86_64 JNI build; Kotlin/AndroidKeyStore этапы ещё впереди.
- После успешного CI всё ещё нужна физическая проверка Galaxy S24 FE.
- Ни Web/PWA/desktop, VDS/server/API/schema/production, `main`, live KeyPackage publish, существующая пользовательская identity/AndroidKeyStore aliases и release APK не затрагиваются. APK остаётся этапом 23.


## Android emulator 37.3.10 CI startup correction — 17 December 2026

- Native run `49786025094` checked code HEAD `8f32b3c17736c730a9bfee7492436154cd0993f2`. Rust/OpenMLS + SQLCipher tests, OPAQUE Rust tests, ARM64 and x86_64 JNI builds, read-only VDS OPAQUE pin retrieval, native-only WebView/Capacitor guard, Kotlin compatibility tests and Android source compilation all passed.
- The only failed step was emulator startup, before the instrumentation test ran. The action detected no accessible KVM device and appended `-accel off`; Android Emulator `37.3.10.0` exited with `Software CPU emulation (-accel off) is not supported`. ADB never saw `emulator-5554`; this is not a failed AndroidKeyStore/OpenMLS assertion.
- Added a workflow pre-step that enables `/dev/kvm` permissions when the device is present. If KVM is unavailable, it explicitly exports `ANDROID_I_WANT_MY_TCG=yes`, which is required by Emulator 37.3+ for software TCG startup.
- Stage 10 remains open until the disposable AndroidKeyStore instrumentation test actually runs and passes. A separate Galaxy S24 FE test with a new temporary device scope is still required. No live KeyPackage publish and no user identity/alias is touched.
- This correction changes only native Android CI and its work log. No Web/PWA/desktop, VDS/server/API/database, DNS, production, `main`, user data or release APK changes. APK remains stage 23.


## Telegram-style Cloud Chat conversion — 17 December 2026

Owner direction: simplify ordinary SKY messages to account-scoped Cloud Chats. The server may decrypt messages for device synchronization; this must not be described as end-to-end encryption.

Native implementation commits in native/android-kotlin-foundation-2026-12-14:
- d86a54f0ff5b43d2d6c556b3b70e0526bc5feaa9 — added SkyCloudMessageCrypto using Android/JCA RSA-OAEP with SHA-256/MGF1-SHA256 and AES-256-GCM. Added tests for VDS-compatible decryption, AAD binding, invalid context/key IDs and maximum Unicode message size.
- 854278d371c70ccf56249ffda0354a9cb7c47dd5 — added native HTTPS repository methods for cloud-message config, history, send and read receipts. API requests carry only the opaque encrypted envelope.
- 3e0bc16a3a5071f8d74a295d1690a0d8609f2002 — switched the native conversation screen from MLS send/receive handshakes to the cloud-message API for direct and existing group conversations. The UI explains that the VDS decrypts messages for synchronization and Cloud Chats are not E2EE.
- caabd42437e0ca5fa4c62474be256d6cead83d9a — added a read-only check for an existing legacy SQLCipher store. It does not create a directory/database, derive storage keys, or access AndroidKeyStore aliases.
- 2df3600ff24e1edf985d0f7ead6848fbdfbb6c90 — added a local read-only history accessor; no network, ratchet changes or database writes.
- 5da04db2fd88c64daffec2e17a55b0acae5139bc — merged authenticated local legacy history into the cloud conversation view, de-duplicating by client message ID and preserving chronological order.
- ca3b0f83e5b38c09b741da288ca9887eae257039 — removed the user-facing MLS storage setup control from normal privacy settings; the old store and keys remain untouched.

Validation state:
- Native compile workflow run 50021998578 for a preceding source increment was cancelled by subsequent small commits before reaching Kotlin compilation. A fresh workflow for the current HEAD is required; do not mark the new cloud implementation CI-verified until it completes successfully.
- No APK was packaged or signed, no app was installed or updated on the phone, no user account was used to send a live message, no AndroidKeyStore alias or SQLCipher file was deleted/rewritten, and no server/VDS/database/schema/production change was made from this native branch.
- The backend/cloud API was separately deployed on the VDS from feature/vds-node-migration; backend validation included three-user direct/group browser E2E. Native Android still needs CI, a device smoke test on Samsung Galaxy S24 FE, and an in-place upgrade/data-preservation check.
- Known limitation: legacy server-side MLS ciphertext that is not present in the phone's local SQLCipher history remains stored but cannot be decrypted by the cloud-message server. It is rendered as an archived/legacy entry rather than deleted. Group creation/member-management UI, native live-event refresh, calls, and final APK remain incomplete.
- APK remains Stage 23 and must not be packaged before device/upgrade validation.


## Native Cloud Chats compile correction — 17 December 2026

- Native validation run 50022587951 checked HEAD 9db0e4b9f6586c4d8dac0445f2df40f45ceafd06. Rust/OpenMLS/SQLCipher and OPAQUE tests, ARM64/x86_64 JNI builds, VDS pinned OPAQUE key read, no-WebView/Capacitor guard all passed.
- Kotlin compilation failed only because MainActivity.openConversation referenced accountPublicId twice without capturing it from the current signed-in account. The same account ID is already correctly captured in sendCloudMessage.
- Fixed by snapshotting account?.id at the start of openConversation and returning a session-expired message when no authenticated account exists. The immutable snapshot is used for read-only legacy SQLCipher history lookup and sender identity comparison; no legacy store creation, migration, key access or writes are introduced.
- Source fix commit follows this record. A fresh exact-HEAD Android native CI run is required; do not describe the cloud implementation as compile-verified until it completes.
- Native Cloud Chats remain AES-256-GCM per-message with RSA-OAEP/SHA-256 key wrapping to the VDS public key plus HTTPS. The VDS can decrypt for account history synchronization; this is not E2EE. Existing MLS/SQLCipher history and AndroidKeyStore identity are preserved.
- No Web/PWA/desktop, VDS/backend/API/schema, PostgreSQL, DNS, production, main branch, live account, app signature/applicationId, installed app or release APK was changed.


## Android JVM JSON test-runtime correction — 17 December 2026

- Native validation run 50144608408 checked exact HEAD 23d8535c31dd790e0cb0d7e305df8fdd608ab4eb.
- Passed: OpenMLS/SQLCipher Rust tests (26), OPAQUE Rust tests (3), ARM64 and x86_64 JNI builds, read-only verified VDS OPAQUE pin retrieval, and the explicit native-only guard confirming no Capacitor, WebView or web assets are packaged.
- The only failing step was :app:testDebugUnitTest. Four SkyCloudMessageCryptoTest cases called JSONObject.put(), but the host-side Android org.json classes are SDK stubs and throw an unmocked-method RuntimeException. This was a test-runtime dependency problem, not an Android source compile or cryptographic interoperability failure.
- Added testImplementation org.json:json:20261213 only to the JVM test classpath. The Android runtime continues using the platform org.json implementation; no JSON library is added to the production APK.
- Maven Central identifies org.json:json 20261213 as the current reference implementation; its published license is Public Domain. Source: https://central.sonatype.com/artifact/org.json/json.
- Fresh native CI on the exact new HEAD is required. No APK, no device installation, no account/SQLCipher/Keystore mutation, no server/VDS/API/schema/database/production, no Web/PWA, and no main-branch change.

## Native home actions — direct search and new chat — 18 December 2026

- Replaced the two non-functional home header Toast actions with real native behavior: search opens the existing SKY ID profile lookup; the plus action validates a public SKY ID, opens the direct conversation through the existing authenticated VDS API, refreshes the conversation list, and opens the chat screen.
- No backend or database changes. The path reuses SkyNativeMessagingRepository.openDirectConversation and /api/v1/conversations.
- Exact source commit follows; current WebRTC/Stories/Groups/FCM changes are preserved. Native CI must validate the exact commit before it is treated as compile-verified.
## Native live conversation refresh — 18 December 2026

- Reused the already-authenticated native WebSocket used for VDS call signaling to receive the server's small live invalidation events: message.created, conversation.changed, receipt.updated and stories.changed.
- Call signaling events continue to be handled by the WebRTC manager; message/story event frames contain no message text and trigger normal authenticated HTTPS API refreshes.
- The current open conversation refresh preserves the user's unsent draft and merges read-only legacy local SQLCipher history. Conversation list and story feed now reconcile after VDS events.
- No second socket, new API, backend, database, or schema change.
## Native live reconnect reconciliation — 18 December 2026

- WebSocket onOpen now notifies MainActivity for both initial connect and reconnect. The app reloads conversations and stories, refreshes contacts/bots when those tabs are active, and reloads the currently open conversation without clearing its draft.
- This reconciles missed invalidation events after network loss. It does not duplicate WebSocket connections or send message content over the socket.
## Native profile avatar — 18 December 2026

- Added a native profile repository for the existing authenticated VDS contract: GET /api/v1/contacts/me, GET /api/v1/contacts/avatar, PUT /api/v1/contacts/avatar, DELETE /api/v1/contacts/avatar.
- Account settings now display the real account name and SKY ID, load the current JPEG avatar, show a camera badge, allow image selection and bounded JPEG re-encoding (max 256 KiB), upload, refresh and delete.
- No display-name edit API is present in the existing contract, so the client does not pretend the name is editable. No server/API/database changes were made.

## Native Cloud Chats and feature completion checkpoint — 18 December 2026

- Owner direction is to use Telegram-style account-scoped Cloud Chats for ordinary conversations, not MLS device-to-device handshakes. The Android conversation screen uses the existing VDS cloud-message API with per-message AES-256-GCM envelopes, RSA-OAEP/SHA-256 key wrapping and HTTPS. The VDS can decrypt for account history synchronization; do not describe this as E2EE or Secret Chats.
- No new MLS group, KeyPackage, Welcome or Commit operation is part of the ordinary chat path. Existing Android SQLCipher history and Keystore identity remain preserved. Only an already-existing local legacy history store is opened read-only and merged into the conversation; no store/key reset or migration is performed.
- Removed the unused `initializeMlsStore()` path and its state from MainActivity in commit `ad42cf74e20509a2b3a81084976ba48a5752c9d5`. The read-only `loadExistingLocalHistory` path remains.
- Fixed current Kotlin compilation errors in commit `7bc10d311193bf356cdf52054f41c7162c50aca8`: declared the story media picker request code, corrected five EditText single-line property assignments, and added the JSONObject import. The preceding CI run `50240716616` failed on exactly these missing symbols at the avatar/stories integration change; no backend or data behavior was affected.
- Updated Android CI in commit `d6499242242a97c241cc3748d45880b96e909dd1`: removed MLS ciphersuite/KeyPackage emulator validation from the ordinary Cloud Chat CI path. It still compiles the native legacy-history JNI library so existing on-device history can remain readable; it compiles and tests the Kotlin cloud-chat application. No release APK is produced by this workflow.
- Native feature source already includes: direct and group Cloud Chats; group creation/invites/member/admin/removal UI; stories (text/photo/video, 24-hour expiry, encrypted upload, view/reactions/viewers/delete); BotFather and personal/public bot catalog; FCM token registration and generic notification/tap routing; native WebRTC call UI and live VDS event refresh; native profile avatar controls.
- Current Gradle release identity is `com.sky.messenger.app`, `versionName=2.0.4`, `versionCode=204`; debug builds use the isolated `.icetest4` suffix. This is the repository configuration, not proof of the version installed on the owner's phone.
- Exact-source CI after the above changes and Samsung Galaxy S24 FE two-account smoke/upgrade tests are still required. No APK has been released or sent. No main merge, Web/PWA, server/API, VDS, database, DNS or production changes were made.


## Native conversation history pagination — 18 December 2026

- Added a native **«Загрузить более ранние сообщения»** action to the chat screen. It requests the next 50 Cloud Chat messages from the existing GET /api/v1/conversations/:id/messages endpoint using its exclusive `before` millisecond timestamp cursor.
- The client merges pages by `clientMessageId`, preserves chronological order, and keeps the oldest remote-message cursor separate from the legacy local history cursor. The first page continues to merge any pre-existing SQLCipher MLS history in read-only mode.
- Live message refresh and sending preserve already loaded older pages instead of replacing them with only the latest 50 messages. Empty final pages hide the pagination control; network errors preserve current content.
- Implementation commit: `8535c6d18e7f5b33958062821de91f8f66ed900b`. Native CI run `50245471592` was queued for this exact source commit at the time of this note; do not mark compile-verified until it completes successfully.
- This is a client-only change. No server/API, PostgreSQL, VDS, Web/PWA, account data, keys, or release APK was changed.


## Native group author identity and media API audit — 18 December 2026

- Group chat message headers now use the existing GET /api/v1/conversations/:conversationId/members response to show the member's display name and a `✓` marker when that member is verified. The current direct chat header uses the conversation's existing displayName/verified fields. No new server route or profile request fan-out was added.
- Member identity maps are refreshed when a group opens, when the authenticated live socket reports `conversation.changed`, after reconnect, and after native group administration updates. If the member list cannot be loaded, the chat falls back to the sender's SKY ID; message display is not blocked.
- Source commits: `93fca6f10a98e8761809fa34bb25abd3da3a7d37` (member profile wiring) and `c34f18b0de5420d70a51ec3941fe035e726792a0` (remove duplicate author label).
- Audited the existing VDS messaging contract for Stage 16. The inspected `GET/POST /api/v1/conversations/:id/messages` route supports encrypted text envelopes and history/receipts; no established attachment upload/download or voice-message API was found in the checked VDS source. Stage 16 is recorded as blocked pending an owner-approved server/API capability. No routes, database schema, VDS files or production were changed, and no placeholder attachment UI was added.
- CI for exact source commit `c34f18b0de5420d70a51ec3941fe035e726792a0` is queued as run `50245719280`; await a successful result before marking native compilation verified.


## Native privacy and call settings follow-up — 18 December 2026

- The privacy screen now links to the existing registered-device management page (list, current-device registration, and revoke flow) instead of saying the API is unavailable. It also opens a dedicated blocked-contacts page backed by the existing contacts endpoint; users can review blocked accounts and confirm an unblock action.
- Calls and video settings no longer expose a local noise-suppression toggle that did not control the audio engine. The page now describes the actual WebRTC controls and hardware echo/noise suppression requested by `JavaAudioDeviceModule` where supported by the device.
- Source commits: `ef8953adcebde2aa71dc0887b9141f2abaf44687` (privacy-to-devices navigation), `2bf191ed77ff7bec50bd60297a2e712293fb79c1` (blocked contacts screen), and `6be78ef1b0b209d60fee19e67d3a31625a043ed9` (accurate call settings).
- PIN and biometric application lock are still explicitly pending; the UI does not claim that they already work. No backend, VDS, API, database or production changes were made.
- Native CI for the latest source is queued/running; no release APK has been produced.


## Blocked-contact refresh correction — 18 December 2026

- The new blocked-contacts privacy page initially loaded contact data but the existing contact loader only re-rendered the Contacts tab. Updated its completion callback to also re-render when Settings → Privacy → Blocked contacts is open.
- Fix commit: `6eb470cf7614b73508f6c0e0122cd206a05a93f0`. Exact-source native CI run `50246148879` is queued; no successful compile claim yet.


## Native Stories and bots API verification boundary — 18 December 2026

- The Android branch contains native Stories UI/repository (text/photo/video, viewer, reactions, viewer list and delete) and BotFather/owned/public bot UI/repositories. These are client-side implementations only and must not be presented as complete server-backed features yet.
- Read-only inspection of the available VDS source branch found no Stories or bots route modules/handlers. The native clients expect `/api/v1/stories`, `/api/v1/my-bots`, `/api/v1/bots`, and `/api/v1/bot-chats` contracts. Unauthenticated public endpoint inspection was unavailable, so deployed API availability remains unverified rather than conclusively absent.
- Do not invent routes, write server changes, or replace these screens with fake success states. Stage 21 remains open until the actual deployed VDS contracts are confirmed or an owner-approved API implementation is scheduled. Web/PWA and VDS were not changed.


## Strict read-only legacy history and MLS client removal — 18 December 2026

- Audited the previous local-history path and found that it called `withStorageKey()` → `ensureReady()` and opened the SQLCipher file read/write, where `ensure_history_schema()` could create a table. That was stricter than the owner-required legacy read-only rule.
- Added a dedicated SQLite `SQLITE_OPEN_READ_ONLY` connection for `load_conversation_messages`; it verifies the existing SQLCipher storage marker and reads the history table only if already present. It does not create a missing database, table, directory or migration. Rust regression test covers both an existing database with no history table and a missing file remaining absent.
- Added `SkyNativeMlsStoreManager.loadExistingConversationMessages`, which resolves an already-existing account/device database path, restores/derives its existing storage key in memory, and calls the strict read-only native loader. It never calls `ensureReady()` or `initializeNewStore()`.
- Replaced the old Kotlin `SkyNativeMlsConversationRepository` send/receive/group/Welcome/KeyPackage implementation with a history-only compatibility adapter. The MainActivity now calls `SkyLegacyMlsHistoryRepository`; the normal app has no Kotlin MLS send, receive, direct-group setup, Welcome or KeyPackage delivery path.
- Source commits: `3376597fb16ead3a465c40fe0b72941d8ca5d481` (Rust read-only loader/test), `a5a39f55792b38b3e9275b4865feeb8edf8824b0` and `9a6e46eee09a52bb85d91acc4391a9aea5b17101` (strict existing-file/key path), `587e3d5fe51652189b693ffeee1a827489376b69` (history-only repository), and `bebed86ef110b5ece6bc4c8ebc8e84140520142a` (MainActivity uses the new adapter).
- Exact-source native CI run `50246831677` is in progress. Do not mark the Rust read-only test or Kotlin compilation passed until the run finishes successfully.
- Existing local files, identity metadata, AndroidKeyStore aliases and old history are not deleted, reset, initialized or migrated. No VDS/server/API/database, Web/PWA, main, release signing or APK changes.


## Read-only history CI gate update — 18 December 2026

- CI workflow now runs only the targeted Rust regression `read_only_history_load_does_not_create_history_schema_or_database` for the legacy reader; it no longer runs the old OpenMLS group/KeyPackage protocol test suite. It still builds the native library required to open old SQLCipher history.
- Workflow update commit: `2c2e6da268ea15f8490c5e3836e6eb2a8688f61b`. Exact-source run: `50247169179`, queued at this checkpoint. The Rust read-only test and Kotlin source compilation must both pass before this revision is marked validated.
- The Kotlin manager is now only `SkyLegacyMlsHistoryStore`; the former general MLS store manager and its initialization, signing, group, KeyPackage, send, receive and ACK methods were removed from the Android Kotlin path. Only an existing-file history reader remains.


## SKY launcher logo (selected option 6), premium navigation icons and test APK build — 18 December 2026

- Applied the owner's selected **sixth SKY logo** from the 17 December premium icon sheet: second row, first icon — white flying dove on a blue-to-purple rounded-square gradient with SKY wordmark. This is the launcher artwork; no COBA/owl artwork is included.
- Replaced six temporary Unicode symbols in native bottom navigation with consistent vector icons for Chats, Groups, Calls, Bots, Contacts and Settings. Existing theme tint and labels remain.
- Fixed the current Kotlin compile blocker in FCM registration by initializing/reusing the default Firebase app and using the public no-argument FirebaseMessaging.getInstance() API.
- Updated native CI to run JVM unit tests and assemble the isolated debug APK, then upload it as a 7-day Actions artifact. The debug application ID remains com.sky.messenger.app.icetest4 so it installs alongside and does not overwrite the production application.
- No Web/PWA/desktop, VDS/server/API/database, DNS, production application ID/signature, release signing keys, main branch or user data were changed.
- Exact-source CI must pass before sharing an APK. This debug build is for device testing, not a production release.


## Floating SKY bottom navigation capsule — 18 December 2026

- Redesigned the six-item native bottom navigation as a centered floating rounded capsule with a soft vertical gradient, subtle border and elevation shadow; the selected destination retains its own rounded highlight. Existing icon vectors, labels, click behavior and refresh routing are unchanged.
- Light and dark themes use corresponding capsule surfaces. The bottom frame keeps transparent breathing room around the floating control so the shadow remains visible.
- This is native Android View UI only. It does not change the Web/PWA navigation.
- Test build remains sourced from `native/android-kotlin-foundation-2026-12-14`, not `main`. Its debug application ID is `com.sky.messenger.app.icetest4`, with versionName `2.0.4-ice-test-4` and versionCode `204`; it installs alongside the production application and does not overwrite it.
- Firebase Cloud Messaging is retained only as the native push-delivery transport. The VDS registers device tokens and remains the source of message data; FCM payloads contain identifiers only, not message content. No VDS/server or Web app changes are made here.


## Official SKY identity in native push notifications — 18 December 2026

- Replaced the generic notification glyph with a dedicated white-on-transparent dove silhouette extracted from the owner's selected sixth SKY logo. This meets Android's monochrome small-icon requirement for the status bar and notification header.
- Added the full-color adaptive application icon as the notification large icon, so the SKY blue/purple tile and white dove are visible in the expanded notification shade.
- Added Firebase Messaging default-notification-icon metadata as a fallback for SDK-displayed notifications. The app's launcher icon itself remains the previously selected SKY logo.
- Notification content remains generic ("Новое сообщение"); FCM payloads still contain identifiers only. No message content, VDS route, server, database, Web/PWA or production settings were changed.
- Native-only source changes; CI must validate the exact commit before APK delivery.


## Original-package native Android update and persistent signing identity — 18 December 2026

- The native Android release variant uses the original application ID `com.sky.messenger.app`; the isolated `.icetest4` suffix remains debug-only and is not used for the deliverable update APK.
- Advanced `versionCode` to `1005` and `versionName` to `2.0.5`, so the update is above the previously reported installed build `1004`.
- Reconfigured native CI to build `:app:assembleRelease`, retrieve the existing `sky-release.jks` and its protected environment file from the verified VDS path `/etc/sky-messenger/android-signing/`, verify the known release certificate SHA-256 fingerprint, and sign the APK with that existing key. It refuses to generate a replacement key.
- Added post-build checks for the exact application ID, version code/name and release certificate before publishing the 30-day artifact `SKY-native-android-update-apk`.
- The original signing key and passwords are not committed to GitHub source. The VDS retrieval is read-only; there are no VDS, database, Web/PWA, production or main-branch changes.
- This change configures an in-place update build; Android upgrade/data preservation is not yet device-verified. The exact-source CI run and installation over the existing Samsung app must pass before calling the update ready.


## OPAQUE Android login DTO compatibility fix — 18 December 2026

- Diagnosed the user's login failure: the Kotlin client sends `clientLoginState`, `loginResponse`, `clientRegistrationState` and `registrationResponse` in camelCase, but the Rust JNI DTOs `FinishLoginInput` and `FinishRegistrationInput` were deserializing with Serde's default snake_case field names. JNI therefore returned `opaque_request_invalid` before OPAQUE verification.
- Added explicit `#[serde(rename_all = "camelCase")]` to both DTOs and regression tests that deserialize the exact Android JSON payload shape.
- This is Android-native client/JNI only. No server, API, VDS, database, Web/PWA, account record, or user data changes.
- Advanced the release to `2.0.6` / `versionCode 1006` so it installs over the already shared `2.0.5` build without an Android downgrade.
- Exact-source CI must pass Rust tests, Kotlin unit tests, native release build, VDS signing-key verification, package identity verification and original certificate verification before the corrected APK is shared.


## Authentication-screen toolbar and Android system-bar spacing — 18 December 2026

- Clarified the device test state: the user confirmed the installed app is still 2.0.5 / versionCode 1005. The intermediate 2.0.6 artifact had been built but its download link had not been delivered; therefore the camelCase OPAQUE DTO fix had not yet been tested on the Samsung device. Do not claim that authentication is fixed until a newer APK is installed and login is verified on-device.
- Hid the general chat header (SKY page title, contact search and plus action) whenever account == null; it is rendered only after authentication. The bottom navigation remains authenticated-only as before.
- Added native Android WindowInsets handling at the root view. Content now starts after the status-bar inset plus an additional 30dp, and respects the navigation-bar inset at the bottom. This avoids drawing the login screen under the clock, mobile signal and battery indicators on edge-to-edge Android versions.
- Kept the change confined to MainActivity.kt; no Web/PWA, server, VDS, API, database, production account data, signing key or main-branch changes.
- Advanced the next in-place release to 2.0.7 / versionCode 1007, retaining com.sky.messenger.app and the existing VDS release certificate. Exact-source CI run 50257948351 is the release gate; do not share the APK until it succeeds and its package/version/signature/artifact are verified.
