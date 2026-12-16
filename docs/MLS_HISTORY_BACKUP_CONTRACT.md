# SKY — контракт зашифрованного восстановления истории и MLS-устройств

**Дата:** 7 декабря 2026 г.  
**Статус:** проектный контракт для следующего этапа. API, D1 schema и production resources ещё не изменялись.

## 1. Цель и важное разделение

После phrase-based account recovery новый браузер получает тот же account master key, но не получает старую IndexedDB. Это не означает, что можно безопасно скопировать на новый браузер весь старый MLS ClientState.

Нужно разделить два класса данных:

1. **Архив истории** — локально сохранённые расшифрованные сообщения и их минимальные метаданные. Они уже зашифрованы account master key в локальном vault и могут быть восстановлены на другом устройстве после проверки recovery phrase.
2. **Активное MLS device state** — ClientState/ratchets/epoch secrets, device signing identity, private KeyPackages, незавершённые Commit/Welcome и outbox/inbox операции. Это состояние связано с конкретной MLS device identity и порядком операций. Его нельзя безусловно импортировать на новый device ID или запускать одновременно на двух устройствах.

Phrase-only restore в первом безопасном срезе восстанавливает **исторический архив**, но не клонирует старую MLS device identity и не обещает автоматическое продолжение прежних MLS epochs. Новый device регистрируется с новой signing identity; для дальнейшего обмена он должен быть добавлен в существующие группы через проверенный MLS device-add flow. Если ни одного доверенного устройства не осталось, добавление нового участника должно быть инициировано/подтверждено собеседником или отдельным протоколом group recovery. Не подменять это копированием старого ratchet state.

## 2. Данные, включаемые в архив

В backup включать только проверенные, завершённые локальные history records, необходимые для отображения старых сообщений:

- стабильный account-scoped archive record ID;
- conversation ID и время сообщения;
- направление (inbound/outbound);
- исходные MLS application bytes и authenticated data, если они нужны для аудита/повторной локальной обработки;
- локальный статус сообщения, если он уже подтверждён transport flow;
- schema version и формат codec.

Перед экспортом клиент должен строго классифицировать запись как **history**. Нельзя экспортировать всё содержимое mls-records без фильтра: transport queue, invitation ledger, private/public KeyPackages и MLS ClientState не являются архивом истории.

Не включать в phrase-only history archive:
- MLS ClientState, epoch secrets, ratchet state;
- private KeyPackages и приватные signing keys;
- необработанные/неподтверждённые outbox packets;
- ACK-pending inbox markers и transient delivery state;
- активные invitation operations;
- session cookies, OPAQUE material, recovery phrase/seed;
- attachments/media (отдельный encrypted attachment backup protocol).

Восстановленная история должна отображаться как **архив**, а не как доказательство текущего членства в MLS-группе или возможности отправить сообщение в старую группу.

## 3. Криптографический формат

- Использовать account master key, который клиент уже восстановил из recovery envelope; не вводить парольный ключ или новый независимый secret, который сервер мог бы знать.
- Добавить отдельную purpose label и версию, например SKY|MLS-HISTORY-BACKUP|v1, независимую от client-state, transport-queue, invitation-operation и device-key purposes.
- Весь snapshot сериализовать детерминированным bounded codec с явным schema version, record count, длинами и строгой проверкой каждого поля. Не использовать произвольный JSON.parse без ограничения размера/глубины/количества записей.
- Шифровать snapshot целиком AES-256-GCM с независимыми случайными salt и nonce и AAD, привязанным к account public ID, snapshot UUID, revision, schema version и purpose. Ciphertext включает authentication tag.
- До записи на сервере клиент проверяет, что архив не содержит запрещённых record kinds, корректно round-trips локально и не превышает лимиты.
- Для manifest использовать каноническую последовательность полей. Активное устройство подписывает digest ciphertext и manifest metadata своей зарегистрированной Ed25519 device identity. Worker проверяет подпись по активному device public key на upload. Новый клиент повторно проверяет подпись по сохранённому device public key до расшифровки.
- Recovery phrase, BIP-39 seed, master key, plaintext messages и device private key никогда не входят в HTTP body, URL, headers, server logs или D1.

## 4. Bounded snapshot и chunking

