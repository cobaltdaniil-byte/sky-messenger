# SKY Web — план завершения веб-версии

Дата решения: 17 декабря 2026 г.
Рабочая ветка: `feature/web-bots-2026-12-17`
Опубликованный VDS checkpoint: `458825d866fbea197c2c08fd75e8296eeefdd298` (VDS run `50056832969`).

## 1. Порядок продукта

1. Полностью завершить веб-версию SKY на собственном VDS.
2. Провести полную функциональную, мобильную, эксплуатационную и security-проверку веб-версии.
3. Провести закрытое тестирование веб-версии и исправить выявленные проблемы.
4. Только после этого закончить полноценное нативное Android-приложение.

До завершения веб-этапов Android APK не является текущей задачей. Не менять `main`, не смешивать ветки и не переносить веб-изменения в Android-часть.

## 2. Утверждённая модель шифрования веб-версии

Владелец продукта уточнил 17 декабря 2026 г.: полного отказа от шифрования нет. Для веб-версии используется облачная модель, аналогичная обычным Telegram Cloud Chats, а не сложная MLS/E2EE-схема.

- HTTPS/TLS защищает транспорт между браузером и сервером.
- Браузер шифрует сообщение AES-256-GCM с отдельным случайным ключом.
- Ключ сообщения оборачивается RSA-OAEP-256 публичным ключом SKY.
- Закрытый RSA-ключ хранится только на VDS в защищённом environment-файле; он не публикуется и не попадает в браузер.
- PostgreSQL хранит зашифрованные envelope-записи, а не открытый текст сообщений.
- Сервер способен расшифровать envelope своим закрытым ключом для проверки, выдачи истории, синхронизации, поиска/обработки и доставки.
- Следовательно, это шифрование облачного типа, **не сквозное E2EE**: сервер и операторы с доступом к серверным ключам/процессу технически могут получить содержимое.
- Обычные личные и групповые облачные чаты используют единый понятный путь; добавление нового устройства не требует MLS Welcome/Commit.
- Существующие аккаунты, сессии, сообщения, резервные копии, OPAQUE-аутентификация и HTTPS сохраняются. OPAQUE входа — отдельный механизм и не удаляется вместе с MLS.
- MLS runtime/пользовательские шаги постепенно выводятся из веб-сценариев. Исторические MLS таблицы/записи не удалять и не сбрасывать: никаких destructive migrations без отдельного плана совместимости и backup.

### Уже существующая реализация в рабочей ветке

- `src/client/main.ts`: `CLOUD_MESSAGE_MODE = true`; отправка использует облачный режим и не запускает MLS invitation/Welcome flow.
- `src/cloud-message-crypto.ts`: гибридное шифрование RSA-OAEP-256 + AES-256-GCM, контекстная привязка AAD.
- `src/messaging.ts`: сервер проверяет envelope, сохраняет его в `encrypted_messages`, при чтении расшифровывает через VDS private key.
- `scripts/deploy-vds-app.sh` и `scripts/provision-vds-message-crypto.mjs`: VDS message key хранится вне репозитория и проверяется при деплое.

Не заявлять, что это E2EE. Сохранять ясное пользовательское объяснение границ доверия.

## 3. Истории — следующий крупный функциональный блок

Истории реализовать в рамках утверждённой облачной криптографии и отдельной модели доступа.

UX:
- Ряд историй на главном экране над вкладками «Общие / Группы / Боты».
- Первый элемент — «Моя история» с кнопкой добавления.
- Миниатюра последней активной истории вместо буквенного аватара.
- Голубое кольцо — непросмотренная история; серое — просмотренная.
- Полноэкранный просмотр, переход касанием/свайпом, удержание для паузы.
- Фото, видео и текстовая история; редактор, кадрирование, текст/позиция, звук и preview.
- Ответ уходит в личный чат; реакции; отключение звука; список зрителей.
- Автор может удалить историю раньше срока.
- Автоматическое истечение через 24 часа.

Аудитория первого релиза:
- принятые SKY-контакты автора;
- люди, с которыми уже существует личный диалог SKY;
- блокировка и явные исключения всегда имеют приоритет;
- общий групповой чат сам по себе не даёт доступ;
- одностороннее правило «у зрителя сохранён номер автора» отложено до отдельного безопасного contact-discovery протокола.

