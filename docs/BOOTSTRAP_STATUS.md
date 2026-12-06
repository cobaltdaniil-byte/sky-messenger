# SKY — статус начального технического каркаса

Дата: 6 декабря 2026 г.  
Статус: начальный Worker scaffold подготовлен; пользовательские функции не реализованы.

## Что входит в этот этап

- Cloudflare Worker на TypeScript.
- Workers Static Assets с временной русскоязычной стартовой страницей.
- GET /health — проверка доступности Worker.
- GET /api/v1/status — явный статус bootstrap с отключёнными пользовательскими функциями.
- Базовые security headers для JSON-ответов.
- Неизвестные /api/* маршруты закрыты ответом 404.
- Неподдерживаемые методы возвращают 405.
- Node.js Test Runner — модульные тесты текущего каркаса.
- GitHub Actions: проверка типов и тесты при pull request и ручном запуске.

## Что намеренно не подключено

- D1, Durable Objects, R2 и любые другие платёжно учитываемые ресурсы.
- Регистрация, пароль, телефонный номер и публичные ID.
- E2EE, MLS, OPAQUE, PSI, SFrame и управление ключами.
- WebSocket, push, звонки и обработка медиа.
- Боты и административная панель.
- Настоящее PWA и нативный Android-клиент.

Наличие тестового /health не означает, что приложение или защищённая переписка готовы.

## Конфигурация Cloudflare Workers Builds

- Repository: cobaltdaniil-byte/sky-messenger.
- Production branch: main.
- Root directory: корень репозитория (поле оставить пустым).
- Build command: оставить пустым.
- Deploy command: npx wrangler deploy.
- Preview command: пока оставить предлагаемое Cloudflare значение.
- Worker name: sky-messenger из wrangler.jsonc.

После сохранения Git-интеграции Cloudflare может запускать сборки при изменении production-ветки. Первый деплой выполняется владельцем вручную из открытой панели Cloudflare.

## Следующий этап

1. Установить зависимости и запустить npm run check.
2. Проверить Wrangler конфигурацию и локальный wrangler dev.
3. Разместить первый commit с каркасом и документами.
4. Владелец вручную запускает первый deploy из панели Cloudflare.
5. Проверить /health и стартовую страницу по workers.dev адресу.

## Бюджетная оговорка

На этом этапе не создаются базы, хранилища, Durable Objects namespaces, звонковые ресурсы, домены или платные сервисы. GitHub Actions не запускается на каждый push: workflow срабатывает на pull request и по ручному запросу.