Первый этап не должен требовать R2, Durable Objects, Cron или другого нового платного Cloudflare resource.

Предлагаемый начальный лимит для проверки на локальной D1:
- максимум 8 MiB на один encrypted snapshot;
- максимум 32 chunks по 256 KiB;
- один активный snapshot на аккаунт и один staging upload на аккаунт;
- строгие ограничения record count и максимального размера одного history record;
- серверная очистка незавершённых staging uploads по TTL при последующих backup operations.

Лимиты являются стартовыми guardrails, а не обещанием, что архивы с медиа помещаются в этот размер. Если лимит не подходит для реальных текстовых архивов, до расширения нужно измерить объём и проверить D1 quotas/cost. Вложения и медиа остаются отдельным этапом.

## 5. Непрозрачный Worker/D1 API

Все операции требуют same-origin, действующей HttpOnly session и проверки активной device identity proof. Сервер не получает account master key.

Предлагаемые маршруты:
- POST /api/v1/mls/history-backup/start — открыть staging upload с expected current revision, snapshot ID, schema version, count/size/chunk metadata и device signature;
- PUT /api/v1/mls/history-backup/{snapshotId}/chunks/{index} — сохранить один bounded ciphertext chunk и digest;
- POST /api/v1/mls/history-backup/{snapshotId}/finalize — проверить completeness/digests/signature/CAS и атомарно переключить active snapshot;
- GET /api/v1/mls/history-backup — получить только manifest и opaque chunk metadata для текущего active snapshot;
- GET /api/v1/mls/history-backup/{snapshotId}/chunks/{index} — скачать один ciphertext chunk;
- DELETE /api/v1/mls/history-backup/staging/{snapshotId} — отменить собственную незавершённую загрузку.

D1 хранит только opaque BLOB chunks и ограниченные routing metadata. Не добавлять backup данные в encrypted_messages или MLS delivery tables. Схема должна иметь отдельные tables/migration.

### 5.1 Upload и атомарная публикация

1. start проверяет session, активное устройство, лимиты и expected revision; создаёт staging snapshot с коротким TTL.
2. Клиент загружает chunks по индексам. Повтор того же индекса с тем же digest идемпотентен; другой digest для уже принятого индекса даёт conflict.
3. finalize проверяет наличие всех индексов, сумму байтов, каждый digest, общий ciphertext digest и подпись устройства.
4. Active manifest переключается только после полной проверки. Переключение использует compare-and-swap по expected revision. Staging chunks никогда не становятся видимым active backup частично.
5. Если CAS проигран параллельной загрузке, старый active snapshot остаётся нетронутым; staging snapshot удаляется или истекает. Клиент перечитывает active revision и не перезаписывает более новую копию молча.
6. Сохраняется только текущий active snapshot; старый snapshot удаляется после успешного переключения и проверки readback. Нельзя удалять старый active snapshot до подтверждения новой публикации.

### 5.2 Download и restore

1. После успешного phrase-based recovery клиент получает manifest и chunks только для текущего account.
2. Проверяет схему, размеры, число chunks, все per-chunk hashes и общий digest.
3. Проверяет device signature над canonical manifest. Публичный ключ берётся из ранее зарегистрированного device record, а не из неподтверждённого поля того же backup.
4. Расшифровывает snapshot локально с account master key. Любая ошибка AEAD, подписи, формата, account binding или record classification блокирует весь импорт.
5. Перед записью формирует полный валидированный набор history records; затем одной IndexedDB транзакцией импортирует его в отдельное archive namespace. Частичный restore запрещён.
6. Архив не открывает старые MLS group sessions, не восстанавливает прежние device credentials и не даёт права отправки в старые группы.

## 6. Rollback, replay и доверие

- Revision + compare-and-swap защищают от случайного конкурентного перезаписывания и stale clients при честном Worker/D1.
- Подпись устройства доказывает, что manifest был создан владельцем зарегистрированной device identity и не изменён после подписи.
- Hash chain через previousManifestHash связывает последовательные snapshots.
- **Ограничение:** подпись и hash chain сами по себе не мешают злонамеренному серверу показать новому устройству старую, но корректно подписанную версию. Новый device без локального high-water mark не может криптографически узнать, что существует более новая revision.
- Поэтому phase 1 не должен заявлять защиту от malicious-server rollback. Для сильной гарантии требуется внешний свежий checkpoint: подтверждение последней revision старым доверенным устройством, независимый transparency witness/append-only checkpoint либо заранее сохранённый recovery checkpoint. Это отдельный release gate, а не скрытая допущенная слабость.

