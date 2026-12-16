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
