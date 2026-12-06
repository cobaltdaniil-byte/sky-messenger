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
- Последний проверенный commit с кодом: `f9066ccb3cb7685df0c3bf77eb870e7a8139f7ad`.
- PR #1 остаётся открытым черновиком; base — `main`; слияния не было.
- Commit `f3a8cd7` удалил `public/index.html`, а `70c20f1` удалил `public/favicon.svg`; вместо них Vite-клиент в дереве ветки не появился.
- Commit `f1c661e` восстановил эти два статических файла из `main`, чтобы Worker снова имел корректный assets directory. Это временная стартовая страница, не PWA и не экран регистрации.
- GitHub Actions run #9 (`47650292490`) для commit `439f776830353071164ed183035861de8a85d51a` завершился успешно: TypeScript, 10 тестов, D1/SQLite migration check и Wrangler dry-run.
- Предыдущий run #7 завершился ошибкой из-за отсутствующей папки `public`; эта конкретная причина устранена восстановлением каталога.
- Check `Workers Builds: sky-messenger` для commit `439f776830353071164ed183035861de8a85d51a` завершился ошибкой 6 декабря 2026 г. в 12:38:33 UTC (check run `146084939202`). В доступном GitHub check нет лога/аннотаций с причиной; до выяснения не считать Cloudflare preview/build подтверждённым. Это отдельный статус от успешного GitHub Actions run #9.
- Production `main` и его Worker не изменялись этим восстановлением; PR не слит и deployment-команда не запускалась.
- Ветка содержит серверную OPAQUE-основу, миграцию D1 и восстановленную стартовую страницу `public/`. Реального PWA-клиента, Vite-конфигурации, client-side OPAQUE public-key pinning, локального шифрования key envelopes и 12-словного восстановления в текущем дереве нет.
- Commit `f9066cc` исправил атомарное потребление login challenge: захват challenge, создание сессии и удаление challenge выполняются в одном D1 batch; повторный/просроченный challenge не создаёт вторую сессию.
- GitHub Actions run #11 (`47651105882`) завершился успешно для `f9066ccb3cb7685df0c3bf77eb870e7a8139f7ad`: TypeScript, 10 Node-тестов, SQLite-проверка одноразового challenge и Wrangler dry-run прошли.
- Wrangler dry-run прочитал 2 файла из `public`; это сборка без публикации Worker.
- Cloudflare Workers Builds для `f9066cc` завершился ошибкой (check run `146087296593`) без доступных аннотаций/лога причины. Не считать его успешным деплоем.
- D1 binding и Worker Secrets не создавались; регистрация намеренно остаётся выключенной.

### Следующий незавершённый этап

1. Разобрать причину Cloudflare Workers Builds failure отдельно от успешного GitHub Actions CI.
2. Реализовать клиентскую регистрацию/вход и согласованный PWA UI отдельными малыми коммитами, не заявляя готовность до проверки.
3. Реализовать клиентское шифрование конвертов и закрепление OPAQUE server public key; тестировать восстановление до подключения реальных пользователей.
4. Только после проверки и отдельного согласования создавать D1 binding/Secrets и включать регистрацию.