Данные:
- медиа и манифесты не должны храниться в открытом виде; применить облачное шифрование на существующей серверной key boundary;
- сервер проверяет доступ до выдачи истории, реакции и списка просмотров;
- не раскрывать произвольным пользователям список аудитории;
- дедупликация, лимиты размера/длительности, MIME/signature checks, rate limits;
- очистка активных данных после 24 часов и отдельная контролируемая очистка временных файлов/резервных копий согласно retention policy;
- не удалять переписки/профили/резервные копии в рамках story cleanup.

## 4. Порядок реализации

1. Утвердить API и схему хранения Stories: автор, тип контента, encrypted payload, preview/thumbnail, время создания/истечения, visibility/hidden recipients, уникальные просмотры, реакции и ответы.
2. Добавить миграцию PostgreSQL/D1-совместимого слоя без destructive изменений.
3. Добавить серверные endpoints с проверкой сессии, членства/контакта, block/exclusion и срока действия.
4. Добавить защищённую загрузку и выдачу media payload, строгую валидацию размера, сигнатуры и MIME.
5. Добавить клиентский Stories API, полосу историй, editor, viewer, replies/reactions, viewers и delete.
6. Добавить expiry cleanup (идемпотентный периодический процесс) и тесты гонок/доступа/retention.
7. Подключить Stories к VDS deploy workflow и проверить HTTPS на опубликованной версии.
8. После Stories провести полный аудит оставшихся функций, закрыть баги и критерии веб-этапов.

## 5. Критерии готовности веб-версии

- Регистрация, вход, выход, сессии и восстановление.
- Два и более независимых пользователя: личные чаты, статусы, переподключение, сохранность после перезагрузки.
- Группы: создание, управление, приглашения, участники, права, сообщения и синхронизация на разных устройствах без MLS UX.
- Контакты, профили, блокировки, privacy и avatar.
- Боты: создание/управление, Bot API, отдельная явная plaintext trust boundary.
- Stories: публикация, доступ по правилам аудитории, просмотр, реакции, ответы, просмотры, удаление и автоматическое истечение.
- Звонки, история вызовов, управление аудио/видео и реальная проверка браузер↔мобильная сеть.
- Push/live events, reconnect/offline flows, восстановление после потери сети.
- Мобильная адаптация Chrome и Safari, светлая/тёмная темы, installable PWA.
- Админ-панель, аудит действий, безопасность и эксплуатационная устойчивость.
- Полный CI, PostgreSQL migration verification, browser E2E и закрытое тестирование.

## 6. Обязательные ограничения

- Работать только в `feature/web-bots-2026-12-17` до отдельного решения о переносе.
- Веб/PWA и VDS — текущий scope; Android/нативный APK пока не трогать.
- Cloudflare не использовать для текущего VDS deployment.
- Не менять `main`, не сливать ветки.
- До DDL на VDS всегда делать и проверять PostgreSQL backup.
- Никогда не публиковать private keys, bot tokens, database credentials и auth secrets.
- Каждый существенный законченный блок фиксировать коммитом и записывать в `docs/WORK_LOG.md`.
- Не заявлять проверку или публикацию до реального зелёного CI/deploy и соответствующих smoke/E2E результатов.


## 7. Checkpoint после первой публикации Stories — 17 декабря 2026 г.

