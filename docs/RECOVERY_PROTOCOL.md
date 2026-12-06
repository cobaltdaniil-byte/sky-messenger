# SKY — протокол восстановления ключей по recovery phrase

**Статус:** проект решения для реализации и тестирования; не объявлять реализованным до прохождения release gates.  
**Дата:** 7 декабря 2026 г.

## 1. Назначение и границы

Нужно разделять три операции:

1. **Аутентификация аккаунта** — OPAQUE по логину и паролю.
2. **Восстановление master key** — локальная расшифровка recovery envelope с помощью полной 12-словной BIP-39 фразы.
3. **Восстановление переписок и MLS-состояния** — отдельное получение и локальная расшифровка зашифрованного backup либо передача со старого доверенного устройства.

Recovery phrase не является паролем OPAQUE. Она должна позволять восстановить криптографический master key на новом устройстве без отправки фразы или производных секретов серверу. Это само по себе **не** восстанавливает сообщения, которые существуют только в IndexedDB старого устройства.

## 2. Материал ключей

### 2.1. Recovery encryption key

Сохраняется текущая совместимая схема:

- приложение генерирует случайный 256-битный account master key;
- master key шифруется в recovery envelope локально;
- KDF: BIP-39 mnemonic-to-seed с валидацией всех 12 слов и checksum, затем HKDF-SHA-256 с отдельной purpose label;
- конверт: AES-256-GCM, случайные salt и nonce, 128-bit authentication tag и versioned AAD;
- сервер получает и хранит только непрозрачный ciphertext envelope.

При восстановлении клиент проверяет всю фразу, локально выводит recovery key и расшифровывает envelope. Полученный master key импортируется как non-extractable CryptoKey; plaintext seed и промежуточные Uint8Array очищаются best effort через fill(0).

### 2.2. Recovery authentication key

Чтобы сервер мог проверить право на recovery без знания самой фразы:

- из BIP-39 seed локально выводится отдельный Ed25519 signing seed через HKDF-SHA-256;
- HKDF имеет независимые, фиксированные versioned salt/info labels, отличные от labels recovery encryption;
- из signing seed вычисляется Ed25519 public key;
- только public key сохраняется в аккаунте в отдельном поле `recovery_public_key`;
- private signing seed никогда не отправляется и не хранится на сервере; создаётся на время подписания challenge и очищается после операции.

Использовать проверенную реализацию Ed25519 с зафиксированной версией зависимости и asynchronous WebCrypto-compatible API. Запрещены самодельная реализация Ed25519, повторное использование ключа MLS-устройства и использование master key напрямую как signing key. Точные версии и test vectors фиксируются в отдельном implementation commit.

## 3. Регистрация и совместимость аккаунтов

Новая регистрация должна передать в `registration/finish` дополнительный публичный `recovery_public_key`, рассчитанный клиентом из уже введённой recovery phrase. Полная фраза, BIP-39 seed и private signing seed в DTO отсутствуют.

Новая D1 migration добавляет nullable `accounts.recovery_public_key` с проверкой формата публичного ключа. NULL допускается только для совместимости с аккаунтами, созданными до этой миграции; это не означает, что recovery включено для них.

Для старого аккаунта требуется отдельное enrollment-действие после свежего OPAQUE login:

1. Клиент получает только существующий ciphertext recovery envelope в рамках аутентифицированной сессии.
2. Пользователь вводит полную recovery phrase локально.
3. Клиент валидирует BIP-39 и расшифровывает recovery envelope; если AEAD authentication не проходит, enrollment запрещён.
4. Клиент вычисляет recovery public key и отправляет только его в same-origin authenticated endpoint.
5. Сервер устанавливает ключ только если поле пока NULL. Замена уже установленного ключа требует отдельного flow rotation с подтверждением прежним recovery key.

Сервер не пытается определить правильность фразы по её содержимому. Проверка корректности выполняется локальной успешной AEAD-расшифровкой до отправки публичного ключа.

## 4. Recovery challenge protocol

Предлагаются два маршрута:

- `POST /api/v1/auth/recovery/start` с нормализованным логином;
- `POST /api/v1/auth/recovery/finish` с challenge ID и Ed25519 signature.

### 4.1. Start

1. Проверить `AUTH_ENABLED`, D1, OPAQUE/auth environment, same-origin и rate limit.
2. Нормализовать логин и вычислить тот же HMAC login index, который применяется в OPAQUE login.
3. Создать случайные 32-byte challenge ID и 32-byte nonce; вернуть их в base64url одинакового формата.
4. Сохранить только hash challenge ID, привязку к account UUID (или dummy UUID), nonce, dummy flag, created_at и короткий expires_at (целевой TTL — 5 минут).
5. Для неизвестного логина и аккаунта без recovery public key вернуть тот же response shape и status, что для существующего аккаунта. Не раскрывать наличие аккаунта на start.

