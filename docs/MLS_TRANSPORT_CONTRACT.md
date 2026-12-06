# Контракт непрозрачной доставки MLS

Дата: 6 декабря 2026 г.  
Статус: проектирование; API и D1-схема ещё не изменялись. Документ фиксирует следующий технический этап и границы безопасности.

## 1. Цель

Передавать сериализованные MLS-пакеты между участниками существующих SKY conversations через Worker, не раскрывая серверу содержимое сообщений и не добавляя второй параллельный механизм авторизации.

Worker должен оставаться транспортом и хранилищем непрозрачных байтов. Разбор TLS wire format, проверка MLS-подписей, изменение epoch и расшифровка выполняются клиентской библиотекой `ts-mls`.

## 2. Что уже существует и что нельзя смешивать

- `src/client/mls-wire.ts` кодирует/декодирует MLS wire messages через штатные codecs `ts-mls`; клиентский предел — 4 MiB.
- `src/client/mls-group-manager.ts` реализует локальные create/join/add/send/process/load операции; приватный ClientState и PrivateKeyPackage проходят через зашифрованный vault.
- `POST /api/v1/mls/credentials/validate-batch` проверяет MLS Credential против активного реестра `account_devices`.
- `src/messaging.ts` уже обслуживает контакты, conversations, ciphertext history и account-level delivery/read receipts. Его `encrypted_messages.envelope_json` — JSON-формат существующего envelope API, а не MLS TLS wire packet.
- `conversation_members` хранит членство аккаунтов; `account_devices` хранит активные device signing keys.

**Решение:** не переиспользовать `encrypted_messages` и существующий `EncryptedEnvelope` контракт для MLS. Не импортировать `ts-mls` в Worker только ради транспорта. Существующие endpoints контактов, сессий и сообщений не менять.

## 3. Предлагаемые границы API

Все endpoints требуют same-origin запроса, действующей HttpOnly session cookie и наличия D1. Любой доступ к conversation сначала проверяет `conversation_members`. Неизвестный и недоступный conversation возвращают одинаковый 404.

### 3.1 MLS KeyPackages

KeyPackage публикуется отдельно от group traffic, потому что он нужен до создания Welcome и может использоваться только один раз.

Предлагаемые операции:

- публикация KeyPackage для собственного активного `account_devices.device_uuid`;
- получение доступных KeyPackages другого участника только при наличии общего conversation;
- атомарный one-time claim: два параллельных клиента не могут получить один пакет как свободный;
- удаление/истечение неиспользованных пакетов.

Worker хранит только сериализованный public KeyPackage и технические метаданные. PrivateKeyPackage никогда не покидает клиент и остаётся в encrypted IndexedDB vault.

**Обязательное условие до реализации:** нужна проверяемая привязка опубликованного blob к зарегистрированному устройству. Предлагаемый вариант — Ed25519 attestation активного устройства над SHA-256 от точных wire bytes и package ID. Клиент-получатель дополнительно разбирает KeyPackage через `ts-mls`, сверяет leaf Credential/signature key с опубликованным устройством и допускает его в MLS только после remote AuthenticationService. Нельзя доверять отдельно переданным JSON-полям identity без проверки соответствия самому пакету.

### 3.2 MLS group deliveries

Предлагаемые маршруты:

- `POST /api/v1/conversations/{conversationId}/mls/deliveries` — сохранить один непрозрачный пакет;
- `GET /api/v1/conversations/{conversationId}/mls/deliveries?after={cursor}&limit={n}` — получить следующую страницу;
- `POST /api/v1/conversations/{conversationId}/mls/deliveries/{deliveryId}/ack` — подтвердить получение.

POST передаёт исходные бинарные wire bytes с `Content-Type: application/octet-stream`; идентификатор клиента и тип пакета передаются отдельными ограниченными заголовками. Worker не пытается JSON.parse или декодировать MLS payload. В GET возвращаются только base64url bytes, тип, ID и время создания.

Для `welcome` обязательны заголовки `X-SKY-Recipient-ID` и `X-SKY-KeyPackage-ID`. Worker проверяет, что указанный пакет принадлежит получателю, ранее был claimed текущим отправителем, а устройство-источник остаётся активным. Delivery сохраняет оба FK (`recipient_uuid`, `key_package_uuid`) и создаёт receipt только для этого аккаунта. Для `proposal`, `commit` и `application` адресат запрещён: сервер создаёт receipts всем остальным участникам беседы, исключая отправителя. Это предотвращает широковещательную отправку Welcome существующим членам MLS-группы.

Начальный whitelist типов: `proposal`, `commit`, `welcome`, `application`. KeyPackage остаётся в отдельном one-time endpoint.

Для повторной отправки используется уникальный `clientMessageId`. Повтор с тем же ID и тем же digest возвращает исходный результат; тот же ID с другим payload отклоняется как конфликт. Так retry не создаёт дубликаты и не маскирует изменение содержимого.

