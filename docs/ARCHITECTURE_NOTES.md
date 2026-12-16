# Архитектурные решения SKY — начальный каркас и auth foundation

## Базовый Worker

- Cloudflare Workers, TypeScript.
- Wrangler JSONC — источник конфигурации.
- Workers Static Assets — текущая русскоязычная стартовая страница.
- GitHub Actions — типы, тесты и Worker dry-run bundle.

## OPAQUE

- Библиотека: @serenity-kit/opaque 1.1.0, MIT.
- Клиентский пароль проходит через OPAQUE; Worker не получает пароль открытым текстом.
- Сервер хранит только OPAQUE registration record.
- OPAQUE_SERVER_SETUP хранится как Cloudflare Worker Secret и не коммитится.
- OPAQUE_SERVER_PUBLIC_KEY должен быть закреплён в клиентском приложении; без pinning клиентская регистрация не включается.
- Для неизвестных логинов используется отдельная фиктивная OPAQUE registration record.
- AUTH_INDEX_SECRET отделён от OPAQUE setup и используется для HMAC-индекса логина и хеширования IP-ключей rate limit.

## D1

- Имя предлагаемой БД: sky-auth.
- Миграция: migrations/0001_auth.sql.
- В wrangler.jsonc пока нет D1 binding, потому что реальный database_id ещё не создан.
- D1 обеспечивает проверку foreign keys автоматически; миграция не пытается менять PRAGMA foreign_keys внутри транзакции.
- Worker проверяет наличие DB binding и секретов и возвращает 503, если они не настроены.

## Модель аккаунта

- account_uuid — неизменяемый внутренний UUID.
- public_id — видимый ID: первый владелец 1, остальные случайные девятизначные ID.
- login_digest — HMAC нормализованного скрытого логина; исходный логин не сохраняется.
- display_name — публичное отображаемое имя.
- opaque_registration_record — OPAQUE record, не plaintext пароль.
- password_key_envelope, recovery_key_envelope, private_profile_envelope — клиентские шифротексты.
- В схеме нет отдельного открытого столбца телефона.
- phone_source сообщает только заявленный клиентом источник, а не подтверждает владение номером.

## Ограничения

- Пока нет пользовательского PWA/Android интерфейса.
- Пока нет клиентского кода для password/recovery/private-profile envelopes.
- Вход использует cookie-сессию Secure/HttpOnly/SameSite=Strict.
- CORS не открыт; POST требует same-origin Origin при наличии заголовка.
- Сессия — 14 дней; access к ciphertext envelopes не означает расшифровку.
- Требуется проверить точную совместимость OPAQUE wasm с Cloudflare Worker dry-run и preview runtime.

## Не реализовано

D1 binding, Worker Secrets, PWA client, recovery flow, E2EE сообщений, контакты, PSI, истории, MLS, SFrame, push, звонки, боты и админ-панель.