## 7. Устройства, отзыв и group rejoin

- Upload разрешён только с активного зарегистрированного device, который подписывает manifest.
- Ранее созданный backup может быть восстановлен после отзыва потерянного устройства: подпись проверяется по историческому device public key, а отзыв запрещает только новые uploads от этого устройства.
- После phrase recovery новый browser создаёт новую device identity и не копирует старый private signing key.
- Новый device должен быть добавлен в каждую нужную MLS group как отдельный leaf через существующий проверенный KeyPackage/Commit/Welcome flow. Это действие требует доступного доверенного участника группы; если такого участника нет, нужен отдельный group-recovery protocol.
- Revoke потерянного device и group rejoin должны быть согласованы так, чтобы старое устройство больше не могло отправлять/получать новые deliveries. Нельзя отзывать старую identity до определения сценария, который сохраняет возможность добавить новый device в нужные группы.
- Backup не является заменой server-side account device registry и не должен самовольно восстанавливать revoked device как active.

## 8. Обязательные тесты

### Codec/crypto
- полный export/import round-trip на том же account master key;
- wrong master key, tampered ciphertext, tampered AAD, wrong account ID, wrong snapshot ID/revision;
- неизвестная schema version, дубли record IDs, неверные длины, oversized count/record/snapshot, truncated chunk;
- forbidden record kinds (ClientState, private KeyPackage, queue, invitation operation) не экспортируются;
- raw D1 содержит только ciphertext и разрешённые metadata; grep fixtures/logs не содержит plaintext test message, phrase, seed или private key.

### Worker/D1
- неавторизованный запрос, cross-origin, inactive/revoked device, неверная подпись;
- chunk duplicate same digest idempotent; conflicting duplicate rejected;
- missing chunk, wrong index, wrong digest, wrong total size и expired staging upload;
- concurrent finalize/CAS: только один snapshot становится active, предыдущий active остаётся доступен при проигрыше;
- active snapshot не читается до finalize; чужой account/snapshot недоступен;
- staging TTL cleanup не удаляет active backup.

### Chromium
- отправитель создаёт несколько inbound/outbound messages и завершает синхронизацию;
- backup upload завершается, затем первый browser context закрывается и его IndexedDB очищается;
- чистый browser context проходит phrase recovery, получает/проверяет/расшифровывает backup и видит прежнюю историю;
- новый device получает новую device identity; старые MLS sessions не открываются как активные и composer остаётся заблокирован до group rejoin;
- повреждённый/устаревший backup не импортируется частично; пользователь видит ясную ошибку и старый локальный архив остаётся нетронутым.

## 9. Порядок реализации

1. Зафиксировать отдельные types/codec и запрет экспортировать private MLS state/queue; добавить unit tests.
2. Добавить отдельный versioned history archive store namespace в IndexedDB с атомарным import/export и quota failure tests.
3. Добавить отдельную D1 migration и Worker staging/finalize/download endpoints, используя только локальный Worker+D1 для разработки.
4. Добавить device signature/CAS, tamper/race/expiry tests.
5. Добавить Chromium two-context backup/restore E2E; проверять новую device identity и заблокированный composer до group rejoin.
6. Только после этого рассматривать включение функции в staging/production; paid storage, R2 и production resources требуют отдельного согласования.

## 10. Не входит в этот контракт

- автоматическое восстановление старой MLS epoch/ratchet state на новой device identity;
- автоматическое возвращение потерянного устройства в существующие группы без участия доверенного участника;
- вложения, медиа, голосовые сообщения, Stories;
- обещание защиты от злонамеренного rollback до внедрения внешнего freshness checkpoint;
- создание/изменение production D1, Worker Secrets, R2, Durable Objects, Cron, DNS или deploy.

До прохождения полного local Worker+D1 и Chromium E2E этот документ остаётся проектным контрактом, а не реализованной функцией.