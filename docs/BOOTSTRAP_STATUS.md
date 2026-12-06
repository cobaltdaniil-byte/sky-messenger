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
