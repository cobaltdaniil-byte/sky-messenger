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