- Тестовый commit: f4b2c65b3d321a2d9c7d054fd5915a7f14630f99; VDS Node CI run 50070766871 (#783) — SUCCESS. Пройдены TypeScript, unit tests, SQLite/D1 migrations, PostgreSQL migration/invariant checks, PWA build, трёхпользовательский Chromium E2E для Stories/cloud chats/groups и mobile layout.
- VDS deployment run 50071544960 — SUCCESS; опубликованный application/deploy commit: 89ac03e39aaeb4a32017e719093fbc3aab5383ea. Подтверждён DEPLOYMENT_OK https://msg.cobaltinc.ru/ и внешний TURN_AUTHENTICATED_RELAY_TEST=passed.
- На сервере применены миграции 0037 и 0038; итоговая PostgreSQL схема содержит 38 migrations, 58 security triggers; сохранены 5 аккаунтов. До DDL создан и проверен backup /var/backups/sky-messenger/pre-migration-20261217T140725Z-89ac03e.dump (805153 bytes; SHA-256 ba0ae3f4b48c73754610eea65d4123fcc13befecc0124e982b1a9a100e3359b7).
- Автоматически подтверждены Stories: зашифрованная текстовая публикация, доступ разрешённому direct-contact, отказ исключённому пользователю, просмотр, реакция, список зрителей и досрочное удаление. TTL 24h и systemd cleanup timer включены на VDS.
- Не считать блок Stories полностью закрытым по всем UX критериям до ручной проверки photo/video на реальном Chrome/Safari и до доведения редактора: отдельные быстрые действия камера/галерея, управляемое кадрирование, позиция/размер текста поверх медиа и финальный предпросмотр. Текущая автоматическая Stories E2E покрывает текстовую публикацию; она не заменяет проверку фото/видео на телефоне.
- Следующее действие: проверить опубликованный сайт на реальном устройстве, затем закончить editor controls и медиа acceptance tests; только после этого закрывать Stories как готовую функцию. После Stories продолжить веб-этапы 18–21 и не начинать Android APK до их закрытия.


## 8. Настройки и визуальные темы — checkpoint 17 декабря 2026 г.

- Раздел настроек: «Аккаунт», «Темы», «Конфиденциальность», «Уведомления», «Данные и память», «Устройства», «Язык».
- В «Темах» доступны шесть вариантов: Светлая, Тёмная, Океан, Аметист, Закат и Графит. Значение хранится в localStorage отдельно на каждом браузере/устройстве.
- Локализация RU / EN / DE / TR / ZH покрывает навигацию, основные настройки, названия/описания тем и статусы выбора; остальные экраны локализуются отдельно.
- BotFather SKY — отдельная вкладка управления ботами с официальной галочкой. Поддерживаются создание, одноразовое получение токена и редактирование имени, username, описания и команд существующих ботов.
- Устройства показывают серверный IP, браузер, платформу, часовой пояс и пользовательское имя. Настоящее имя компьютера браузерному приложению недоступно. Геолокация не собирается автоматически: пользователь вручную нажимает кнопку и даёт разрешение.
- Активная история контакта отмечает зелёным кольцом его аватар в списке личных чатов. Отдельная кнопка «Истории» из левой навигации убрана; сама Stories-лента сохранена.
- Миграция 0039 добавляет только поля метаданных устройств; destructive/reset операций нет.
- Кодовый checkpoint: `0a7b435b595fe9b1665c96ed9e34b4ab9d1d4350`. Полный CI run `50096060188` — SUCCESS (TypeScript, PostgreSQL/миграции, PWA build, three-user E2E, mobile layout). Публикация на VDS ожидает отдельный deployment workflow с backup и `DEPLOYMENT_OK`.


### VDS publication — 17 December 2026

- Deploy workflow `50097293074` SUCCESS on `a1d04671e101f8d5e0727ec3b26e65d89e6f3672`.
- PostgreSQL backup verified before DDL: `/var/backups/sky-messenger/pre-migration-20261217T161042Z-a1d0467.dump`, 807462 bytes; SHA-256 `4f39494a8732cb53239f4f8fe80fd953e970900b114bbf3813486b11eeb1bca9`.
- PostgreSQL has 39 migrations and 5 preserved accounts; no D1 snapshot imported and no account/message reset.
- VDS app restarted; authenticated TURN relay test passed; deploy log confirms `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.




## 9. BotFather dialog and VDS publication — 17 December 2026

- BotFather in «Боты → Каталог» opens as a dedicated chat surface. Commands: `/newbot`, `/mybots`, `/help`, `/cancel`. The guided creation flow asks for the display name, unique username, optional description, and access type.
- Newly created bots default to private. Owners can explicitly select public access; public bots remain absent from the shared catalogue until an administrator publishes them. Private bots cannot be listed publicly.
- The one-time token is shown in the BotFather conversation with a copy action. Bot API chats remain separate from ordinary user chats and preserve their disclosed non-E2EE boundary.
- VDS deployment workflow `50107907745` succeeded for application commit `7f1742e0e1eadee6964e4518e2df92d7a61b0f78`. Verified PostgreSQL backup: `/var/backups/sky-messenger/pre-migration-20261217T165950Z-7f1742e.dump` (808534 bytes; SHA-256 `b51e1c42be84b685c7f6e0d4a27b9de56565b424da31fc12afa7a7a49d9acb27`). PostgreSQL schema: 40 migrations, 58 security triggers, 5 preserved accounts.
- Deploy verification: `STATIC_CACHE_POLICY_OK`, `TURN_AUTHENTICATED_RELAY_TEST=passed`, and `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.
- Full VDS Node regression workflow `50107907577` was still running when this checkpoint was written. Do not mark the complete regression suite as green until that run finishes.


## 10. Полная тёмная тема для вторичных экранов — 17 декабря 2026 г.

- В Graphite и других не-светлых палитрах согласованы цвета вкладок BotFather («Каталог», «Мои диалоги», BotFather), диалога BotFather, предупреждения об отсутствии E2EE, входящих/исходящих сообщений и поля ввода бота.
- Согласованы фон и контраст текста заголовка диалога/группы, панели участников, истории звонков, жалобы на пользователя, меню действий профиля и диалогов профиля.
- «+» и «↻» Stories сохранены. Отдельной кнопки «Обновить фон» в текущем интерфейсе нет; не удалялся существующий selector фона текста/подписи в редакторе историй.
- Тест mobile layout дополнен DOM-фикстурами и computed-style assertions для перечисленных поверхностей в dark и graphite. Фикстура отправки теперь соответствует production ID mls-message-send.
- Code/deploy commit: 71cbc68cd3882b8a1ad39aba20b03dee34244b69. VDS deployment run 50111646998 — SUCCESS; DEPLOYMENT_OK https://msg.cobaltinc.ru/, STATIC_CACHE_POLICY_OK, внешняя проверка TURN прошла. Проверены 40 PostgreSQL migrations, 58 triggers и 5 сохранённых аккаунтов; до deployment создан backup pre-migration-20261217T171729Z-71cbc68.dump (850662 bytes; SHA-256 4587d5a3b99407dfdbcff96903e3148e43e0f6ac779a7346fea2f59f3fcbf64b).
- Validation run 50111646879 на этом commit выполняется в момент записи; до завершения не отмечать полный регрессионный набор как SUCCESS.



## 10. Фирменный стиль SKY — 17 декабря 2026 г.

- Владелец подтвердил, что название продукта остаётся **SKY**; ранее предложенное KOBA не используется.
- Выбран концепт логотипа № 6 из сетки 2×5: белый силуэт голубя на насыщенном сине-фиолетовом градиенте.
- Символ основан на существующем голубе из кнопки «Отправить сообщение»; этот узнаваемый знак используется как единый фирменный элемент.
- Веб/PWA: favicon, manifest icons, экран авторизации, шапка мессенджера, боковая навигация и кнопки отправки используют обновлённый знак. Название SKY возвращено в интерфейс и все поддерживаемые локализации.
- Обновлены только веб-файлы и документация. Нативный Android-проект, серверная логика, БД, данные аккаунтов и инфраструктура не затрагиваются.
- Опубликовано на VDS 17 декабря 2026 г.: validation run 50142241349 SUCCESS (TypeScript, tests, PostgreSQL/SQLite migration checks, PWA build, three-user browser E2E and phone-width mobile regression); deployment run 50142883014 SUCCESS on commit d5073130a572ff9b920490a505ada1a054476caa. Verified URL https://msg.cobaltinc.ru/, STATIC_CACHE_POLICY_OK, TURN_AUTHENTICATED_RELAY_TEST=passed and DEPLOYMENT_OK. Protected PostgreSQL backup /var/backups/sky-messenger/pre-migration-20261217T195101Z-d5073130.dump (851133 bytes; pg_restore --list verified). Post-deploy: 40 migrations, 58 triggers, 5 preserved accounts; no account/chat reset.


## 11. Голосовые сообщения, непрочитанные и уведомления — 18 декабря 2026 г.

- В веб-версии добавлены голосовые сообщения: запись с микрофона через MediaRecorder, ограничение до 2 минут и 6 МБ, клиентское облачное шифрование аудио и сообщения, серверная проверка формата аудио, хранение только зашифрованного media envelope в строке сообщения, выдача аудио только участникам соответствующего чата и встроенный HTML audio player.
- Метаданные голосового сообщения сверяются с зашифрованным текстовым маркером и серверной записью; произвольные URL/форматы аудио не принимаются. Содержимое аудио не попадает в push/live notifications.
- Для переписок добавлен отдельный cloud endpoint непрочитанных сообщений. Теперь строки чатов показывают количество непрочитанных сообщений; общий badge на разделе «Чаты» показывает сумму сообщений, а не количество чатов с непрочитанными.
- При активном WebSocket и разрешении браузера новые сообщения показывают системное уведомление с нейтральным текстом «Новое сообщение». Клик открывает соответствующую переписку в уже открытой вкладке/окне. Это не заменяет Web Push-доставку при полностью закрытом браузере.
- В просмотрщике Stories добавлены видимые боковые стрелки; свайп влево/вправо и клавиши ←/→ сохранены.
- Миграция `0041_voice_messages.sql` только добавляет nullable metadata columns и уникальный индекс media id; существующие записи сообщений и аккаунты не переписываются.
- Ветка: `feature/web-bots-2026-12-17`. Полная проверка на commit `00b1a0051b683b5bdb9590b7f7bccedb013de48d`: TypeScript, 411 tests, PostgreSQL/SQLite migration checks, PWA build, three-user browser E2E and mobile layout — SUCCESS.
- VDS deployment run `50349319754` — SUCCESS on commit `d4a8642e66aa2f7d015156cc6922f6b84525f2c4`. PostgreSQL backup verified before DDL: `/var/backups/sky-messenger/pre-migration-20261218T172640Z-d4a8642e.dump` (830176 bytes; SHA-256 `23c08c165689e880b5b32fec2d859e874a0052ee4fec5fea30e5d0eaa6de51d5`).
- Post-deploy PostgreSQL: 41 migrations, 58 triggers and 5 preserved accounts. No account/chat reset. VDS script verified public health, API status, HTTPS, static cache policy and TURN relay: `STATIC_CACHE_POLICY_OK`, `TURN_AUTHENTICATED_RELAY_TEST=passed`, `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.
- Повторная validation job на релизном commit `d4a8642e` завершилась на внешней установке npm-зависимости `ws@8.23.4` (registry 404); функциональный commit `00b1a005` прошёл полный CI, а VDS install/build/deploy на `d4a8642e` завершились успешно.


## 12. История переписки и предпросмотр голосовых — 19 декабря 2026 г.

- История веб-чата загружается страницами по 100 сообщений. При прокрутке к верхней границе клиент запрашивает предыдущую страницу через уже существующий параметр `before`; строки объединяются без дублей.
- При добавлении старых сообщений сохраняется позиция чтения: после перерисовки прокрутка компенсирует добавленную высоту и оставляет пользователя на том же сообщении. Состояние истории сбрасывается при переключении чата и выходе из аккаунта.
- Область переписки получает ограниченную высоту и собственную вертикальную прокрутку на узких и широких экранах; добавлена браузерная проверка, что контейнер действительно прокручивается.
- Для веб-голосовых закреплён ожидаемый сценарий: одна кнопка переключает запись/остановку; остановка оставляет запись в поле сообщения в виде волны и длительности; отправка выполняется только отдельной кнопкой отправки. Отпускание/остановка записи не отправляет голосовое автоматически.
- Формат голосовых, API медиа, серверная логика, база данных, Android native и VDS не менялись.

- Итоговая проверка: [VDS Node backend validation #50464798078](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/50464798078) завершилась успешно на commit `fdf7ea4379b1e9419eebedca0485d82538658a0f`: 424/424 unit-теста, PostgreSQL, локальный и трёхпользовательский Chromium E2E, мобильный scroll-layout test. Production deploy не выполнялся.

- **Production публикация 19 декабря 2026 г.**: VDS deploy workflow `50466818334` — SUCCESS; публичный адрес `https://msg.cobaltinc.ru/`. Создан проверенный backup `pre-migration-20261219T084441Z-84134088.dump` (972834 bytes). После миграций: 41 migration, 58 triggers, 5 accounts. Node/PWA deploy и внешний TURN relay test завершились успешно (`TURN_AUTHENTICATED_RELAY_TEST=passed`, `DEPLOYMENT_OK`).  