Challenge одноразовый. Пара `recovery-start` / `recovery-finish` имеет отдельные rate-limit action keys; исходный IP не хранится.

### 4.2. Клиентская подпись

Клиент локально проверяет все 12 слов и checksum, выводит recovery signing seed и подписывает каноническое сообщение UTF-8:

`SKY-MESSENGER|RECOVERY-AUTH|v1|<challengeId>|<nonce>`

Порядок, регистр, разделители и кодировка фиксируются тест-векторами. Challenge ID и nonce — base64url без padding. В запросе finish отправляются только challenge ID и 64-byte Ed25519 signature в base64url; ни mnemonic, ни BIP-39 seed, ни signing seed, ни master key не передаются.

### 4.3. Finish

1. Проверить origin, формат challenge ID/signature, rate limit, срок действия и наличие challenge.
2. Получить recovery public key только из D1 аккаунта, к которому привязан challenge. Клиент не может выбрать аккаунт или публичный ключ в finish-запросе.
3. Проверить Ed25519 signature над точным каноническим сообщением.
4. Для dummy challenge, NULL public key, неправильной подписи, истёкшего или уже использованного challenge вернуть единый общий ответ `401 invalid_credentials`; не раскрывать, какой именно случай произошёл.
5. При успешной подписи атомарно погасить challenge и создать новую случайную 256-bit session. Session хранится только как SHA-256 hash; cookie остаётся Secure, HttpOnly, SameSite=Strict.
6. После commit проверить факт создания конкретной пары account UUID + session token hash readback-запросом, не полагаться на `meta.changes` внутри D1 batch.
7. Вернуть публичные поля аккаунта и только ciphertext `recovery_key_envelope` + `private_profile_envelope`. Открытые ключи, phrase и plaintext профиля не возвращать.

Одновременный повтор/Replay не должен создавать вторую сессию. Challenge consumption и session creation должны быть условно связаны с той же ещё действующей записью challenge внутри транзакции.

## 5. Клиентское завершение восстановления

После успешного recovery finish:

1. Локально расшифровать recovery envelope и импортировать non-extractable account master key.
2. Локально расшифровать private profile envelope.
3. Создать новую локальную signing identity устройства, обернуть приватный ключ master key в device-signing-key envelope и сохранить через существующий IndexedDB vault.
4. Зарегистрировать новую device identity в Worker API через существующий signed device-registration challenge.
5. Повторно создать MLS client manager для нового device identity.
6. Очистить recovery phrase, BIP-39 seed, Ed25519 seed, подпись, промежуточные raw bytes и поля формы после завершения или отмены.

Старую device identity нельзя объявлять восстановленной: приватный signing key прежнего устройства отсутствует. Новый device ID должен быть новым; UI должен сообщить, что список устройств надо проверить, а потерянное устройство отозвать.

## 6. Что эта операция не восстанавливает

Текущая recovery phrase защищает master key и приватный профиль. Пока не существует проверенного encrypted backup MLS state/history, новый клиент **не получает автоматически**:

- старые MLS group state, epochs, ratchet/private protocol state;
- локальную историю сообщений из IndexedDB старого устройства;
- локально сохранённые вложения и медиаданные;
- приватный signing key старого устройства.

Для этих данных нужен отдельный encrypted backup format и storage lifecycle (например, versioned ciphertext objects в R2) либо transfer с доверенного старого устройства через аутентифицированный зашифрованный канал. Backup должен быть привязан к account UUID, purpose, version и record ID; сервер хранит только ciphertext. Отдельно проверяются backup creation, retrieval, tamper rejection, restore на чистом профиле, rollback/replay и удаление. Нельзя называть account recovery восстановлением истории до прохождения этих тестов.

## 7. Обязательные тесты до включения функции

- Known account и unknown account: одинаковая форма recovery/start response.
- Неверный логин, неверная фраза, неверный checksum, неправильная подпись, повреждённый envelope.
- Подмена challenge ID, nonce, message label, account linkage и recovery public key.
- Challenge expiration, single-use, concurrent finish и replay; сессия создаётся ровно одна.
- Rate-limit start/finish и generic invalid credentials для dummy accounts.
- Проверка, что в сетевых запросах, Worker logs и D1 нет mnemonic, seed, signing private key или master key.
- Browser E2E в чистом Chromium context без прежнего IndexedDB: пользователь вводит логин и все 12 слов, возвращается тот же account ID, создаётся новая device identity, локально открывается приватный профиль.
- Отдельный тест подтверждает, что старая история не отображается, если encrypted MLS backup не создан; UI явно объясняет это.
- После этого — native Android/iPhone tests, threat model и independent security review. Не включать recovery в production до прохождения применимых release gates.