## 4. Предлагаемая D1-модель

Новая миграция должна быть отдельной (следующий номер — `0004`) и не менять уже применённые миграции:

- `mls_key_packages`: package ID, account/device owner, opaque BLOB, SHA-256, created/expires/claimed timestamps; foreign keys к `accounts` и `account_devices`; уникальность package ID; индекс активных неистёкших пакетов устройства.
- `mls_deliveries`: delivery ID, conversation ID, sender account, nullable recipient account and KeyPackage reference (оба обязательны только для Welcome), client message ID, тип пакета, opaque BLOB, SHA-256, created/expires timestamps; уникальность `(sender_account_uuid, client_message_id)`; индекс conversation + cursor.
- `mls_delivery_receipts`: delivery ID, account UUID, delivered/read timestamps; составной primary key и foreign keys.

Поле payload должно быть BLOB, не JSON-текстом. Сервер не сохраняет plaintext, MLS private keys, private KeyPackages или расшифрованные заголовки.

Предлагаемый транспортный предел — 256 KiB на один HTTP delivery, несмотря на более высокий 4 MiB предел локального wire codec. Это ограничение нужно закрепить константой и тестами; при необходимости увеличить его можно отдельным обоснованным изменением, не принимая произвольный большой body.

## 5. Проверки доступа и отказов

Обязательные проверки для Worker API и SQL:

1. отсутствие D1 — 503; отсутствие/истечение сессии — 401; cross-origin — 403; неподдерживаемый метод — 405;
2. отправитель, получатель и пользователь claim принадлежат соответствующему conversation;
3. неактивное/отозванное устройство не может публиковать новый KeyPackage;
4. KeyPackage доступен только участнику общего conversation и может быть атомарно claimed один раз;
5. пустой, некорректный, слишком большой payload и неизвестный тип отклоняются до записи;
6. duplicate idempotency key с тем же SHA-256 возвращает существующую запись; с другим SHA-256 получает 409;
7. курсор и page size имеют строгие пределы; нельзя получить записи другого conversation;
8. receipts можно создавать/обновлять только для своего account и доступного delivery;
9. истёкшие KeyPackages не выдаются; удаление истёкших записей не требует платного Cron (ленивая очистка при операциях плюс отдельная проверка индексов);
10. D1/SQLite migration test доказывает foreign keys, уникальность и одноразовый claim.

## 6. Ограничения текущей авторизации

Текущая cookie session привязана к account, а не криптографически к конкретному device. Поэтому первый транспортный слой должен явно оставаться account-scoped: проверять account membership в conversation и активность device при публикации KeyPackage. Не следует добавлять фиктивное поле `deviceId` и объявлять запрос device-bound без подписи запроса или другого proof-of-possession.

MLS Credential validation остаётся независимой обязательной проверкой на клиентских MLS операциях. Серверный ACL не заменяет cryptographic group membership, а валидный account session не даёт серверу права читать MLS содержимое.

## 7. Порядок реализации

1. Добавить тесты контракта/ограничений и отдельную миграцию `0004`.
2. Реализовать узкие Worker handlers для KeyPackage publish/list/claim и opaque delivery send/poll/ack.
3. Подключить маршруты в Worker без изменения старых API.
4. Добавить тесты авторизации, race/one-time claim, idempotency, body limits, expiry, revoked device и изоляции conversations.
5. Запустить `npm run check` / GitHub Actions и сохранить отдельный checkpoint.
6. Только после этого подключать client transport и двухбраузерный сценарий через реальный HTTP Worker.

## 8. Что не входит в этот этап

Не создаются D1 database/binding, Worker Secrets, production routes, Durable Objects, Cron или другие ресурсы. Не меняются `main`, production Worker, DNS, Workers Builds и существующая auth-конфигурация. Не включается отправка сообщений в PWA и не заявляется production-ready E2EE.

## Решения, требующие согласования владельца

Перед кодовой миграцией нужно подтвердить:
- лимит доставки 256 KiB и лимит выдачи страницы;
- срок хранения непрочитанных/неполученных deliveries и public KeyPackages;
- account-level fanout/polling на первом этапе (в отличие от cryptographically device-bound inbox);
- правила one-time claim и допустимое количество опубликованных KeyPackages на устройство.

До подтверждения этих решений документ не является разрешением на production configuration или создание платных ресурсов.


### Welcome poll metadata

The authenticated delivery poll response includes `keyPackageId` for Welcome
deliveries and `null` for all other packet types. This is the server-side
routing reference already bound to the targeted receipt and claimed KeyPackage.
The client rejects a Welcome without a valid UUID or a non-Welcome packet that
carries KeyPackage routing metadata. The metadata lets the receiving device
select the matching local private/public KeyPackage pair without exposing any
private key material to the Worker.
