# SKY — безопасное включение production-регистрации

Дата контрольной точки: 8 декабря 2026 г.

## Текущее фактическое состояние

- PWA-форма регистрации подключена к `authFlow`, клиентским OPAQUE-операциям и зашифрованным key envelopes.
- Кнопка регистрации отключается намеренно, когда клиентский OPAQUE pin отсутствует или Worker не подтверждает готовность авторизации.
- Cloudflare Preview для `feature/account-registration` успешно собирается. Его Wrangler-конфигурация содержит пустой `previews` block и `preview_urls: true`. Preview изолирован от production; он не наследует production bindings, vars или secrets.
- В активной ветке не закреплён `VITE_OPAQUE_SERVER_PUBLIC_KEY`; в проверенной конфигурации нет production D1 binding и нет `AUTH_ENABLED=true`. До настройки этих пунктов регистрация недоступна.
- Production `main` пока остаётся bootstrap Worker. PR #1 остаётся Draft и не слит.

## Обязательные ресурсы и настройки

### 1. Создать production D1

В Cloudflare Dashboard: **Storage & databases → D1 SQL database → Create database**.

Рекомендуемое имя: `sky-auth`. После создания сохранить UUID базы (`database_id`). UUID не является секретом и потребуется для `wrangler.jsonc`.

Не подключать эту базу к Preview. Для Preview, если тестирование регистрации понадобится позже, использовать отдельную тестовую D1.

### 2. Добавить production binding

В `wrangler.jsonc` корня репозитория добавить production binding:

```jsonc
{
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "sky-auth",
      "database_id": "<PRODUCTION_D1_DATABASE_ID>",
      "migrations_dir": "migrations"
    }
  ]
}
```

Сохранить остальные настройки assets/build/previews. Не заменять UUID заглушкой.

### 3. Применить все миграции к новой production D1

После подтверждения, что database ID относится именно к новой пустой production базе:

```bash
npx wrangler d1 migrations apply sky-auth --remote
npx wrangler d1 migrations list sky-auth --remote
```

В репозитории на текущей контрольной точке лежат миграции `0001_auth.sql`–`0013_mls_device_revocation_coordination.sql`. Проверить, что список показывает все 13 применёнными. Не запускать миграции на существующей базе без её идентификации и резервного плана.

### 4. Сгенерировать и сохранить отдельную пару OPAQUE-конфигурации

В корне репозитория, после `npm install`:

```bash
npm run generate:opaque-setup
npm run generate:owner-token
```

Первый скрипт печатает:
- `OPAQUE_SERVER_SETUP` — приватный долгосрочный setup сервера;
- `OPAQUE_DUMMY_REGISTRATION_RECORD` — фиктивную запись, созданную на том же setup;
- `AUTH_INDEX_SECRET` — отдельный HMAC-секрет;
- `OPAQUE_SERVER_PUBLIC_KEY` — публичный ключ, соответствующий setup.

Второй скрипт печатает случайный `OWNER_BOOTSTRAP_TOKEN`.

Сохранить секреты в надёжном менеджере паролей/защищённом хранилище. Не отправлять значения в чат, GitHub, issue или CI logs. Не менять `OPAQUE_SERVER_SETUP` и `AUTH_INDEX_SECRET` после появления реальных аккаунтов.

### 5. Добавить Worker Secrets в Production

Cloudflare Dashboard → **Workers & Pages → sky-messenger → Settings → Variables and Secrets → Add → Secret**.

Добавить четыре секрета:
- `OPAQUE_SERVER_SETUP`
- `OPAQUE_DUMMY_REGISTRATION_RECORD`
- `AUTH_INDEX_SECRET`
- `OWNER_BOOTSTRAP_TOKEN`

Значения берутся из двух локальных генераторов. Не задавать эти значения в `vars`, `VITE_*` или в Git.

### 6. Закрепить публичный OPAQUE-ключ именно на этапе Vite build

Cloudflare Dashboard → **Workers & Pages → sky-messenger → Settings → Build → Build variables and secrets**.

Для Production Build добавить обычную (не secret) переменную:
- Name: `VITE_OPAQUE_SERVER_PUBLIC_KEY`
- Value: значение `OPAQUE_SERVER_PUBLIC_KEY`, выданное тем же запуском `generate:opaque-setup`.

Это build-time переменная: Vite включает её в PWA bundle. Worker runtime secret/var не заменяет build variable. Нельзя брать ключ из HTTP-ответа Worker и считать его закреплённым.

### 7. Включить auth только после готовности всех зависимостей

После добавления binding, успешного применения 13 миграций, четырёх Worker Secrets и Production build variable задать runtime var:

- `AUTH_ENABLED=true`

Источник правды для runtime-конфигурации этого проекта — `wrangler.jsonc`; перед production сборкой этот флаг будет добавлен в top-level `vars`. Не включать его до готовности D1/секретов/pin. Даже при включённом флаге сервер и клиент должны оставаться fail-closed, пока все проверки не пройдены.

## Правило первого владельца

- Первая регистрация выполняется только на Production URL после отдельной проверки production /status и binding.
- Первый пользователь вводит `OWNER_BOOTSTRAP_TOKEN` в поле первоначальной настройки владельца. Сервер атомарно закрепляет этот аккаунт как `role=owner`, `public_id=1`, отмечает `system_state.owner_claimed=1`.
- Следующие регистрации уже не могут получить ID 1 или роль owner и не требуют owner bootstrap token.
- Не использовать Preview для настоящего аккаунта владельца. Preview имеет отдельное состояние и, если ему понадобится регистрация, должен получить собственные тестовую D1, OPAQUE secrets, owner token и build-time pin.

## Production gate

Не сливать PR и не обновлять production Worker до выполнения всех проверок:
1. 13/13 remote D1 migrations применены к подтверждённой production D1.
2. Worker Secrets добавлены без раскрытия их значений.
3. Production Build использует публичный pin, соответствующий `OPAQUE_SERVER_SETUP`.
4. Production /api/v1/status сообщает `authenticationConfigured: true` и `features.registration: true`.
5. GitHub CI, browser registration/login E2E и Worker dry-run успешны.
6. После отдельного подтверждения выпуска PR можно слить и проверить production Worker.
7. Только после этого владелец создаёт первый production аккаунт.

Cloudflare Preview docs: https://developers.cloudflare.com/workers/previews/configuration/
Cloudflare Build variables docs: https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
Cloudflare D1 docs: https://developers.cloudflare.com/d1/get-started/
Cloudflare Secrets docs: https://developers.cloudflare.com/workers/configuration/secrets/
