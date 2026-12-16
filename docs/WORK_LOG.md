# SKY Messenger — журнал разработки

> Обязательный журнал непрерывности работы. Источник истины — GitHub, а не память чата.
> Рабочая ветка: `feature/account-registration`. Не менять `main` и production без отдельного согласования.

## Правила ведения журнала

1. Перед началом любой новой сессии сверить HEAD ветки, PR #1, последние коммиты и этот журнал.
2. Записывать каждое законченное рабочее действие: что изучено/изменено, какие файлы затронуты, проверки и их фактический результат.
3. Во время активной разработки сохранять маленький проверенный коммит не реже одного раза в минуту; не копить несохранённые изменения. Если действие длится долго, сначала сохранить промежуточный checkpoint.
4. Перед паузой, сменой задачи или при признаках нестабильного соединения немедленно записать точку остановки: точная задача, файлы, команды/тесты, результат, следующий шаг.
5. Никогда не писать «готово/сохранено/проверено» без соответствующего фактического результата GitHub/CI.
6. Не менять соседние файлы, архитектуру, конфигурацию, инфраструктуру, production или автоматизацию без объяснения влияния и согласования владельца.
7. Не записывать секреты, токены, пароли, приватные ключи, recovery phrase или содержимое личных переписок.
8. Если соединение прервалось, продолжать строго с последней подтверждённой записи и повторно сверять GitHub; не полагаться на неподтверждённую память.

> Ограничение инструмента: я не могу выполнять фоновую запись в GitHub, пока чат/соединение не выполняет работу. Поэтому «раз в минуту» означает во время активной работы — регулярные коммиты/обновления журнала не реже минуты; при обрыве последняя уже отправленная в GitHub запись остаётся точкой восстановления.

## Текущий подтверждённый checkpoint — 2026-12-07

- Репозиторий: `cobaltdaniil-byte/sky-messenger` (private).
- Рабочая ветка: `feature/account-registration`.
- PR: [#1](https://github.com/cobaltdaniil-byte/sky-messenger/pull/1), Draft, base `main`; не слит.
- Последний подтверждённый HEAD на 2026-12-07: `10054bdba53ec6b2d0fe7235890012bba4b423ed` — исправление изолированного Android Keystore POC Gradle DSL; изменён только `android-poc/app/build.gradle.kts`.
- Изменение этого checkpoint: только `docs/BOOTSTRAP_STATUS.md`.
- Ветка PR не должна сливаться в `main`; production Worker/D1, secrets/bindings, DNS и платные ресурсы не менять без отдельного согласования.
- Подтверждённые тесты на кодовом HEAD `639d0679ff92fb64c4a0734c77fd54c8af113bc0`: GitHub Actions push #563 и PR #564 — SUCCESS; 179/179 Node tests, TypeScript, D1/SQLite migration checks, Wrangler dry-run, local Worker+D1 OPAQUE/MLS E2E и Chromium PWA E2E. Clean second-browser backup E2E восстановил 3 encrypted history records в новом BrowserContext.
- Важное ограничение: этот clean-browser тест не является полным пользовательским PWA сценарием phrase recovery/login на втором устройстве. Безопасный MLS group rejoin и подключение restored archive к UI реального диалога остаются незавершёнными. Старые MLS ratchets/ClientState не переносятся.
- Ветка содержит существенную основу регистрации, recovery, device identity, MLS транспорта и encrypted history backup. Проект не готов к production.

## Текущая точка остановки / следующий шаг

1. **Единственный актуальный план — 23 этапа в `docs/ROADMAP.md`.** Пользователь подтвердил, что первоначальный Markdown из 21 этапа был исходником, а затем он отдельно поручил изменить финальную последовательность. Исправленная версия 23 этапов — окончательная и имеет приоритет над исходником.
2. Заключительная последовательность окончательно подтверждена: **18** — подготовка веб-версии; **19** — полная проверка веб-версии; **20** — проверка безопасности и надёжности веб-версии; **21** — закрытое тестирование веб-версии; **22** — создание Android APK; **23** — тестирование Android и выпуск.
3. Исходный приложенный Markdown с 21 этапом не является новой заменой плана и не должен снова использоваться для отката нумерации. Его текст отражает состояние до отдельной правки пользователя.
4. Сверять этапы ROADMAP с реальным кодом/CI и отмечать только доказанные выполненные пункты. Не считать зелёный CI подтверждением полного пользовательского этапа.
5. Продолжить этап 2/23 — архитектуру клиента: практический изолированный Android Keystore + MLS proof-of-concept, который пользователь сейчас повторно поручил выполнить. Не создавать продуктовый Android APK и не менять production. PWA recovery/archive/MLS rejoin остаются незавершёнными задачами следующих этапов; не подменять ими текущую задачу без отдельного согласования.

## Записи работы

### 2026-12-07 — восстановление после обрыва соединения

- Проверен README.md в `feature/account-registration`: он описывает текущие реализованные подсистемы, известные ограничения и release gates.
- Проверен `docs/BOOTSTRAP_STATUS.md`: в нём есть подробные checkpoint-записи; последняя запись подтверждает clean second-browser encrypted history restore E2E.
- Проверен `docs/MLS_TRANSPORT_CONTRACT.md`: зафиксированы границы opaque MLS transport и security requirements.
- Проверен commit `ccc82ad3cccdb0541fe0af3fb9bf33bb7b5d239f`: это документационный checkpoint, добавивший запись о clean second-browser restore в `docs/BOOTSTRAP_STATUS.md`.
- Найдены PR #1 и подтверждено его состояние: open, Draft, base `main`; merge не выполнялся.
- Выявлено: `docs/ROADMAP.md` и `docs/WORK_LOG.md` в рабочей ветке отсутствовали.
- Никакие исходники, production, `main`, Cloudflare ресурсы, secrets/bindings или DNS в этой сессии не менялись.
- Следующее действие: создать и проверить этот журнал в feature-ветке; затем восстановить исходный 24-этапный план без выдумывания.

- Журнал создан отдельным коммитом `ee6b05c6d40fcbc85887e3be458e682002a654dc` и повторно прочитан из GitHub; файл присутствует, единственный изменённый путь в коммите — `docs/WORK_LOG.md`. Это подтверждённое сохранение, не локальная заметка.


## Обязательное усиление журнала — требование владельца, 2026-12-07

Владелец проекта потребовал фиксировать не только итоговые checkpoint-коммиты, но и каждое фактическое рабочее действие, чтобы после обрыва соединения можно было точно восстановить ход работы. Требование принято.

### Что записывать

- Перед каждым рабочим блоком: дата/время, текущая ветка и HEAD, цель блока и точка старта.
- Перед чтением/проверкой: какой файл, документ, workflow, commit или компонент проверяется и зачем.
- После чтения/проверки: фактический результат, вывод/ошибка/неопределённость и влияние на следующий шаг.
- Перед изменением: причина, точный перечень файлов, ожидаемый эффект и возможные побочные эффекты.
- После изменения: точные пути, описание диффа, тесты/проверки, результаты и незакрытые риски.
- Для каждого GitHub/CI/Cloudflare действия: что было вызвано, к чему применялось, идентификатор результата и фактический статус. Не выполнять production-действия без отдельного разрешения.
- При неудаче: записать неудачный подход, точную причину (если установлена), что откатили/не откатили и безопасный следующий шаг. Неудачу не скрывать и не называть успехом.
- После каждого законченного небольшого действия добавлять запись в журнал. Во время активной работы создавать проверенный checkpoint-коммит не реже одного раза в минуту; если минутный коммит неуместен, сначала оставить проверенный промежуточный журнал/checkpoint, не продолжая накапливать несохранённую работу.
- Перед переключением задачи, паузой или при признаках нестабильного соединения: записать точную точку остановки, следующий конкретный шаг и состояние незакоммиченных изменений.
- После каждого изменения журнала заново прочитать его из GitHub и проверить commit SHA и перечень изменённых файлов.

### Что означает «каждое движение»

Записываются все реальные действия по проекту и все решения, влияющие на работу: просмотренные файлы/коммиты, проверки, изменения, вызовы CI/deploy-инструментов, результаты, ошибки и переход к следующему шагу. Скрытые внутренние рассуждения модели, служебная работа интерфейса и действия, которые не относятся к проекту, не являются частью журнала.

### Восстановление после любого обрыва

Нельзя продолжать «по памяти». Сначала:
1. прочитать этот журнал из рабочей ветки;
2. проверить актуальный branch HEAD и статус PR;
3. сверить последний checkpoint с фактическими GitHub Actions;
4. проверить рабочие документы и незавершённую задачу;
5. добавить запись о восстановлении с фактическими ссылками/SHAs;
6. продолжить только с последнего подтверждённого действия.

### Ограничение среды

Запись возможна только пока выполняется активная сессия и доступны инструменты GitHub. После полного обрыва я не могу писать в репозиторий в фоне. Поэтому последняя запись, которая уже была подтверждена чтением из GitHub, — точка восстановления. Запрещено утверждать, что действия после неё были сохранены.



### Исполнение требования action-by-action — 2026-12-07

- Действие 1: повторно прочитан текущий `docs/WORK_LOG.md` из ветки `feature/account-registration`; использован возвращённый Git blob SHA для безопасного последовательного обновления.
- Действие 2: добавлен раздел «Обязательное усиление журнала» с обязательными полями для проверок, изменений, ошибок, CI/deploy вызовов, восстановления после обрыва и правилами промежуточных checkpoint.
- Действие 3: GitHub вернул commit `a4e87e2faa5a7822515d4ae020c8fd861226709b` (`docs: require action-by-action project work logging`).
- Действие 4: commit был прочитан обратно через GitHub; проверено, что изменён ровно один файл — `docs/WORK_LOG.md`.
- Действие 5: файл повторно прочитан из `feature/account-registration`; подтверждено наличие нового раздела и правил журналирования. Blob SHA после записи: `f9e2628d40610a5b3fba7a2e61f27f911fa6fdb1`.
- Итог: журналирование усилено и проверено. Исходники продукта, `main`, PR state, production Worker/D1, secrets/bindings, DNS и deployment не менялись.
- Следующий шаг остаётся прежним: восстановить исходный 24-этапный план по фактическим материалам проекта; не выдумывать отсутствующие названия и статусы.


## Анти-зацикливание: реестр попыток, проверок и тупиков

Цель: не повторять в новых чатах ту же диагностику или исправление без новых данных. Хронология сама по себе недостаточна — перед новой попыткой нужно свериться с реестром.

### Обязательная карточка каждой нетривиальной задачи

Для каждой проблемы вести постоянную запись с уникальным ID и полями:

- **ID / статус:** например `SKY-RESTORE-001`; open / blocked / solved / superseded.
- **Симптом:** конкретное наблюдаемое поведение, без расплывчатого пересказа.
- **Область:** кодовые пути, тесты, окружение и затронутые компоненты.
- **Последнее подтверждённое состояние:** branch, HEAD, workflow/run IDs, файлы и логи.
- **Проверено:** точные проверки и фактические результаты.
- **Попытки исправления:** что меняли, какой diff/commit, результат; неудачные варианты сохранять как неудачные.
- **Вывод:** что доказано, что опровергнуто, что пока неизвестно.
- **Запрет повторения:** какие конкретные команды/патчи/гипотезы нельзя повторять без новой причины.
- **Следующий отличающийся шаг:** действие, которое даст новую информацию или проверит другую гипотезу.
- **Критерий завершения:** какое наблюдаемое поведение и какие тесты докажут, что проблема устранена.

### Протокол перед любой новой попыткой

1. Найти в журнале карточку той же проблемы по симптому и области, включая записи из прежних чатов.
2. Сверить актуальный HEAD и CI только если данные могли измениться или без этого нельзя безопасно продолжить. Не повторять широкую проверку проекта автоматически, если актуальный успешный результат уже привязан к тому же code SHA.
3. Прочитать результат последней попытки и список запрещённых повторов.
4. Сформулировать, чем новая попытка отличается от предыдущей и какую новую информацию она даст.
5. Если новой гипотезы или новых данных нет — не выполнять повторную попытку; вместо этого зафиксировать блокер и запросить/получить необходимые данные либо перейти к другой независимой задаче.
6. Повторять один и тот же неудачный вариант можно только при конкретном новом основании (например, изменился код, окружение или появилась новая диагностика); это основание записать до запуска.
7. После попытки добавить результат в ту же карточку, а не создавать новую задачу с чистой историей.

### Защита от бесполезного цикла

- Одинаковый симптом + одинаковая область + одинаковые входные условия + одинаковый метод = повтор, а не прогресс.
- Не считать повторное чтение README, повторный общий `npm run check` или повторное открытие PR прогрессом, если соответствующее состояние не изменилось и это не требуется для конкретной проверки.
- Не менять несколько гипотез или подсистем одновременно: иначе результат не покажет, что именно повлияло.
- После двух попыток без новой диагностической информации остановить этот путь, записать блокер и выбрать принципиально другой диагностический шаг.
- Не заявлять «исправлено» по факту прохождения старого теста, если он не воспроизводит пользовательский симптом.
- При восстановлении после обрыва сначала читать открытые карточки и их следующий шаг. Не начинать диагностику с нуля.



### Восстановление дорожной карты — исследование №1 — 2026-12-07

- Цель: найти первоначальный утверждённый список из 24 этапов и фактическое место в нём; не создавать новый план из догадок.
- Проверены документы: `docs/SKY_PRODUCT_SPEC.md` (1166 строк), `docs/SKY_TECHNICAL_ARCHITECTURE.md`, `docs/DELIVERY_STANDARD.md`, `README.md`, текущий `docs/WORK_LOG.md`.
- Подтверждено: Product Spec — источник согласованного объёма продукта; Android назван основной платформой первого релиза в старой вводной части, но более поздний раздел 27 уточняет кроссплатформенную стратегию Android+iPhone. Поэтому требуется читать более поздние решения, а не опираться на старую вводную строку.
- Подтверждено: Product Spec содержит продуктовые разделы как минимум до §28; это не тождественно пользовательской дорожной карте из 24 этапов.
- В технической архитектуре найден отдельный блок обязательных технических ворот, а также упоминания сборки Android APK в GitHub Actions; требуется изучить точный контекст.
- В Delivery Standard найдено правило: короткие технические этапы должны быть частями конечной архитектуры; каждый этап требует CI и сохранённого checkpoint. Документ также говорит, что продукт не готов, пока не выполнены обязательные требования спецификации.
- В README подтверждены незавершённые пункты: полный phrase-recovery/login journey на втором устройстве, безопасный MLS group rejoin, отображение восстановленной истории, production security review, production bindings/secrets, мониторинг/бэкапы, Android/iPhone validation, Stories, звонки, боты и администрирование.
- Heading/keyword scan НЕ обнаружил достоверного первоначального перечня «Этап 1/24 … Этап 24/24». Пока точный список не восстановлен; не подменять его самодельными 24 пунктами.
- Никакие исходники и deployment не менялись. Следующий шаг: прочитать релевантные разделы Product Spec (решения/кроссплатформенность/фактический статус реализации), Technical Architecture (APK/build/release gates) и историю checkpoint. Не запускать повторный общий npm test: к этой задаче он отношения не имеет.


- Дополнительная проверка исследования №1: поиск GitHub Code Search по точным выражениям `"Этап 24"`, `"24 этапа"`, `"24/24"`, `"APK" "дорожная карта"`, `"этап разработки"` в репозитории не вернул результатов. Поиск индексирует default branch, поэтому отсутствие результатов не доказывает, что первоначальный список никогда не существовал; но текущими данными его восстановить нельзя.
- Изученный контекст §27–28 Product Spec подтвердил: Android распространяется подписанным APK через GitHub Releases; iPhone — PWA с установкой через Safari на экран «Домой»; App Store не входит в первый этап. Конкретный стек распространения и граница iPhone PWA должны соответствовать более поздним решениям спецификации.
- Technical Architecture указывает рекомендуемый путь Android APK через Capacitor + Kotlin bridge и PWA для iPhone, но помечает UI-стек как рекомендательный/проверяемый; release CI должен собирать APK на Linux, подписывать без хранения ключа в Git, публиковать checksum и build metadata.
- Установлено, что фраза пользователя «последний этап — сборка APK» совместима с Android release gate, но точный исходный список из 24 пунктов в проверенных документах не найден.
- Запрещено выдавать новую 24-пунктовую разбивку за исходную. Следующий шаг — проверить поздний блок §28 Product Spec и фактический статус реализации §28/последние checkpoint, после чего зафиксировать отдельно: (а) что подтверждено источниками, (б) какие конкретные пункты исходной 24-этапной дорожной карты отсутствуют и требуют восстановления из прежнего чата. Текущий инженерный следующий шаг берётся из README/BOOTSTRAP_STATUS, а не из выдуманного номера этапа.


### Восстановление дорожной карты — исследование №2 — 2026-12-07

- Прочитан checkpoint `docs/BOOTSTRAP_STATUS.md` в диапазоне 1320–1355.
- Обнаружена важная историческая запись: в нём отдельно отмечены **Stage 1/23 закрыт** и **Stage 2/23** как текущая техническая архитектура/Android MLS native-key POC. Это единственное найденное пока явное нумерование этапов, но оно говорит о 23 technical stages, а не о 24; не считать автоматически исходным пользовательским планом без сверки следующих checkpoint-записей.
- В этой же записи зафиксирован конкретный gate: не подключать Capacitor/Android project/APK до доказательства native key lifecycle Ed25519 + X25519/HPKE без экспорта raw private keys. Web-first validation — обязательна до Android packaging.
- Найден следующий конкретный технический срез Stage 2: fake bridge/provider test для `mls-native-key-handles` + точный `ts-mls` PrivateKeyPackage/ClientState round-trip. Нативный Kotlin пока не писать и активный web crypto path не менять до прохождения этого теста.
- В контракте MLS history backup подтверждено: новый browser после phrase recovery получает account master key, но не старое MLS device state; безопасный rejoin требует новой device identity и штатного KeyPackage/Commit/Welcome flow. Это совпадает с README next-step, но не отменяет более свежий Stage 2 Android key gate.
- Это не дублирование прежнего просмотра: исследование выявило более свежую нумерацию Stage 1/23–2/23 и конкретный незакрытый POC вместо неопределённого общего «восстановления истории».
- Никакие source files, workflow, PR state или deployment не менялись. Следующий шаг: проверить полную хвостовую историю BOOTSTRAP_STATUS, decision record и POC contract, чтобы установить точный текущий подпункт и не повторять уже сделанные native handle codec/signature adapter работы.


### Восстановление дорожной карты — исследование №3 — 2026-12-07

- Прочитан хвост `docs/BOOTSTRAP_STATUS.md` (строки 1343–1388), то есть все последние записи Android native-key POC до конца файла.
- Подтверждено завершённое: SKYKH v1 codec/tests (`efec957...`), signature-only provider (`25e0a03...`), test API correction (`8108032...`), native device-registration integration (`f8cc0f...`), machine-readable error test correction (`7d2efd...`), TypeScript definite-assignment fix (`c98f8a...`). Эти шаги повторять нельзя без нового CI failure или изменения кода.
- Подтверждён последний описанный, но не имеющий в записи SHA шаг: cleanup fix — в `finally` стирается narrowed/definitely-assigned `activeSignatureKeyPair`, чтобы устранить оставшийся TS2454, выявленный первым native integration CI run. Нужно найти exact commit и CI result; пока не считать этот fix подтверждённым.
- Уточнён scope POC по `docs/ANDROID_MLS_KEY_HANDLE_POC.md`: только долгоживущий Ed25519 device identity key через native handle. MLS HPKE/X25519 остаётся прежним software provider с account-master-key encrypted vault. Ранее предложенную интеграцию X25519/HPKE handle считать superseded, не повторять.
- `docs/CLIENT_ARCHITECTURE_DECISION.md` фиксирует Capacitor как preferred, но conditional path; native Ed25519 Keystore proof, process/reboot persistence, device interoperability и fail-closed lifecycle — обязательные release gates. APK packaging — финальный distribution stage после web validation.
- Найдена новая цель проверки: не писать новый POC с нуля, а найти commit cleanup fix и его CI; после этого выполнить следующий незакрытый native-key proof gate из документов. Не повторять `npm run check` на неизменённом SHA.
- Source code и production не менялись в рамках исследования; изменялся только `docs/WORK_LOG.md` предыдущими журналируемыми checkpoint-ами.


### Исследование №4: CI и история native registration fix — 2026-12-07

- Прочитан diff commit `c98f8a612392c51fa6e83c39f60acf63c4e576ab`: изменён только `src/client/device-registration.ts`; это narrowing `signatureKeyPair`, fail-closed error при отсутствии ключа и использование definite-assigned `activeSignatureKeyPair` в registration/dispose path.
- GitHub Actions PR run для `c98f8a6` найден: run `47797262272`, conclusion **CANCELLED**. Push run для этого SHA не найден. Поэтому c98 нельзя считать зелёным проверенным checkpoint.
- В `docs/BOOTSTRAP_STATUS.md` далее описан отдельный finally cleanup fix, но отдельный commit SHA в строке не указан. По commit-message search `cleanup`, `native`, `device signing key` exact correction не найден; это не доказательство отсутствия коммита, поэтому следующий шаг — сравнить текущую branch ref с `c98f8a6` и получить все последующие commits/files.
- PR #1 повторно увиден открытым Draft; `main`/production не менялись. Из search result API не предоставлены PR `head_sha`, поэтому не выдавать его за подтверждённый HEAD.
- Запрет повторения: не повторять исходный `c98f8a6` PR CI run без нового SHA; он уже CANCELLED и новый диагностический результат тем же запуском не получить.


### Исследование №5: branch diff после отменённого CI — 2026-12-07

- Выполнен compare `c98f8a612392c51fa6e83c39f60acf63c4e576ab...feature/account-registration`; GitHub подтвердил branch ahead by 12 commits, behind 0.
- Суммарный diff после c98 затрагивает только три пути: `docs/BOOTSTRAP_STATUS.md` (+6), `docs/WORK_LOG.md` (новый журнал и его записи), `src/client/device-registration.ts` (+1/-1). Это указывает, что после отменённого CI в исходнике есть один точечный cleanup diff; не требуется заново проверять весь POC или переписывать provider.
- Текущая branch ref сопоставлена с известным c98 base; exact changed line ещё не проверена. Следующий шаг — сравнить только финальный блок `src/client/device-registration.ts` на base c98 и на текущей ветке, затем найти/проверить CI уже на актуальном code SHA или ближайшем соответствующем commit. Не запускать полный check, пока не установлено состояние CI на точном code commit.
- Изменений source code в этом исследовательском шаге не выполнялось; был только read-only compare. `main` и production не затрагивались.


### Исследование №6: exact cleanup diff и зелёный CI подтверждены — 2026-12-07

- Сравнены точные строки `src/client/device-registration.ts` на base `c98f8a612392c51fa6e83c39f60acf63c4e576ab` и текущей ветке `2db89f2ac92f5d79178ec687cb5ed26bf0274ae9`.
- Подтверждена ровно одна разница: в последнем `finally` cleanup expression изменён с optional `signatureKeyPair.signKey.fill(0)` на narrowed `activeSignatureKeyPair.signKey.fill(0)`. Остальные строки cleanup совпадают. Это точечная definite-assignment/zeroization правка, а не новый provider или crypto path.
- Exact commit уже найден: `e3c23f4104fafd2cbffa4b94569f0ffd79cd8f4b`. PR CI #581 / run `47797432977` для этого SHA завершился **SUCCESS**. Более поздние branch commits в этой серии меняли только журнал; кодовый результат не менялся.
- Следовательно, повторный CI на тот же source diff не нужен. #581 — точное доказательство, что cleanup fix проходит полную существующую проверку.
- Следующий engineering action: начать отдельный Kotlin AndroidKeyStore POC для долгоживущего Ed25519 device key: generate/sign/inspect/delete, account+device scoped opaque handle, alias reload after app restart, explicit KeyInfo security level. Это тестовый native primitive harness, не Capacitor product shell и не release APK. Без физического Android устройства можно доказать только build/automated test; hardware level останется незакрытым до device validation.


### Исследование №6: точечный cleanup и состояние CI — 2026-12-07

- Сравнены только строки 280–330 `src/client/device-registration.ts` на base `c98f8a6` и текущей `feature/account-registration`.
- Точный ранее недостающий cleanup fix подтверждён: в `finally` при `shouldClearKeyOnExit` теперь используется `activeSignatureKeyPair.signKey.fill(0)` вместо обращения к потенциально undefined `signatureKeyPair.signKey`. Это ровно тот cleanup fix, который описан в конце BOOTSTRAP_STATUS; не создавать второй аналогичный патч.
- Проверены `package.json` и `.github/workflows/ci.yml`: текущий web CI использует Node 22, запускает typecheck/tests/migration/Worker dry-run + local Worker+D1 and auth E2E. Capacitor/Android Gradle toolchain пока не подключены; workflow не собирает APK.
- Проверены `mls-native-key-handles.ts`, `mls-native-signature-provider.ts`, `ANDROID_MLS_KEY_HANDLE_POC.md` и архитектурное решение. Фактический POC уже ограничен долгоживущим Ed25519 device-signing handle; HPKE/X25519 остаётся неизменным стандартным ts-mls provider. Fake bridge — программная fixture, не реальный Android Keystore.
- Для текущего branch checkpoint `2db89f2...` GitHub Actions PR CI run `47799149011` найден в состоянии **in_progress**, единственный job `146560460676` (`Typecheck, tests and Worker dry-run bundle`) тоже in_progress. Combined status пока пуст; тесты не объявлять пройденными до завершения run.
- Запрет повторения: не повторять POC codec/provider/device-registration integration и не менять scope HPKE/X25519. Не добавлять Capacitor dependency/Android project/APK до прохождения web and native-key gates, как требует architecture decision.
- Следующий рабочий шаг после текущего CI: дождаться/проверить результат единственного уже запущенного run `47799149011` (не запускать повторный `npm run check`); затем зафиксировать green/red и начать только следующий незакрытый доказуемый gate. Для 24-этапной нумерации: в статусе явно записан technical Stage 1/23 complete, Stage 2/23 in progress; APK остаётся отдельным финальным этапом после web validation по architecture decision. Исходный полный список 24 названий пока не найден.


### Android Kotlin AndroidKeyStore POC — first source checkpoint — 2026-12-07

- Added a standalone Android test harness under android-poc/, intentionally separate from product android/ and Capacitor. No production Worker call, network permission, secrets, database or deployment changes.
- Added SkyDeviceSigningKeyStore.kt: Ed25519 key generation via the Android CTS-compatible AndroidKeyStore EC generator + ECGenParameterSpec("ed25519") + DIGEST_NONE; alias reload; sign/verify; account/device scoping; KeyInfo security-level reporting; delete. It has no software-key fallback.
- Added MainActivity.kt: manual buttons for generate, force-stop/reopen restore, exact SKY device-registration payload signature verification, wrong-account rejection and delete.
- Added a separate path-filtered .github/workflows/android-keystore-poc.yml build job. It uses Android SDK 36, JDK 17, Gradle 9.6.0 and assembles only the POC debug app. It does not upload or publish it. Existing web ci.yml is unchanged.
- Added android-poc/README.md with physical device procedure. The app persists only an opaque handle and public key in test-only SharedPreferences; production stores the handle in its already encrypted device record.
- Local tooling limitation: the current container has Java 21 but no gradle, ANDROID_HOME or Android SDK, so there is no local build result. The new targeted Actions run must confirm compilation. A real device must separately confirm KeyMint level and alias persistence/retrieval. No hardware proof is claimed.
- Next: inspect the single Android POC build workflow result. If it compiles, run the manual physical-device procedure and record model/Android version/KeyInfo outcome before connecting the bridge to Capacitor. Do not create or publish the product APK; web/PWA validation remains a release prerequisite.


### Branch-advance guard and Android POC CI diagnosis — 2026-12-07

- Action: prepared a multi-file checkpoint on parent `1d7db1e4eedeb42d4f44611001892bec25680f55`, but the compare-and-swap guard found that `feature/account-registration` had advanced to `f2d78c452e8fc8957f27d3162d20f0eb35631529`. The operation aborted before creating blobs/trees/commits or moving the ref. No external work was overwritten.
- Inspected the new commit `f2d78c452e8fc8957f27d3162d20f0eb35631529`: it adds an isolated `android-poc/` Kotlin AndroidKeyStore harness and a separate path-filtered Android POC workflow. It is a test harness only, not the SKY product app, not Capacitor, and not the final APK. Its existing commit already recorded this source checkpoint in WORK_LOG.
- Verified the two Actions runs attached to `f2d78c4`:
  - Web CI run `47800687427`, job `146565687831`: **SUCCESS**; 191/191 Node tests, 0 failures/cancellations/skips/todos; Worker+D1 MLS/OPAQUE E2E, clean second-browser encrypted restore (3 records), PWA clean-context recovery/device identity and Wrangler dry-run passed.
  - Android Keystore POC run `47800687521`, job `146565688278`: **FAILURE** during Gradle configuration, before Kotlin compilation.
- Exact Android failure from job log: AGP 9.5 reports that built-in Kotlin support has been available since AGP 9.0 and rejects the extra `org.jetbrains.kotlin.android` plugin. Gradle explicitly requests removing that plugin from `android-poc/app/build.gradle.kts`.
- Evidence-based correction: remove the now-redundant Kotlin plugin declaration from both `android-poc/app/build.gradle.kts` and `android-poc/build.gradle.kts`; retain AGP 9.5 and the existing Kotlin source. No Kotlin source, product PWA, `ci.yml`, MLS crypto or production resource is changed by this fix.
- Do not repeat the same failed Android build on unchanged files. A new Android run is justified only after this exact Gradle plugin change.
- Remaining external gate: after a green compile, a real Android 13–17 device must still verify alias persistence after process restart/reboot and inspect actual KeyMint security level. CI compilation alone is not hardware proof.


### Коррекция направления по требованию владельца — 2026-12-07

- Перед записью повторно прочитаны правила этого журнала: строки 6–17 (не реже минуты, проверенные checkpoint), 53–86 (action-by-action, каждое действие, CI IDs, ошибки и восстановление), 90–128 (обязательные поля и запрет повтора).
- Повторно прочитана исходная текущая точка в начале этого файла (строки 31–35): сначала восстановить исходную дорожную карту из 24 этапов; затем сверить её с реальным кодом/CI; продолжать незавершённый сценарий full PWA phrase recovery/login на новом устройстве, корректное отображение восстановленного архива и безопасный MLS group rejoin. Последний, 24-й этап — сборка и проверка устанавливаемого Android APK.
- Признано отклонение процесса: я трактовал технический native-key gate из архитектурного документа как разрешение немедленно создавать и собирать отдельный Android POC. Хотя это не продуктовый APK и POC изолирован от production, его Gradle-сборка всё равно была преждевременным Android build в рамках текущего пользовательского плана. По замечанию владельца направление остановлено.
- Не исправлять `kotlinOptions`/`jvmTarget`, не запускать повторный Gradle и не добавлять новые Android/Capacitor/APK workflow или проекты в рамках текущего этапа. Уже существующие `android-poc/` файлы не удалять без отдельного согласования; просто не продолжать это направление.
- Текущий подтверждённый HEAD перед этой записью: `82b91e5d9fe8e2b58b0531747e757d0afac3e1f9` (`fix: remove redundant Kotlin plugin from AGP 9 POC`). PR #1 остаётся **open / Draft**, base `main`; merge не выполнялся.
- Проверен Web CI на точном HEAD `82b91e5...`: run `47801170098`, job `146567329430` — **SUCCESS**. В логах: 191 tests, 191 pass, 0 fail/cancelled/skipped/todo; typecheck, migrations, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E, clean second-browser history restore (3 records) и Chromium PWA recovery/device-identity E2E завершились успешно.
- Проверен отдельный Android Keystore POC run `47801170017`, job `146567329482` — **FAILURE**. Точная причина после удаления лишнего Kotlin plugin: unresolved reference `kotlinOptions` и `jvmTarget` в `android-poc/app/build.gradle.kts:22–23`. Это подтверждает, что исправление плагина устранило предыдущую ошибку конфигурации, но POC compilation не прошёл. Повтор не запускать по указанию владельца.
- Предыдущие результаты, уже внесённые в журнал: Web CI run `47800687427` — SUCCESS 191/191; Android POC run `47800687521` — FAILURE из-за дублирующего Kotlin plugin при AGP 9.5. Оба результата не следует переисполнять без новой согласованной причины.
- Фактическая дорожная карта из 24 исходных названий пока не восстановлена; `docs/ROADMAP.md` на текущей ветке отсутствует. Ранее подготовленная попытка записи ROADMAP не была закоммичена из-за compare-and-swap обнаружившего новый HEAD. Не утверждать, что ROADMAP уже сохранена, и не выдавать придуманный список за исходный.
- Следующий разрешённый рабочий шаг: вернуться к пунктам 1–3 исходной текущей точки этого журнала — искать подтверждённый первоначальный 24-этапный план в уже имеющихся материалах; не повторять проверенные CI/тесты; после восстановления зафиксировать только доказуемые статусы. Затем продолжить PWA recovery/login → отображение архива → безопасный MLS rejoin. Android APK не трогать до финального этапа 24.
- В рамках этой коррекции исходники, Android POC, workflows, PR metadata, `main`, production Worker/D1, secrets/bindings, DNS и deployment не менялись; добавляется только эта запись журнала.


### Сохранение согласованной дорожной карты из 23 этапов — 2026-12-07

- По прямому указанию владельца полностью изучен предоставленный Markdown-документ дорожной карты (546 строк) и восстановлен контекст предыдущего согласования: финальная нумерация — **23 этапа**, не 21 и не 24.
- Согласованная заключительная последовательность: **18** — подготовка веб-версии; **19** — полная проверка веб-версии; **20** — проверка безопасности и надёжности веб-версии; **21** — закрытое тестирование веб-версии; **22** — создание Android APK; **23** — тестирование Android и выпуск.
- Создан файл `docs/ROADMAP.md` с полной нумерацией 1–23, объёмом этапов 1–17 из исходного плана и исправленной последовательностью 18–23. Включены критерии и ограничения, важные для порядка веб-проверки перед Android.
- GitHub commit: `70a798c3a36449a8c3c83e4f0eabdd605756e4e6` — `[skip ci] docs: add agreed 23-stage SKY roadmap`. Родитель: `8487d9b22f4153260ba1b3d0a4102ddcb6448f1d`. Ветка: `feature/account-registration`.
- Файл повторно прочитан из GitHub: `docs/ROADMAP.md`, blob SHA `1f41c5c32b81ad8e741811c189a22197dd4f74b1`, 378 строк. Проверено наличие этапов 18, 22 и 23 и правильный порядок: этап 21 предшествует созданию APK на этапе 22.
- **Исправление прежних записей:** все прежние формулировки журнала о «24 этапах» и «24-м финальном APK» считать ошибочными/устаревшими. Рабочая дорожная карта содержит 23 этапа; Android APK создаётся на этапе 22, тестирование Android и выпуск — этап 23. Исторические записи оставлены для аудита, но не являются актуальной инструкцией.
- Изменён только новый файл `docs/ROADMAP.md`; исходники, workflows, `main`, PR state, production Worker/D1, secrets/bindings, DNS и deployment не менялись. CI не запускался благодаря `[skip ci]` в сообщении документационного коммита.
- Следующее действие: сверить этапы ROADMAP с реальными файлами и доказательствами CI, обновляя статусы только по фактам; затем продолжить незавершённый PWA recovery/login → восстановленный архив → безопасный MLS rejoin. Не выполнять Android Gradle/APK до этапа 22.

### Окончательное подтверждение порядка дорожной карты владельцем — 2026-12-07

- Владелец повторно уточнил историю изменений: приложенный Markdown из 21 этапа — первоначальный исходник, после которого он отдельно попросил изменить заключительную часть и вынести создание APK в отдельный этап после веб-проверок. Это изменение уже было внесено в ROADMAP.
- Владелец прямо подтвердил, что актуальным остаётся ранее согласованный вариант **из 23 этапов**. Не задавать повторно вопрос о выборе между 21 и 23 этапами и не откатывать документ к исходному приложению.
- Этапы 18–21: подготовка веб-версии, полная проверка веб-версии, безопасность/надёжность веб-версии, закрытое тестирование веб-версии.
- Этап 22: создание Android APK. Этап 23: тестирование Android и выпуск.
- Повторно прочитан `docs/ROADMAP.md` из `feature/account-registration`: blob SHA `1f41c5c32b81ad8e741811c189a22197dd4f74b1`; проверено ровно 23 заголовка этапов и точное содержание этапов 18–23. В документе явно сказано, что этап 22 начинается только после этапов 18–21.
- Повторно прочитан `docs/WORK_LOG.md` до этой записи: blob SHA `bc264fac5e7fb36509319c21b6dd19f693add4dd`. Подтверждён актуальный PR #1: open, Draft, base `main`, head SHA `3d5fc85b40a04d87bc6ef9bf7dd94f558cb651c2`; не слит.
- Никакие исходники, workflows, Android POC, `main`, production Worker/D1, secrets/bindings, DNS или deployment не менялись в рамках этого уточнения.
- Следующий шаг: продолжать проект по сохранённому 23-этапному плану и точке остановки выше. Не тратить время на повторное согласование количества этапов.
### Возобновление практического Android Keystore + MLS POC по новому указанию владельца — 2026-12-07

- Владелец предоставил актуальную точку продолжения: этап 1/23 (CI) завершён; документ архитектуры клиента сохранён; следующая практическая задача — Android Keystore + MLS proof-of-concept. Требование — техническая реализация и проверка совместимости, а не новый документ/бесконечный мониторинг GitHub.
- Это новое прямое указание возобновляет ранее приостановленный изолированный POC. Оно не разрешает создавать продуктовый APK, Capacitor product shell, менять production или main. Этапы 18–21 веб-проверки и этапы 22–23 APK/Android release сохраняют свой порядок в ROADMAP.
- Проверены актуальные docs/ROADMAP.md (23 этапа), docs/CLIENT_ARCHITECTURE_DECISION.md, docs/ANDROID_MLS_KEY_HANDLE_POC.md, android-poc/README.md, Kotlin POC источники, TS bridge/provider и отдельный workflow. Установлено: POC изолирован, ограничен долгоживущим Ed25519 device-signing key; ts-mls HPKE/X25519 provider и MLS ciphersuite остаются без изменений. Fake TS bridge не считается доказательством реального Android Keystore.
- Изучена официальная миграционная документация Android AGP 9: AGP 9 включает встроенную поддержку Kotlin; android.kotlinOptions {} нужно заменить на kotlin.compilerOptions {} либо убрать настройку JVM target, так как при наличии compileOptions.targetCompatibility она используется по умолчанию. Источник: https://developer.android.com/build/migrate-to-built-in-kotlin
- Причина предыдущего POC compile failure подтверждена из журнала: android-poc/app/build.gradle.kts:22–23 содержал недоступный kotlinOptions/jvmTarget DSL после перехода на AGP 9.5.
- Исправлено только android-poc/app/build.gradle.kts: удалён устаревший kotlinOptions блок; Java source/target compatibility 17 сохранены. Никакие Kotlin/TS исходники, web CI, Worker, D1, secrets, DNS или deployment не изменялись.
- Коммит: 10054bdba53ec6b2d0fe7235890012bba4b423ed (fix(android-poc): use AGP built-in Kotlin target), родитель — 669585058551bebde91b43f109867c3d73da3f24. Повторно прочитан файл из GitHub, blob SHA 113e518c241a9d62200a962dfe920e7c9240e1d4; в нём больше нет kotlinOptions, targetCompatibility = JavaVersion.VERSION_17 сохранён. Commit diff содержит ровно один файл.
- PR #1 после коммита подтверждён как open / Draft, base main, head 10054bdba53ec6b2d0fe7235890012bba4b423ed; не слит.
- Для точного commit SHA на момент записи fetch_commit_workflow_runs(event=pull_request) не вернул run. Следовательно, compile результата пока нет; не заявлять, что POC собирается. Физическое устройство не подключено, KeyMint hardware level и restart/reboot поведение не проверены.
- Следующий конкретный шаг: получить один результат отдельного Android Keystore POC workflow для нового коммита. Если compile green — дальше реальное устройство Android 13+ для alias persistence, Ed25519 sign/verify, account/device scope rejection, delete/fail-closed и actual KeyMint level. После этого — MLS provider/vault round-trip и web↔Android MLS interop с неизменным ciphersuite/HPKE. Не расширять POC на продуктовый APK.
### Однократная проверка запуска POC workflow — 2026-12-07

- После сохранения предыдущей записи выполнен один адресный запрос списка Actions runs по точному code SHA 10054bdba53ec6b2d0fe7235890012bba4b423ed. Он обнаружил два PR запуска:
- Android Keystore POC: run 47803005922, status in_progress на момент проверки. Ссылка: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47803005922
- Общий CI: run 47803005914, status in_progress на момент проверки. Ссылка: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47803005914
- Это уточняет предыдущую запись: `fetch_commit_workflow_runs` не показал запуск, но адресный список Actions runs по head_sha обнаружил оба активных run. Итогов ещё нет; не заявлять build/test success и не запускать дубликаты. Остановить мониторинг; вернуться к результату только при следующем рабочем запросе/новом этапе.
- PR #1: open / Draft, base main; текущий branch HEAD после записи журнала — 9b61e4749733950cff26b0e7674d821a95e02305. Кодовый коммит 10054bd изменил только android-poc/app/build.gradle.kts.
### Закреплён единственный список из 23 этапов и статусы — 2026-12-07

- По прямому запросу владельца контрольная последовательность и текущие статусы внесены непосредственно в начало `docs/ROADMAP.md`, который объявлен единственным актуальным списком проекта.
- Сохранены все 23 исходных заголовка этапов; их количество после повторного чтения файла из GitHub проверено программно: 23.
- Зафиксировано: этап 1 завершён по предоставленным владельцем данным — коммит `1bd4b569f81fd45292236bdd11b29547f2ba3348`, CI #569 SUCCESS, 179/179 тестов, 0 ошибок.
- Зафиксировано: этап 2 в работе; архитектурное решение сохранено, текущая практическая задача — изолированный Android Keystore + MLS POC. Это не разрешение начинать продуктовый APK.
- Отдельно закреплено: этапы 18–21 — веб/PWA; этап 22 — APK только после закрытия 18–21; этап 23 — Android-тестирование и выпуск. Возврат к исходному плану на 21 этап запрещён; владельца больше не спрашивать о количестве или порядке этапов.
- Коммит с изменением только `docs/ROADMAP.md`: `5c21f7dfae4b7bc7d0346513fc5a2e5b4496dca0` (`docs: lock 23-stage roadmap and current milestone status`). Файл перечитан из GitHub; blob SHA `a8eaa2ff9bd690dd35a590a0eeed1b5c38696493`; все 23 заголовка сохранены.
- Следующий шаг: продолжать этап 2 — практический Android Keystore + MLS POC. Не повторять аудит дорожной карты и не запускать цикл мониторинга CI; использовать уже созданные workflow runs при следующей предметной проверке.

### Первый успешный CI build изолированного Android Keystore POC — 2026-12-07

- Однократно проверен уже запущенный Android Keystore POC workflow для кодового коммита `10054bdba53ec6b2d0fe7235890012bba4b423ed`: run `47803005922`, итог `completed / success`. Единственная job `Compile isolated Android Keystore test app` и шаг `Compile isolated debug POC` завершились `success`; успешно прошли checkout, JDK 17, Android SDK 36, Gradle 9.6.0 и `:app:assembleDebug`. Ссылка: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47803005922
- Отдельный общий CI run `47803005914` завершился `cancelled`; его нельзя считать успешным тестовым прогоном. Повторно не запускается автоматически и не смешивается с результатом POC build.
- Повторно прочитаны Kotlin `SkyDeviceSigningKeyStore.kt` и `MainActivity.kt`, TS `mls-native-key-handles.ts`, `mls-native-signature-provider.ts`, `device-registration.ts`, `key-envelopes.ts` и POC README. Контракт согласован на уровне исходников: 32-байтовый случайный handle ID кодируется TS как 39-байтовый opaque handle; native signature provider использует handle для sign, native keygen возвращает public key + handle, encrypted device record v2 хранит handle, browser provider отклоняет native record. Текущий MLS ciphersuite и HPKE provider не меняются.
- Важная граница доказательства: успешная `assembleDebug` доказывает только компиляцию тестового APK. Реальное создание Ed25519 ключа на устройстве, alias restore после force-stop/reboot, KeyMint security level, аппаратная защита, неверный account/device scope и delete/fail-closed ещё не подтверждены физическим устройством. Native Capacitor bridge также не реализован; fake TS bridge не заменяет его.
- Следующий шаг этапа 2 — установить собранный debug APK из Actions artifact на физическое Android 13+ устройство и выполнить процедуру из `android-poc/README.md`: Generate → force-stop/reopen → Restore/sign + wrong-account rejection → reboot/restore → Delete/fail-closed; записать модель, Android version и фактический security level. Только после фактического device evidence выбирать дальнейшую интеграцию. Не начинать продуктовый APK и не менять web/HPKE/ciphersuite.
- Код и production не менялись в этой проверке. Текущий PR #1 остаётся open / Draft, base `main`, не слит.


### Подготовка физического теста на Galaxy S24 FE — 2026-12-07

- Владелец подтвердил наличие физического устройства Samsung Galaxy S24 FE с Android 17. Точная сборка и security patch level с экрана настроек пока не получены; не подменять их общими региональными записями обновлений.
- Официальная страница обновлений Samsung для SM-S721B содержит Android 17 / One UI 9 с октября 2026 года; дата выпуска и уровень патча зависят от CSC/региона. Это подтверждает, что заявленная версия ОС на данной модели правдоподобна, но фактическую версию для тестового отчёта нужно записать с самого телефона.
- Последний POC workflow для коммита `415c398130675bf7565a188b1f680874c7576288`: run `47806387295`, conclusion `success`; шаги Gradle `:app:assembleDebug` и `Upload debug APK for physical-device testing` оба success. Общий CI для того же head SHA: run `47806387279`, conclusion `success`.
- Артефакт доступен и не истёк: `sky-android-keystore-poc-debug-apk`, artifact ID `16053332130`, размер 806016 bytes, срок хранения до 2026-12-21 11:06:18 UTC. Ссылка на workflow run: https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/47806387295 . APK загружается из раздела Artifacts этого запуска; первый POC run `47803005922` артефакта не имел.
- Исправлена устаревшая инструкция в `android-poc/README.md`: теперь описана загрузка ZIP-артефакта, установка `app-debug.apk` и запись Android build/security patch. Коммит: `3ffa44b370df8c17e36d2e4d4d9417c72eec5a19`, изменён только `android-poc/README.md`. Файл повторно прочитан из GitHub после записи.
- Следующий шаг: владелец устанавливает именно debug POC, затем выполняет Generate → force-stop/reopen → Restore/sign + wrong-account rejection → reboot/restore → Delete/fail-closed. Нужен вывод экрана результатов, особенно `securityLevel` и `hardwareBacked`; не считать поддержку Android 17 доказательством аппаратной защиты. Не передавать приватные ключи/handle ID, логины или секреты.
- PR #1 остаётся open / Draft, base `main`, не слит. `main`, production Worker/D1, secrets, DNS и deployment не менялись.


### Восстановление архивной истории в реальных переписках — checkpoint 2026-12-07

- По требованию владельца продолжена разработка конечного веб/PWA-продукта, а не Android Keystore demo. Установленный ранее `android-poc` не является SKY Messenger, не подключается к API и не считается продуктовым приложением. Пользовательское тестирование этого стенда прекращено; новых действий на телефоне не требуется.
- Выбран незакрытый продуктовый узел этапов восстановления аккаунта/переноса истории: ранее резервная копия скачивалась и показывалась в отдельном предпросмотре, но не попадала в настоящие диалоги. Архив содержит только завершённые application inbox/outbox records; ClientState, ratchets, KeyPackages и приватные ключи не копируются.
- Добавлен `src/client/mls-history-view.ts`: проверка архивных inbox record header/storage key, направления и статуса, conversation UUID, timestamp, UTF-8 payload; группировка по исходному conversationId; объединение с live MLS messages по deliveryId (live запись имеет приоритет); обнаружение конфликтующих дубликатов fail-closed; очистка plaintext/AD buffers после обработки и при ошибке.
- Добавлен `test/mls-history-view.test.mjs`: покрывает разбиение по двум разговорам, очистку буферов, chronological merge и устранение duplicate delivery IDs, игнорирование malformed/unsupported records, отказ при conflicting duplicate ID.
- Изменён только клиентский `src/client/main.ts` в commit `3979b04c30374b4b3c85ee4982e087088383f857`: заменён отдельный preview на read-only архивные сообщения внутри соответствующего диалога, пометка «Архив · только чтение», очистка расшифрованных записей при logout/pagehide. Локальный MLS state и ratchets не импортируются.
- Commit `68ff924b71a1fdb6d7e433d21c357b80b5083d4c`: после успешной регистрации/подтверждения устройства PWA сначала восстанавливает валидированную локальную encrypted snapshot; на чистом браузере/новом устройстве автоматически запрашивает серверный архив через существующий `mlsHistoryBackupApi.download`, проверяет manifest signature/digest и account-bound decryption, кэширует зашифрованный snapshot в IndexedDB и готовит историю для отображения по диалогам.
- Commit `4f6a86d36dcecafda6fb748fcdcb9aead267bb41`: дополнительно гарантирует очистку всех оставшихся archive payload buffers даже при ранней ошибке декодирования. Commit `69fed4a9efb2f4427ea10391ead4c9f91afaedaf`: тест на конфликтующие дубликаты с проверкой очистки обоих входных payload buffers.
- Базовый новый модуль создан commit `1057aa0ce28ab0a57f05771481dedec4454b3c24`; timestamp type guard исправлен commit `3572a71f196038f1e4f7a4493dcefeea6eb4a4ba`; тестовый модуль создан commit `6881e1cb5e23c9e1bf5511a139e0da835bdcd874`. История коммитов последовательная, изменения сохранены в GitHub; отдельный readback модулей/тестов выполнен до этой записи.
- CI для первого интеграционного коммита `3979b04c30374b4b3c85ee4982e087088383f857` был запущен: run `47835653859` (CI) на момент первой проверки был `in_progress`; run `47835653581` (Android Keystore POC) также был запущен автоматизацией ветки. Эти статусы не являются результатом проверки последующих коммитов `68ff924` / `4f6a86d` / `69fed4a`. Не утверждать, что тесты прошли; проверить один конкретный CI run/latest head при следующей предметной проверке, без цикла повторного опроса. Android POC workflow не считать продуктовым тестом.
- В этот checkpoint не менялись API routes/Worker, MLS protocol/ciphersuite, migrations, production bindings/secrets, DNS/deployment, `main` или статус PR. PR #1 остаётся open / Draft против `main`, не слит.
- Следующий технический шаг: проверить TypeScript/Node tests на точном актуальном HEAD; исправить только выявленные regressions в архивном отображении/restore; затем добавить/расширить browser E2E для clean second browser → password/recovery login → automatic encrypted archive download → same conversation shows archived read-only messages → accepting a fresh Welcome re-enables live MLS composer. Не создавать продуктовый APK до этапов 18–21; финальная последовательность остаётся 23 этапа.
- Важная граница готовности: текущее изменение связывает сохранённые архивные записи с существующими диалогами, но не выдаёт старую историю за продолжение старого MLS group state. Для отправки новых сообщений второе устройство по-прежнему должно выполнить отдельный действующий MLS Welcome/rejoin. Production ещё не настроен/проверен; публичный релиз и финальный APK не готовы.


### Обновление архива до актуальной серверной ревизии при каждом входе — 2026-12-07

- При повторной проверке пользовательского потока найден edge case: если на устройстве уже есть локальная валидная копия, предыдущая логика пропускала запрос к серверу. История, добавленная позже с другого устройства, могла не появиться на этом устройстве.
- Исправлено в `src/client/main.ts`: после login/recovery сначала расшифровывается локальный cache (если есть), затем всегда запрашивается active remote snapshot через существующий `mlsHistoryBackupApi.download`. Серверная копия проходит существующие signature/digest/AAD/account/revision проверки и CAS cache logic; если remote новее, карта архивных записей обновляется. Если remote недоступен/отсутствует, ранее открытая локальная копия остаётся доступной и статус сообщает о проблеме; локальные сообщения не стираются сетевой ошибкой.
- Commit: `8ba00b8887a347e2bb54dd32115fcf7b7fbb6081` — `fix(history): refresh remote archive revision on login`; изменён только `src/client/main.ts`. Коммит и файл должны быть перечитаны из GitHub после этой записи.
- CI для exact code SHA `8ba00b8887a347e2bb54dd32115fcf7b7fbb6081` обнаружен: workflow runs указаны ниже по данным GitHub Actions. Пока не объявлять их успешными, пока GitHub не вернул completed/success.
- Следующий шаг: проверить CI latest code SHA, затем закрыть конкретные найденные ошибки и расширить browser E2E на UI projection; не возвращаться к Android Keystore debug APK как к продукту. Android POC не использовать как release criterion для веб-версии.

- Автоматические run IDs при checkpoint: CI #47836425883 (pending/pending); Android Keystore POC #47836425907 (pending/pending).


### Clean-browser archive restore now verifies the conversation UI projection — 2026-12-07

- Предыдущий clean-browser E2E доказывал получение и сохранение encrypted snapshot в IndexedDB, но только считал application records. Он не доказывал, что записи действительно попадают в тот же DOM-renderer, который использует PWA для сообщений.
- Выделен общий `renderMlsConversationMessages(container, messages)` в `src/client/mls-history-view.ts`; основной PWA `src/client/main.ts` теперь использует этот renderer. Это устраняет расхождение между production UI и тестовым представлением архивных сообщений.
- Clean Chromium fixture расширен: после входа с восстановленным account master key и скачивания remote archive он декодирует сообщения, группирует их по conversation UUID, создаёт отдельную DOM-секцию для каждой переписки и вызывает тот же renderer, что и PWA. Затем fixture проверяет число rendered conversations/messages и наличие read-only архивной метки для каждого сообщения. DOM остаётся текстовым через `textContent`, не через HTML injection.
- Изменены только:
  - `src/client/mls-history-view.ts` — общий безопасный DOM renderer (commit `0051ed5f5a462f1bc58caa0c898c042f924f145e`);
  - `src/client/main.ts` — использование общего renderer (commit `5529fbaf099b3c4f4f7ca948768d1fc5f6da53ac`);
  - `scripts/fixtures/mls-history-backup-browser.html` — контейнер восстановленных переписок (commit `b2db34ad24d53fdfbccb99f02c8214dae38d5479`);
  - `scripts/fixtures/mls-history-backup-browser.ts` — реальный DOM render архивных сообщений в clean Chromium context и подсчёт проверок (commit `cede000124819b10db73c9f1a02381e5b3209ad0`);
  - `scripts/test-local-worker-mls-e2e.mjs` — fail-fast assertions, что сообщения реально отрисованы и каждое помечено read-only (commit `044280fb4e22a84898c23702b3dab2f6db99e4ba`).
- Readback из GitHub подтверждён для всех пяти файлов. PR #1 остаётся open / Draft, не слит; `main` и production не изменялись.
- CI для точного последнего code SHA `044280fb4e22a84898c23702b3dab2f6db99e4ba` запущен как run #47845032151 (на момент записи in_progress); Android Keystore POC workflow #47845032141 queued и не является проверкой продуктового UI. Не считать новый UI E2E прошедшим до completed/success CI.
- Ранее CI на точном code SHA `8ba00b8887a347e2bb54dd32115fcf7b7fbb6081` завершился success: typecheck, tests, local Worker/D1, Chromium installation и Worker dry-run bundle. Это не подменяет запуск для новых изменений.
- Следующий шаг: дождаться одного результата CI для SHA `044280f`; если зелёный — перейти к проверке clean browser account login/restore integration и fresh MLS Welcome/rejoin semantics; если красный — разобрать конкретный упавший job/log, исправить только связанную причину. Не выдавать этот fixture за полный production login test; он доказывает clean browser + настоящий Worker archive download + тот же PWA DOM renderer.

### Интеграционный E2E: вход/восстановление аккаунта и архив в реальном диалоге — 2026-12-07

- После успешного CI run `47845032151` продолжена проверка восстановления истории на уровне реального PWA auth flow. Предыдущие проверки были разделены: auth E2E проверял регистрацию/пароль/recovery, а archive E2E — скачивание и DOM projection через отдельную тестовую страницу.
- Изменён только `scripts/test-local-worker-auth-e2e.mjs` в commit `05cc56e3e1e805036d6d1fbcc5a2c3eca9bd29cb`. Тест теперь создаёт действующую пару контактов через реальные локальные Worker API, регистрирует отдельное подписывающее устройство для тестового аккаунта и публикует валидный зашифрованный history snapshot с одним application inbox record.
- После logout отдельный чистый Chromium BrowserContext восстанавливает тот же аккаунт по 12-словной recovery phrase. Новые assertions требуют автоматической загрузки active archive через PWA login/recovery flow, появления архивного сообщения в соответствующем реальном PWA conversation DOM с меткой «Архив · только чтение», отсутствия plaintext сообщения в POST request bodies и скрытого MLS composer до принятия нового Welcome.
- Это пока описание добавленных assertions, а не утверждение об их успешном выполнении: CI run `47848256584` для точного commit `05cc56e3e1e805036d6d1fbcc5a2c3eca9bd29cb` был `in_progress` при записи. Android Keystore POC run `47848256600` не является продуктовой проверкой.
- Изменения затрагивают только локальный E2E harness и тестовую D1/Worker среду. Production Worker/D1, secrets, DNS, deployment, `main` и статус PR не менялись; PR #1 остаётся open / Draft.
- Следующий шаг: один раз проверить результат CI `47848256584`; при ошибке разобрать только упавший шаг и исправить тестовый сценарий, при успехе — расширить проверку на чистый password login и затем отдельно проверить semantics нового MLS Welcome/rejoin без импорта старого group state.

### Clean-browser password login + recovery restore assertions — 2026-12-07

- Расширен `scripts/test-local-worker-auth-e2e.mjs` двумя небольшими test-only коммитами:
  - `91bfb7ee31de8a36ca959d6e68cdcceb6c6ea8e3` добавляет отдельный чистый Chromium BrowserContext для обычного password login. Он проверяет отсутствие прежней session cookie/IndexedDB, подтверждение новой device identity, автоматическое скачивание текущей подписанной истории, отображение сообщения в реальном диалоге `SKY Local User` с меткой «Архив · только чтение», блокировку MLS composer до нового Welcome и logout.
  - `319093711de88993ac21d18afc6a1b1e1f7769b9` добавляет явное ожидание готовности кнопки входа до заполнения/отправки формы, чтобы избежать гонки во время начальной проверки доступности авторизации.
- Ранее созданный сценарий в `05cc56e3e1e805036d6d1fbcc5a2c3eca9bd29cb` остаётся основой: локальный Worker создаёт реальную пару контактов, архив загружается через production backup API, а отдельный clean context восстанавливает аккаунт 12-словной recovery phrase и проверяет read-only сообщения внутри соответствующего диалога.
- Проверки не считаются зелёными до запуска CI на окончательном HEAD. CI run `47848256584` для `05cc56e` был отменён во время установки Chromium; run `47848346830` для checkpoint `4928091` был отменён при продвижении PR HEAD на новый кодовый коммит (workflow использует `cancel-in-progress: true`). Оба запуска не дошли до тестовых шагов. Для кода `3190937` отдельный CI run пока не был возвращён GitHub при чтении workflow runs.
- После этого checkpoint не вносить новые коммиты, пока CI не проверит окончательный PR HEAD; если запуск не появится, отдельно разобраться с запуском PR workflow. Android Keystore POC workflow не считается проверкой SKY product flow.
- PR #1 остаётся open / Draft, не слит; `main`, production Worker/D1, secrets, DNS и deployment не менялись.



### Per-device MLS delivery, targeted Welcome and sibling-device Commit — 2026-12-07

- Найдена и исправлена архитектурная ошибка account-scoped receipt model: подтверждение доставки одного устройства могло скрыть MLS Commit от другого устройства того же аккаунта. Добавлена миграция `0011_mls_device_delivery_receipts.sql`: отдельные receipts keyed by delivery + device; backfill прежних pending account receipts на активные устройства; привязка Commit exclusion к конкретному device UUID; replay nonce storage; очистка device receipts/nonces при отзыве устройства.
- Worker `src/mls/transport.ts` теперь создаёт receipts для активных устройств-получателей, исключая отправляющее устройство. Welcome маршрутизируется строго к устройству, чей KeyPackage был заявлен; Commit при приглашении исключает только это устройство, но приходит sibling-устройства того же аккаунта и другим существующим участникам. Poll и ACK проверяются по активной подписанной device identity.
- Подпись delivery request включает account ID, device ID, HTTP method/path/query, timestamp, одноразовый nonce, SHA-256 тела и каноническую привязку MLS type/idempotency/recipient/KeyPackage/exclusion headers. Сервер проверяет подпись до сохранения/чтения per-device delivery state и отклоняет повторно использованный nonce.
- Миграционная проверка `scripts/check_migration.py` теперь исполняет миграцию 0011 на SQLite и проверяет backfill receipts, исключение только целевого устройства, получение Commit sibling-устройством, reject mismatched exclusion, ownership device receipts, одноразовость nonce и очистку state при revoke.
- Расширен `test/mls-transport.test.mjs`: реальный Ed25519 device request proof, tampering headers, nonce replay, адресный Welcome, Commit exclusion только для target device, idempotent retry после удаления/истечения KeyPackage, а также рабочий encrypted MLS exchange через HTTP transport.
- В `scripts/test-local-worker-mls-e2e.mjs` добавлен end-to-end сценарий: второе устройство той же учётной записи восстанавливает только read-only архив без ClientState, публикует собственный KeyPackage, старое устройство получает и применяет Commit, новое устройство вступает только через свой Welcome, затем расшифровывает новую live MLS message; архивные записи остаются read-only и не импортируются в group state.
- Реализация и тестовые итерации сохранены в последовательности commits: `404d953`, `d862ae8`, `7025401`, `a9e4afa`, `e230554`, `68e42ac`, `4639bf0`, `b8ca96c`, `b44b5d0`, `2cf8096`, `fa443f5`, `f4dfd8f`. Commit `f4dfd8f` исправляет два сбоя CI #629: тестовая сборка подписанных заголовков теперь использует case-insensitive `Headers.set`, а повтор Commit не требует заново выводить UUID устройства из одноразового KeyPackage, который уже удалён.
- CI #629 на SHA `fa443f5` завершился failure: 193/195 unit tests passed; два падения находились в тестах tampered request headers и идемпотентного retry и получили адресные исправления в `f4dfd8f`. CI #630 на точном SHA `f4dfd8f` был cancelled на шаге установки Chromium после достижения job timeout; D1 и тесты не запускались. Не считать #630 успешным.
- Уточнён assertion свежего устройства: старый клиент должен получить Commit, но **не видеть** новый Welcome вообще (`skippedWelcomes === 0`), так как новая серверная запись Welcome имеет receipt только целевого device. Исторический Welcome, доставленный до миграции и перенесённый backfill, по-прежнему может встретиться старому клиенту; он остаётся без ACK, если локального matching KeyPackage нет.
- На момент этого checkpoint PR #1 остаётся open / Draft против `main`, не слит. `main`, production Worker/D1, secrets, DNS и deployment не менялись. Следующий критерий — завершить полный CI на новом точном HEAD, включая local Worker + D1 MLS E2E; до этого не объявлять device rejoin полностью проверенным.


### CI #631: migration fixture TTL correction — 2026-12-07

- CI #631 на точном SHA `c1eab7e` подтвердил `npm test`: 195/195 passed. Затем `scripts/check_migration.py` остановился на CHECK `mls_deliveries.expires_at <= created_at + 2592000000`: две новые строки fixture рассчитывали срок от `backup_expiry` (`backup_now + 5 минут`), а `created_at` был `backup_now + 5/6 ms`. Обе даты истечения теперь считаются от своего `created_at` и остаются ровно в пределах 30-дневного production-лимита. Схема и TTL production не менялись.
- Комментарии в `mls-conversation-service.ts` и `mls-group-manager.ts` уточнены: только legacy account-level receipts, перенесённые миграцией 0011, могут быть видны нескольким устройствам; новые receipts уже device-scoped. Соседнее устройство не ACK-ает Welcome без своего приватного KeyPackage, но продолжает обрабатывать предназначенные ему Commit и application packets.
- Следующий запуск должен подтвердить полный порядок: 195 unit tests → migration checks → Worker dry-run bundle → local Worker/D1 multi-device MLS E2E → clean-browser auth/history E2E. До завершения всего цикла результат не считать зелёным.


### CI #632: valid KeyPackage fixture for device exclusion — 2026-12-07

- CI #632 подтвердил 195/195 unit tests и прошёл typecheck, Chromium и проверку постоянного D1 setup, но migration test остановился на trigger `MLS Commit exclusion must match the claimed target device`.
- Причина: ранняя часть migration suite специально удаляет KeyPackage `...0001`, чтобы проверить, что прежняя account-level Commit exclusion сохраняется после удаления одноразового пакета. Новый тест миграции 0011 ошибочно повторно использовал удалённый UUID. Исправление создаёт отдельный active + claimed KeyPackage `...0003` для `device-user-one`; валидный exclusion ссылается на него, а негативный тест использует тот же пакет с подставленным `device-user-two` и должен быть отклонён trigger-ом. Production trigger не ослаблялся.
- Повторить полный CI на новом HEAD. Ожидаемые следующие этапы после migration checks — Worker dry-run bundle, Local Worker/D1 multi-device MLS E2E и clean-browser password/recovery E2E.


### Full PWA Welcome acceptance and composer unlock test — 2026-12-07

- CI #633 на SHA `9dd659e` завершился success. Подтверждены 195/195 unit tests, миграционные проверки (включая per-device receipts, Commit routing и replay protection), Worker dry-run bundle, Local Worker/D1 MLS E2E и Chromium auth/history E2E. В логах явно присутствуют: свежий device восстановил 3 archived read-only messages без ClientState, принял свой Welcome и расшифровал новую live message; архив и live state не смешались.
- В `scripts/test-local-worker-auth-e2e.mjs` расширен настоящий Chromium PWA flow: второму аккаунту выделено реальное device identity и отдельный in-memory MLS vault; в чистом recovery-контексте UI публикует KeyPackage, peer account находит этот package и доставляет Commit + Welcome через Worker/D1. Playwright ждёт, пока реальное принятие Welcome покажет и активирует форму `#mls-message-form`, затем отправляет live message через UI; peer account обязан расшифровать её через свой MLS manager.
- Проверяется, что до Welcome composer остаётся скрытым, после Welcome архивный текст сохраняет метку `Архив · только чтение`, новое live сообщение не маркируется как архивное, а plaintext archive/live message не появляется в POST request bodies. Peer device session и его временный vault очищаются в `finally`.
- Следующий критерий — полный CI на новом HEAD. Не менять production/Worker/D1 deployment, PR остаётся Draft.


### Device inventory and revocation API — 2026-12-07

- Добавлены account-scoped endpoints: `GET /api/v1/devices` возвращает только публичные метаданные device (ID, fingerprint, даты, revokedAt); `POST /api/v1/devices/{deviceId}/revoke` отзывает принадлежащее аккаунту устройство. Cross-origin вызовы блокируются общим Origin guard; чужое/неизвестное устройство возвращает одинаковый 404.
- Последнее активное устройство отозвать нельзя: SQL UPDATE содержит атомарный `COUNT(active devices) > 1` guard в том же statement, что защищает от гонки двух параллельных revoke запросов. Повторный revoke идемпотентен и сообщает `alreadyRevoked`.
- Существующие DB triggers при revoke автоматически удаляют KeyPackages устройства, device delivery receipts и request nonces. MLS transport уже проверяет active device identity до poll/send/ACK; E2E проверяет отказ подписанного poll и новой публикации KeyPackage отозванным устройством.
- Расширен `scripts/test-local-worker-auth-e2e.mjs`: локальный Worker/D1 создаёт второе реальное device identity для peer account, публикует от него KeyPackage, проверяет приватность device inventory, отзывает второе устройство, подтверждает удаление KeyPackage, проверяет запрет polling/publishing, идемпотентность и запрет отзыва последнего активного устройства. Основное устройство остаётся активным, поэтому следующий Welcome сценарий продолжает работать.
- Расширен `test/auth-routes.test.mjs`: проверка, что cross-origin GET inventory и POST revoke отклоняются до доступа к БД.
- Изменены только `src/devices.ts`, `test/auth-routes.test.mjs`, `scripts/test-local-worker-auth-e2e.mjs` и этот журнал. Никаких изменений MLS ciphersuite/HPKE, PWA UI, main, production Worker/D1, secrets, DNS, deployment или Android POC.
- Критерий текущего checkpoint: полный CI на точном HEAD должен подтвердить 195+ unit tests, миграции, Worker dry-run, local Worker/D1 MLS E2E и браузерный auth E2E включая revoke. Реальное управление участниками MLS group и epoch rotation остаются отдельным следующим срезом; этот API пока отзывает account device, а не исключает participant leaf из каждой существующей MLS group.


### Device route normalization correction — 2026-12-07

- Readback после коммита `f2de454` выявил два маршрутизационных дефекта до запуска CI: collection GET должен принимать канонический путь без завершающего slash, а regex path segment для `/revoke` не должен экранировать delimiter лишними обратными слешами.
- Исправлено: `/api/v1/devices` и `/api/v1/devices/` теперь попадают в inventory handler; revoke regex использует literal slash character class `[/]`, исключая синтаксическую неоднозначность.
- Изменён только `src/devices.ts` и этот журнал. Предыдущий коммит уже включил остальную реализацию и E2E; полный CI должен запускаться на новом исправленном HEAD.


### Device revocation E2E observer correction — 2026-12-07

- CI #635 на SHA `5a58f1b` прошёл 196/196 unit tests, миграционные проверки, Worker dry-run и полный local Worker/D1 MLS E2E; clean-browser auth E2E остановился на проверке видимости собственного KeyPackage второго устройства.
- Причина: MLS `listKeyPackages` намеренно возвращает только KeyPackages других аккаунтов (`kp.account_uuid <> requester.account_uuid`); собственные device packages не видны самому владельцу. Это правильная privacy/UX семантика endpoint, поэтому production query не меняется.
- Исправлен только тест: наличие/удаление KeyPackage второго устройства теперь проверяется со стороны другого участника той же реальной переписки, то есть настоящего приглашателя. Отдельно остаются assertions, что отозванный device не может подписанно poll-ить доставки или публиковать новый KeyPackage, повторный revoke идемпотентен, а последнее устройство сохранить необходимо.
- Полный CI повторяется на новом точном HEAD. Сессионный cookie пока account-scoped: текущая задача отзывает MLS device identity; привязка auth-сессий к device остаётся отдельной незакрытой границей и не объявляется готовой.


### Device revocation result verification — 2026-12-07

- CI #637 на SHA `01de1b0` подтвердил 196/196 unit tests, migration checks, Wrangler Worker dry-run и Local Worker/D1 MLS E2E. Chromium auth E2E дошёл до device revoke, но первый ответ содержал `revoked: false` при HTTP 200.
- Причина локализована в ветвлении после `UPDATE account_devices`: код полагался на строгую проверку `D1 meta.changes === 1`, а при срабатывании DB triggers change counter может не отражать фактическое состояние строки тем же способом. Заменено на read-after-write: после UPDATE проверяется сохранённый `revoked_at`; заполненное поле означает успешный revoke. Если запись всё ещё активна — проверяется last-active guard и только затем возвращается conflict.
- Повторный revoke, который увидел уже заполненный `revoked_at` до UPDATE, остаётся идемпотентным (`alreadyRevoked: true`). Новое изменение касается только `src/devices.ts` и WORK_LOG; следующий CI проверит поведение на настоящем D1.


### Device-bound authentication session invalidation — 2026-12-07

- Добавлена миграция `0012_device_bound_sessions.sql`: `sessions.device_uuid` (nullable для старых/ещё не зарегистрированных login sessions), FK/index, triggers требуют active device при binding и удаляют bound sessions при `account_devices.revoked_at`.
- `bindAuthenticatedSessionToDevice` связывает только текущую cookie session с device после успешно проверенной подписи регистрации; повтор на том же device idempotent, переключение одной сессии на другой device отклоняется. Успешная `GET /devices` помечает `isCurrentDevice`.
- `getCurrentAccount` и `resolveAuthenticatedAccount` проверяют, что bound device остаётся активным. MLS signed request дополнительно сверяет device ID из подписи с device ID текущей сессии, если session bound.
- Auth E2E теперь создаёт для второго устройства отдельный OPAQUE login/session: revoke удаляет его cookie session, при этом первичная сессия и устройство остаются активными; подписанный MLS poll с revoked device отвергается.
- Local Worker/D1 MLS E2E получает отдельную заранее созданную unbound session row для fresh device вместо повторного использования cookie первого устройства; после регистрации она bind-ится к fresh device. Это сохраняет изоляцию двух реальных клиентских сессий.
- Migration check подтверждает FK/trigger и то, что revoke удаляет только session rows целевого device, sibling-device session остаётся, а revoked device нельзя снова привязать к новой сессии.
- Проверить полный CI на новом точном HEAD. Production Worker/D1, secrets, DNS, deployment, main и Android POC не меняются.

### CI #639: restore the session-bound device type in MLS transport — 2026-12-08

- CI #639 on merge SHA `1a6647c` stopped at `npm run typecheck` before unit tests or E2E: `src/mls/transport.ts` referenced `account.deviceId`, while its local `Account` alias still described the pre-session-binding shape.
- Corrected the MLS transport account shape to include the nullable `deviceId` returned by `resolveAuthenticatedAccount`. This preserves the security check: bound sessions can only submit signed requests for their own active device; legacy/unbound sessions remain explicitly represented by `null`.
- No runtime route, SQL, migration, cryptographic behavior, PWA UI, main branch, production Worker/D1, secrets, DNS, deployment, or Android POC changes. Re-run the complete CI on this exact branch head before treating session-bound device invalidation as verified.

### CI #640: mirror the device-bound session resolver in MLS unit-test DB — 2026-12-08

- CI for `12682d0` passed TypeScript and ran all 196 unit tests, with 191 passing and 5 failures in `test/mls-transport.test.mjs`: delivery, Welcome, Commit-exclusion, and group-manager tests received `403 device_session_mismatch`.
- The production resolver now selects `sessions.device_uuid`, but the in-memory unit-test D1 mock for `FROM sessions` returned only account fields. Its missing `device_uuid` became `undefined`, which correctly failed the bound-session comparison in runtime code.
- Updated only the mock row to return `db.currentAccount.deviceId ?? null`, accurately representing a legacy/unbound session while allowing tests with an explicit device binding to exercise the strict mismatch check. No production authorization condition is weakened.
- Full CI must be rerun on the next exact HEAD; do not treat session revocation as fully verified until local Worker/D1 and Chromium E2E finish.

### Android Keystore POC workflow: remove automatic PR trigger — 2026-12-08

- The Android Keystore POC workflow was unexpectedly running on every PR synchronization because its `pull_request.paths` filter matched the PR's overall diff, which already contains `android-poc/**` changes.
- Removed only the automatic `pull_request` trigger from `.github/workflows/android-keystore-poc.yml`. Kept `workflow_dispatch` so an explicitly requested manual build remains possible. The artifact upload step and Android source files are unchanged.
- The main `.github/workflows/ci.yml` workflow was not modified and retains its normal automatic PR CI trigger. This avoids future automatic Android APK generation during regular SKY Messenger commits.

### PWA device management UI and current-device revoke guard — 2026-12-08

- Added `src/client/device-management-api.ts`, a same-origin, no-store client adapter that validates device inventory metadata and revoke confirmations without exposing device private keys.
- The account panel now lists each registered device, identifies the current session, displays key fingerprint prefix and created/last-seen/revoked timestamps, and offers a confirmation-gated revoke action only for other active devices. All API-derived labels use DOM `textContent`.
- Added a server-side `current_device_cannot_be_revoked` guard: an authenticated session cannot revoke the device to which its own cookie is bound, even if another active device exists. The existing last-active-device atomic guard remains unchanged.
- Expanded the clean-browser Worker/D1 Chromium E2E: password login registers device A; a separate phrase-recovery browser registers device B; device B sees both and is marked current; the UI refuses to offer self-revoke; the server rejects an explicit self-revoke with 409; the user confirms revocation of A; A's still-open cookie session receives 401 while B remains active.
- Added client adapter unit tests for metadata validation, no-store same-origin GET, validated POST, malformed ID rejection and surfaced server guards. No Android POC source, main branch, production Worker/D1, secrets, DNS or deployment changes.

### Device inventory E2E: avoid assuming a two-device account — 2026-12-08

- Tightened the device-management Chromium E2E to identify the password-login device by its captured UUID and wait until that exact row coexists with a different current device. The test account already retains its original registration device, so the complete inventory may contain more than two rows.
- The revoke assertions remain targeted to the still-open password-login session and do not depend on unrelated historical active devices or a fixed inventory count.

### Device management E2E: capture the bound current device UUID — 2026-12-08

- The cross-browser revoke test now captures the device UUID from the explicit `data-current-device="true"` row instead of relying on the first inventory sort position. This ensures it revokes exactly the session whose cookie remains open in the password browser.

### Device inventory timestamp label clarification — 2026-12-08

- Changed the device inventory timestamp caption from “Последняя активность” to “Последнее подтверждение”. The current D1 `last_seen_at` is refreshed when a device successfully re-registers/proves its key, not on every MLS poll; the UI now describes the actual source semantics without overstating real-time activity tracking.

### Device management UI checkpoint — 2026-12-08

- Current branch implementation includes the validated same-origin device-management API, account-panel inventory with a current-device marker, confirmation-gated revocation for other active devices, and a server-side guard against revoking the device bound to the current session.
- The clean-browser E2E now uses the exact current device UUID and tests two concurrent browser sessions: revoke one device from the other, verify the old cookie session returns 401, and confirm the current device remains active.
- API unit tests cover inventory metadata validation, same-origin no-store requests, malformed identifiers and error propagation. The timestamp caption reflects the server's actual key-confirmation timestamp semantics.
- This is a source checkpoint only; the full CI for these UI changes still needs to run on the current HEAD before the feature is called verified.



### CI #642: distinguish current-device and last-active-device guards — 2026-12-08

- CI #642 на исходном HEAD `3f105d2` прошёл typecheck, все 200/200 unit tests, migration checks, Worker dry-run и полный local Worker/D1 MLS E2E. Chromium auth E2E остановился только на assertion последнего активного устройства: тест использовал сессию, уже привязанную именно к устройству, которое пытался отозвать.
- Production route корректно вернул `current_device_cannot_be_revoked` раньше проверки количества устройств. Это ожидаемый защитный guard, а не ошибка реализации.
- Исправлен только сценарий E2E: для независимой проверки атомарного `last_active_device` guard он теперь создаёт отдельную OPAQUE login session без привязки к устройству (совместимость с legacy/unbound session), затем пытается отозвать единственное оставшееся активное устройство и проверяет 409. Временная сессия закрывается и в успешном, и в аварийном пути.
- Проверка self-revoke остаётся отдельной: browser E2E продолжает проверять скрытую кнопку и явный серверный 409 `current_device_cannot_be_revoked` для собственного bound device.
- Изменены только `scripts/test-local-worker-auth-e2e.mjs` и этот журнал. Никаких production route, D1 schema, cryptographic behavior, PWA UI, main, production Worker/D1, secrets, DNS или deployment изменений.
- Повторить полный CI на новом точном HEAD; device-management checkpoint не считать подтверждённым до успешного Chromium auth E2E.


### MLS same-account device removal primitive — 2026-12-08

- Добавлен клиентский lifecycle для удаления отозванного устройства из уже сохранённых conversation-групп на текущем доверенном устройстве. Идентичность leaf проверяется через строгий SKY Credential parser: одновременно совпадают account public ID, device UUID и fingerprint Ed25519 signing key. Удаление чужого аккаунта или собственного активного leaf блокируется.
- Для каждого найденного leaf создаётся стандартный MLS `Remove` proposal; `ts-mls` формирует Commit с update path, что переводит группу на новый epoch. Welcome не создаётся. Commit и ciphertext bytes сохраняются атомарно вместе с новым ClientState в зашифрованном durable outbox до попытки транспорта; сетевой сбой оставляет тот же Commit для retry.
- Добавлено перечисление только opaque ID локальных encrypted ClientState и обратное распознавание conversation-derived group IDs; state не расшифровывается ради фильтрации чужих/не conversation групп.
- Добавлен сценарий с тремя независимыми device identities: два устройства одного аккаунта и второй участник. Тест проводит Add/Welcome, удаление второго устройства, доставку Remove Commit остальным участникам, epoch alignment, состояние `removedFromGroup`, успешное получение нового сообщения другим участником и отказ исключённого устройства обрабатывать сообщение новой эпохи. Повторный cleanup не создаёт лишний Commit.
- Изменены `src/client/mls-group-manager.ts`, `src/client/mls-vault.ts`, добавлен `test/mls-device-revocation.test.mjs` и обновлён журнал. UI-отзыв устройства пока не вызывает новый cleanup; операция сейчас ограничена conversation-группами, ClientState которых есть у инициирующего устройства. Распределённое обнаружение/координация cleanup в группах, которых инициирующее устройство не знает, остаётся отдельной задачей и не объявляется закрытой.
- До проверки зелёного CI это source checkpoint, не подтверждённая готовая функция. Следующий шаг: typecheck и новый MLS E2E; затем связать механизм с подтверждённым UI-отзывом и отдельно спроектировать координацию остальных активных участников.


### MLS Remove E2E lifecycle and idempotent retry — 2026-12-08

- Разобрана ошибка CI #644: новый E2E одновременно держал открытым активную group session и пытался загрузить тот же ClientState через cleanup manager. Исправлен тестовый жизненный цикл: активная group session закрывается перед cleanup и заново загружается после локальной ротации epoch. Production locking не ослабляется.
- Закрыт сетевой retry edge case: Remove Commit помечается UUID отозванного устройства внутри зашифрованного outbox payload. flushOutbox(conversationId, deviceRemovalTargetId) может повторить только этот Commit и не затрагивает unrelated application/outbox packets. Повторный cleanup всегда делает адресную попытку доставки, даже если leaf уже отсутствует в новом локальном epoch.
- Новый E2E сначала симулирует потерянный ответ первой отправки, проверяет сохранённый status queued, затем повторяет cleanup, подтверждает отправку тех же wire bytes и того же idempotency key, синхронизирует group epoch, проверяет removedFromGroup и отказ в обработке сообщения новой эпохи. Третий повтор не создаёт новый Commit.
- Проверка должна быть повторена CI на новом commit SHA; текущий CI #644 падал только на lifetime тестовой group session до этой корректировки.

### MLS Remove epoch assertion corrected — 2026-12-08

- CI #645 подтвердил, что typecheck проходит и остальные 200 тестов проходят. Единственный отказ был в новом сценарии: E2E ошибочно ожидал, что устройство, удалённое из группы, также перейдёт в новую epoch.
- Контракт MLS здесь другой: оставшиеся участники принимают Commit и переходят на новую epoch; исключённый участник получает состояние removedFromGroup и остаётся на последней эпохе, поскольку больше не является участником новой группы. Тест теперь проверяет именно это и дополнительно оставляет негативную проверку обработки будущего сообщения новой эпохи.
- Production код не менялся в этом исправлении. Новый CI должен подтвердить исправленный тест вместе с retry той же сохранённой Remove Commit.


### MLS excluded-device AEAD assertion — 2026-12-08

- CI #646: typecheck и 200/201 тестов прошли; единственный отказ — ожидался текст removedFromGroup при обработке нового application packet. Фактический результат ts-mls для state, уже помеченного removedFromGroup и остающегося на предыдущей эпохе, — AEAD decrypt failed, поскольку у него нет message keys новой epoch.
- E2E уточнён: сначала явно проверяется persisted removedFromGroup и предыдущая epoch; затем попытка обработать plaintext из новой epoch должна завершаться либо штатной ошибкой removedFromGroup, либо криптографическим отказом AEAD decrypt failed. Принятие или получение plaintext по-прежнему приводит к падению теста.


### MLS Remove test closes active lease before idempotent retry — 2026-12-08

- CI #647 прошёл все предыдущие MLS assertions, включая retry точных байтов/idempotency key и AEAD отказ удалённого leaf. Остался только lock guard в финальной no-op проверке: E2E пытался повторно открыть группу через manager, пока activeGroup session ещё оставалась открытой.
- Тест теперь закрывает активную group lease перед финальным no-op retry; проверка повторного вызова и отсутствия второго Commit сохранена. Production locking и guard не менялись.


### Device revocation UI now invokes local MLS cleanup — 2026-12-08

- Подключён уже сохранённый Remove/Commit primitive к подтверждённому пользовательскому действию «Отозвать устройство». Сначала Worker подтверждает серверный отзыв и завершение bound session; затем PWA отдельно просматривает conversation-группы в зашифрованном vault и формирует/повторно доставляет стандартные MLS Remove Commit для найденных leaf.
- Сообщения интерфейса разделяют server revoke и MLS result. Они явно говорят, что проверены только group states этого устройства и не заявляют глобальное исключение из групп, чьи ClientState есть только на других устройствах аккаунта. Для уже отозванного устройства добавлена безопасная кнопка «Повторить MLS-проверку», использующая точный сохранённый Remove Commit и исходный idempotency key.
- Chromium auth E2E расширен: после отзыва старое устройство исчезает из активных сессий; revoked row больше не имеет обычную revoke-кнопку, но показывает отдельный MLS retry control, который проходит повторный локальный scan. Старая cookie сессия остаётся HTTP 401.
- Никаких изменений `main`, Worker routes, D1 schema, production secrets, инфраструктуры, DNS или deploy не вносилось. Это пока локальное per-device cleanup: discovery/coordinator для групп, которые существуют только на других активных устройствах, остаётся незакрытой частью.

### MLS cross-device device-revocation coordination design — 2026-12-08

- Зафиксирован протокол межустройственной координации в `docs/MLS_DEVICE_REVOCATION_COORDINATION.md`. Это дизайн-контрольная точка, не заявление о реализованной функции.
- Выбран постоянный coordinator по паре conversation + revoked device: короткий TTL опасен, потому что клиент сохраняет следующий ClientState и Remove Commit до сетевой отправки. Истечение lock могло бы позволить второму устройству сформировать другой Commit из той же предыдущей epoch.
- Перед claim клиент обязан проверить локальный MLS leaf/сохранённый outbox, чтобы устройство без соответствующей группы не заблокировало реального владельца состояния. Перенос coordinator разрешён только после server-side revoke прежнего owner и только если Commit ещё не принят.
- Target UUID включается в Ed25519-подпись delivery; Worker должен атомарно связать opaque Commit delivery и durable committed marker. Существующий per-device receipt fan-out затем доставит тот же Commit активным sibling devices.
- Следующий кодовый шаг: D1 migration + подписанный claim endpoint + атомарная фиксация принятого Commit; далее клиентская интеграция и local Worker/D1/Chromium проверки. До этого текущий cleanup остаётся ограниченным vault инициирующего устройства.
- На этой контрольной точке изменены только новый документ и WORK_LOG; Worker, schema, client, main, production и инфраструктура не менялись.

### MLS cross-device revocation coordinator schema — 2026-12-08

- Добавлена D1 migration `0013_mls_device_revocation_coordination.sql`: уникальная запись на conversation + revoked target, единственный coordinator, строго возрастающее поколение claim и бессрочная отметка принятого Commit. У записи намеренно нет time-based TTL и нет FK от delivery id: server retention ciphertext не должен стирать уже достигнутую MLS-epoch rotation.
- SQL guards проверяют revoked target, активного coordinator того же аккаунта и membership переписки; запрещают живую передачу coordinator, повторную смену поколения и изменение уже принятого delivery marker. Отзыв coordinator освобождает только незавершённые claim rows.
- `scripts/check_migration.py` теперь проверяет конкурирующий claim, запрет takeover при активном owner, передачу после revoke, одноразовую фиксацию Commit, сохранение marker после удаления delivery и запрет cross-account/active-target claim.
- Это только D1 schema + её SQLite проверки; Worker endpoint и клиентская подпись будут следующими отдельными шагами.

### MLS Worker-side durable coordinator API — 2026-12-08

- Добавлен подписанный per-device endpoint `POST /api/v1/conversations/:conversationId/mls/device-revocations/:targetDeviceId/claim`. Он разрешает claim только активному устройству аутентифицированного аккаунта, если целевое устройство уже отозвано и аккаунт остаётся участником переписки. Ответ различает `claimed`, `owned_elsewhere` и `committed`.
- В signed request binding для delivery включён UUID отозванного устройства. Worker не принимает этот header для Application/Welcome/Commit с посторонней маршрутизацией; для целевого Remove Commit требуется действующий coordinator для точной пары conversation/target и активный signer, принадлежащий тому же аккаунту.
- Opaque Commit insert, durable coordinator marker и receipts fan-out выполняются внутри одной D1 batch. Для отказанного claim receipts не создаются. Idempotency lookup сверяет цель, устройство-координатора и digest, поэтому иной Commit не может подменить уже принятый пакет.
- Изменён только `src/mls/transport.ts` и журнал. Клиент пока не вызывает новый endpoint; интеграция и Worker transport tests остаются следующими шагами. CI для этого Worker increment ещё не запускался.

### MLS coordinator migration-test correction — 2026-12-08

- CI run #651 (commit ddecbd7) ran 201/201 application tests successfully and exposed one fixture-order issue in the new migration check: device-user-one had already been revoked by the preceding coordinator-transfer test, so it was not a valid example of an active target.
- Corrected the negative fixture to use the still-active device-user-three row as the target. The schema migration itself applied successfully and all preceding coordinator tests reached the final negative case; rerun is attached to the following commit.

### MLS Worker coordinator concurrency tests — 2026-12-08

- Расширен Worker transport harness моделью durable coordinator rows и проверкой signed request binding для целевого отозванного устройства.
- Добавлен тест с двумя отдельно зарегистрированными устройствами одного аккаунта и одной отозванной целью: первый claim становится владельцем, второй получает owned_elsewhere, чужой Commit получает 409 без delivery/receipts, владелец принимает ровно один Commit, sibling получает receipt, отозванная цель — нет, повтор использует тот же delivery, второй Commit блокируется, а повторный claim получает committed.
- Fake DB остаётся только unit harness; следующий контроль — локальный Worker + D1 E2E, где SQL исполняется настоящим SQLite/D1.

### MLS browser transport support for durable device revocation — 2026-12-08

- Browser transport now calls the signed claim endpoint with a device-bound Ed25519 POST proof over the exact conversation/target path, and validates claim status/generation plus committed delivery metadata.
- The optional revocation-target header on `sendDelivery` is accepted only for an unrouted broadcast Commit; its UUID is included in the signed request binding so neither target nor packet type can be altered in transit.
- Worker committed claim responses now state whether the current active device owns the already accepted Commit. This lets a client distinguish its own lost-response retry from another coordinator's canonical Commit without exposing coordinator IDs.
- Added browser transport coverage for claim proof verification and the signed Remove Commit target header. Group-manager integration and local Worker+D1 end-to-end coverage remain in progress.

### MLS group-manager integration with account-wide coordinator — 2026-12-08

- MLS group manager now claims the server-side coordinator after verifying the revoked target's authenticated leaf in a local group and before generating Remove Commit. Devices that lose the claim do not change their ratchet tree or create competing Commit bytes.
- Before transmitting a saved device-removal outbox item, the manager rechecks its durable claim and attaches the revoked target UUID to the signed Commit delivery. If the server reports that this same device's Commit was already accepted after a lost response, it clears only that exact encrypted outbox item without resending; foreign coordinator ownership fails closed and leaves any retry record intact.
- When another active device owns or has committed the removal, this device attempts to sync its inbox and reports an awaiting-coordinator state instead of claiming local success. The inventory refresh now scans revoked devices against the current device's own local vault; other active devices perform their own scan when they next refresh the inventory.
- Updated UI counts and the MLS revoke test harness to assert the target binding is preserved for both initial send and exact retry. This is still eventual discovery on inventory refresh, not a push notification system; real local D1 E2E and CI remain required.

### MLS group-manager test harness correction — 2026-12-08

- CI run #656 executed the browser transport proof tests and Worker coordinator test successfully; 201 of 202 tests passed. One new group-manager assertion failed because the claim counter was scoped inside the fake transport factory rather than the test body.
- Exposed the fake transport's claim counter through a test-owned array. Production code is unchanged in this correction.

### Local Worker + persistent D1 cross-device MLS revocation E2E — 2026-12-08

- Расширен локальный Worker+D1 E2E fixture: два дополнительных активных device sessions одного аккаунта сидируются с отдельными Ed25519 public keys и session cookies.
- Через другого участника переписки оба устройства добавляются в общую MLS-группу собственными KeyPackage/Welcome, затем один target sibling отзывается через реальный `/api/v1/devices/:id/revoke`.
- Выбранное второе устройство запускает `removeDeviceFromConversations`; тест проверяет один target-bound Commit, отправленный именно его подписанной сессией. Основное устройство получает committed/owned-by-other result, применяет canonical Commit из inbox и не создаёт второй пакет. Другой участник также получает Commit; отозванная сессия больше не может poll.
- Этот E2E использует настоящий локальный Wrangler Worker и SQLite-backed D1, а не только fake transport map. Проверка ещё должна пройти CI на текущем HEAD.

### Local D1 cross-device E2E phase markers — 2026-12-08

- CI run #658 passed migration checks, typecheck, unit/protocol tests (202/202), Worker dry-run bundle and started the real local Worker + D1 scenario. The new multi-device sub-flow exposed `ValidationError: Cannot process message, epoch too old` during MLS inbox processing.
- Added narrow phase markers to the local E2E so the next run identifies exactly which simulated device is processing the stale-epoch packet. No product logic or MLS validation has been weakened.

### Local D1 sibling-device registration order correction — 2026-12-08

- Root cause of CI #658: both simulated sibling device rows were seeded before the initial MLS conversation. The not-yet-joined second sibling therefore received a per-device Commit receipt from the earlier invitation that added the first sibling, then attempted to process that obsolete epoch after its later Welcome.
- Updated the E2E fixture to create each sibling's D1 device/session row only immediately before its own KeyPackage publication and targeted Welcome. This matches the real registration/join order and preserves strict MLS epoch checks.
- Diagnostic phase markers remain so any further issue is localized to the exact device/action.

### Local D1 E2E sibling seed reference correction — 2026-12-08

- Исправлена передача объекта sibling device в тестовый account context: отложенный D1 seed читает его signing public key/fingerprint/session hash через этот явный test-only reference. Production-код не затронут.

### MLS removal now synchronizes the group before coordinator claim — 2026-12-08

- Hardened `removeDeviceFromConversations`: every local conversation group processes pending MLS inbox deliveries before inspecting target leaves and claiming the server coordinator. This prevents a stale ClientState from constructing a Remove Commit from an obsolete epoch after another participant has recently committed a membership change.
- The real local Worker + persistent D1 E2E now deliberately leaves the elected sibling coordinator one epoch behind after the target device joins. Its cleanup path must catch up from the inbox before creating the target-bound Remove Commit.
- This is a production client safety correction plus an E2E ordering assertion; CI for the updated HEAD is required before calling the increment verified.

### Historical MLS credential validation for already-delivered invitations — 2026-12-08

- CI #662 exposed a valid historical-membership case: an active sibling device can lag behind a Commit which invited a device that has since been revoked. A blanket active-only credential lookup wrongly prevented the sibling from catching up before creating its Remove Commit.
- Added a narrowly scoped historical validation path. Client processing of a concrete MLS transport delivery supplies that delivery UUID with a device-signed request. Worker derives the only permitted revoked device from the immutable `mls_delivery_exclusions` row, requires the active requester to have a delivery receipt, requires a Commit delivery created before the target's `revoked_at`, and validates the credential's exact registered signing key. The client cannot choose the historical device ID.
- The general credential path remains active-only. An unrelated revoked device, a mismatched public key, a request without the signed historical delivery context, or a delivery after revocation remains rejected. Credential updates still require an active matching old credential.
- Added authentication-service tests for the exact-target exception and fail-closed cases. Next increment wires the signed delivery context from client `processMessage`, then reruns local Worker+D1 and the full CI.

### Device-signed historical MLS validation is bound to the packet being processed — 2026-12-08

- Browser `MlsAuthenticationService` now supports an optional historical-delivery scope. Only the exact `processIncomingDelivery/syncInbox` call receives a per-message auth service instance; unrelated concurrent group sessions and ordinary validation keep the active-only path.
- While processing a received transport delivery, the client includes that delivery UUID in the validation request and signs the full request body with the active device's Ed25519 key. The Worker verifies the device proof and nonce before deriving the one allowed historical target from D1.
- Added client tests proving the historical request is device-signed and delivery-bound, while ordinary MLS credential validation sends no bypass metadata.

### Historical MLS validation type and same-millisecond ordering correction — 2026-12-08

- Narrowed the parsed historical delivery UUID to a validated string before passing it to D1, fixing the TypeScript failure reported by CI #663.
- The historical proof query accepts an invitation Commit with `created_at <= revoked_at`. Both values are millisecond timestamps; equality is possible when a valid invitation and subsequent revoke occur within one millisecond. The delivery route itself requires the KeyPackage target to be active at Commit acceptance, so equality does not permit a new post-revocation invitation.
- Restored multiline formatting for all `createGroupSession` call sites; no functional change in that formatting correction.

### Preserve original JSON bytes for historical device-proof verification — 2026-12-08

- Fixed credential handler request-body handling: clone the untouched request before `readJsonObject` consumes the original body. The JSON reader enforces the 32 KiB limit first; only the validated historical-request branch reads the clone to calculate the exact Ed25519 body digest.
- This keeps the signed-body proof verifiable without re-reading an already-consumed Request or allocating an unbounded body before the request-size guard.

### MLS credential-route fake D1 fixture — 2026-12-08

- CI #666 на HEAD `15bb544` запустил новые historical-credential tests успешно, но один существующий Worker route test получил `credential_rejected`: его fake D1 возвращал только `device_uuid`, без `revoked_at: null`, хотя реальный D1 возвращает это поле для активного устройства.
- Обновлена только тестовая заглушка, чтобы соответствовать расширенному запросу `REGISTERED_DEVICE_QUERY`. Production-поведение и правила credential validation не ослаблялись.

### Bind historical credential exception to exact MLS ciphertext — 2026-12-08

- CI #667 passed all 205 unit/protocol tests and type/build checks, then local Worker+D1 E2E exposed that the credential handler rejected ordinary active-only Commit deliveries whenever a historical delivery context was present but there was no revoked invitee in its exclusion row.
- Changed no-match behavior to continue through the ordinary active-only credential validator. This keeps every non-historical delivery strict while allowing routine Commit processing.
- Strengthened the historical exception: request now includes conversation UUID and the exact message SHA-256; both are included in the device-signed request body. Worker requires the delivery UUID, conversation UUID, and D1 `payload_sha256` to match, as well as a pre-revocation invitation exclusion and a receipt for the active requester. It derives the one allowed historical device UUID only from D1.
- Browser verifies that re-encoded incoming MLS message bytes hash to the transport digest before using this context; the digest originates from the polled D1 payload and transport has already verified payload bytes against it. This prevents using an old invitation delivery ID to validate a different Commit.
- CI #667 result: 205/205 tests passed, migrations and Worker dry-run passed; real D1 E2E then failed on the ordinary-Commit fallback. The follow-up fixes are saved for a new full run.

### Preserve exact incoming MLS delivery bytes and test digest fidelity — 2026-12-08

- CI #668 passed 204/205 tests; one manager test fixture supplied placeholder digest strings instead of SHA-256 for its polled ciphertext. Production transport already verifies that digest against exact opaque bytes.
- `syncInbox` now passes the original transport byte array into `processIncomingInternal`, which copies it before the delivery buffer is wiped and uses those exact bytes for inbox identity, SHA-256 binding and the device-signed historical credential request. It no longer relies on decode/re-encode reproducing the original TLS serialization.
- Corrected both polled test fixtures to compute SHA-256 from the exact delivery bytes.
- Updated the D1 E2E expectation for the second active device: because it synchronizes its inbox before scanning, the canonical Remove Commit is already applied and the target leaf is absent; the correct assertion is zero local removal Commit, with exactly one server-accepted Commit overall.

### Cross-device MLS revocation coordination verified — 2026-12-08

- Code checkpoint `92978c28eb6fd43b0dccbfc989fb4b6ce8f724c3` passed GitHub Actions CI #669 (`47992172511`): 205/205 tests, TypeScript, migration checks, Wrangler Worker dry-run, local Worker + persistent D1, Chromium PWA E2E.
- Real local Worker + D1 cross-device scenario passed: two sibling devices joined the same MLS group; elected coordinator was intentionally one epoch behind; after the target sibling was revoked it synchronized the exact invitation Commit using the server-authorized historical credential path, emitted one target-bound Remove Commit, and the second active device applied that canonical Commit before its local leaf scan. No competing Commit was created; revoked polling was denied.
- Fresh-device MLS rejoin, second-browser read-only history restore, MLS history backup API / D1 revision-CAS, and local Chromium PWA E2E also passed.
- PR #1 remains Draft and unmerged. `main` remains `16ac1d585d3ec10473827c672263cfa67d96c4c7`; production Worker/D1, secrets, DNS and infrastructure were not changed.
- Separate Cloudflare check `Workers Builds: sky-messenger` for the same code checkpoint completed with `failure`. GitHub's check output exposes only build ID `a8dfa973-65d2-448e-b7db-c492a200e43a` and the Cloudflare Dashboard details link, with no error text or annotations. This is unresolved and must be inspected in Cloudflare before any merge/release; do not infer production deployment state from the stale bot comment for an older commit.


### MLS per-device read receipts implemented and CI-verified — 2026-12-08

- Added device-signed POST /api/v1/conversations/{conversationId}/mls/read. It only marks application deliveries already acknowledged as delivered by the requesting active device; repeated calls preserve the first read timestamp. The Worker does not receive or decrypt message content.
- Added device-signed GET /api/v1/conversations/{conversationId}/mls/message-receipts?ids=... for the sender's own application messages. It returns counts by recipient account (not by physical device), excluding revoked devices and non-members. Requests are limited to 100 unique message IDs.
- The PWA marks delivered inbound application messages read while the conversation is open and the page is visible. Live outbound messages display sent/delivered/read state; archived history remains read-only. Receipt metadata failures do not block message rendering.
- The existing mls_device_delivery_receipts.read_at column was reused; no migration or schema change was needed. Both endpoints reuse the existing delivery-poll rate-limit action because mls_rate_limits.action has a closed CHECK allow-list. The initial CI failure on the intermediate implementation exposed this constraint; the final implementation uses only the allowed action and passed CI.
- Added a signed Worker route test covering per-device marking, idempotency, multi-device account aggregation, and exclusion of MLS Commit packets. Extended scripts/test-local-worker-mls-e2e.mjs to exercise read marking and sender-visible aggregation against a real local Worker + persistent D1 database.
- Final code checkpoint 28749acde443d893cf63b39acb7fd998a9d7a75e passed GitHub Actions CI #673 (47996020323): 206/206 tests, 0 failures; TypeScript, migration checks, Wrangler Worker dry-run, local Worker + persistent D1 E2E, recovery/rejoin/history backup E2E, and local Chromium PWA E2E passed.
- PR #1 remains Draft and unmerged. main remains 16ac1d585d3ec10473827c672263cfa67d96c4c7. No production Worker/D1, secrets, DNS, Workers Build settings, or infrastructure were changed.
- Separate Cloudflare Workers Builds: sky-messenger check for this exact code checkpoint completed with failure. Its current build ID is bb73b39d-a097-4118-9193-9ccfe0cf7f72; GitHub exposes only the build ID and Dashboard details URL, not diagnostics. This remains a release blocker; do not infer production deployment state. Inspect the Cloudflare build log before considering merge/release.



### MLS unread conversation counts and persistent PWA badges — 2026-12-08

- Added device-signed GET /api/v1/mls/unread-counts. The Worker counts unexpired inbound application deliveries in conversations where the requesting account is a member, at least one active account device has received the delivery, and no active account device has marked it read.
- Unread state is account-scoped: a read receipt from any active device clears the unread count for that account. Revoked devices do not count as active delivery/read devices. The route returns only conversation IDs and counts, never message content.
- PWA conversation buttons now display unread-count badges. Counts load after the conversation list and refresh every 15 seconds while an active device session exists and the page is visible, including when the user stays on the list without opening a conversation. The independent timer is cleared on device replacement, logout and pagehide.
- Added Worker route assertions for the 1 -> 0 unread transition and a persistent local Worker + D1 E2E assertion for the same transition. CI #675 on code checkpoint 305a52237fc35429314972d12980b5c8171a8947 passed 206/206 tests; CI #676 on code checkpoint 53d71cd9e1dc14138de495e36e59133c086394fb also passed 206/206 tests, TypeScript, migrations, Wrangler dry-run, local Worker + persistent D1 and Chromium PWA E2E.
- PR #1 remains Draft and unmerged. main remains 16ac1d585d3ec10473827c672263cfa67d96c4c7. No production Worker/D1, secrets, DNS, Workers Build settings, or infrastructure were changed.
- Separate Cloudflare Workers Builds: sky-messenger check for code checkpoint 53d71cd9e1dc14138de495e36e59133c086394fb completed with failure. Build ID: b5a6af6e-6ddc-4ef4-a554-153f726309af. GitHub exposes only the build ID and Dashboard details URL, not diagnostics. This remains a release blocker; do not infer production deployment state.



### Android POC handle encoding aligned with the TypeScript MLS contract — 2026-12-08

- Added `NativeMlsKeyHandleCodec.kt` implementing the exact 39-byte `SKYKH` magic/version + device-signing purpose + 32-byte random ID format defined in `src/client/mls-native-key-handles.ts`.
- Updated the isolated harness to persist and restore this encoded handle, verify encode/decode round-trip before saving, and continue testing exact account/device-scoped alias resolution. No production bridge, Capacitor plugin, Worker API or product APK was added.
- Compiled the codec with Kotlin/JVM and ran positive round-trip plus negative malformed magic, unsupported purpose, all-zero ID and wrong-length checks: PASS. This does not substitute for the Android Gradle build or a physical-device KeyMint test.
- Next: connect the same codec to an actual Android native bridge contract and get the isolated Gradle workflow run plus physical-device persistence/security-level evidence. Stage 2 remains in progress.


### Android S24 FE KeyInfo lookup failure diagnosed and corrected — 2026-12-08

- Recovered the prior physical-device report from the conversation history: Samsung Galaxy S24 FE (user reported Android 17) showed `native_key_security_level_unavailable` after Generate test identity. The previous harness hid the underlying Java exception and only displayed the wrapper code.
- Source diagnosis: Ed25519 keys are generated through the CTS-tested `KeyPairGenerator.EC` + `ECGenParameterSpec("ed25519")` route; Android's `AndroidKeyStoreEdECPrivateKey` reports algorithm `EdDSA`. AOSP AndroidKeyStore publishes `KeyFactory.EC` (and newer branches additionally `ED25519`) but no `EdDSA` factory; its shared `AndroidKeyStoreKeyFactorySpi` returns `KeyInfo` for any AndroidKeyStore private key without matching the key algorithm to the selected factory. Thus requesting `KeyFactory.getInstance(privateKey.algorithm, "AndroidKeyStore")` can fail at provider lookup before reading KeyInfo. This is the likely source-level cause of the reported wrapper error, but the original physical-device run did not retain the nested cause, so the exact exception remains unconfirmed until a fresh APK is tested. This is not evidence that the S24 FE lacks hardware-backed Ed25519.
- Fixed KeyInfo inspection to use the registered `EC` KeyFactory for the EC-generated AndroidKeyStore key. No key export, software fallback, or change to the security-level classification.
- Improved the isolated harness failure screen to show a bounded exception-cause chain (up to four causes, each message truncated) so any remaining device/provider error is actionable.
- Updated `android-poc/README.md` with the provider-algorithm explanation.
- Commits: `0767e842891888ad3c0dd8c50f21df4eaf04c950` (KeyInfo lookup fix), `6e94eed98339beb566c68df15c85045fdf37e1fb` (diagnostics), `f1c23a1a4ad8a6c74f9a65d1b0891f5d2770c3c5` (documentation).
- Verification boundary: source commits are saved. The Android Gradle workflow is manual-only and no workflow-dispatch action is available in this session; no new APK or physical-device retest has yet been produced. Do not mark the Samsung test passed until a fresh APK is built and the user repeats Generate/Restore and reports the displayed security level.
- Follow-up source cleanup: corrected the failure-screen newline escaping and Kotlin interpolation; final diagnostic text now renders readable cause lines rather than literal escape sequences. Commits `4317bd151aa99acd92797f112b1ae89e5afab323` and `44f7b8b61dd193d83118bbd86959ef805f3d2b9a`.
- Follow-up source review against AOSP: confirmed `AndroidKeyStoreEdECPrivateKey` reports `EdDSA`, the provider does not publish `KeyFactory.EdDSA`, and the shared KeyFactory SPI handles `KeyInfo` for all AndroidKeyStore asymmetric private-key classes. Some newer Android branches additionally register `KeyFactory.ED25519`; `KeyFactory.EC` remains registered and is the compatibility path for this app's minSdk 33. Updated code comments and README so they no longer incorrectly imply that all Android versions register only EC/RSA.


### Samsung S24 FE Android Keystore physical-device checks — 2026-12-08

- Built the updated isolated POC from feature commit `ad7d72a528008972b3dba256e3240c1e16d4f381` with Android Keystore workflow run #48 (`48034666170`): Gradle assembleDebug and artifact upload both succeeded. Artifact `16156107825`, `sky-android-keystore-poc-debug-apk`, SHA-256 `4bd339931102dca656b9a054b5664c512b9fa551a861b8c248c5db00666a10b0`.
- On the user's Samsung Galaxy S24 FE (user-reported Android 17), Generate test identity returned SUCCESS; the app reported successful alias reload, successful local verification of the device-registration payload signature, `securityLevel=trusted-environment`, `hardwareBacked=true`, and `Private-key bytes exported: NO`.
- Restore was first checked while the app had only been backgrounded, then repeated after the user force-stopped the app from Android Settings and relaunched it. The forced-stop/relaunch restore again returned the same SUCCESS result. Per MainActivity, this verifies the saved opaque handle and public-key match, a new local registration-payload signing/verification operation, actual KeyInfo inspection, and rejection of the handle under a different account scope.
- This is physical-device evidence that the Keystore alias + test-only SharedPreferences handle/public-key record survive force-stop/process termination and app relaunch on this device. The later full-device-reboot test is recorded in the following subsection and also passed. This is not a real HTTP/Worker registration, a production Capacitor plugin integration, or a full Android product-app validation; those gates remain open.
- Workflow adjustment: `.github/workflows/android-keystore-poc.yml` now triggers on a push to `feature/account-registration` only when that workflow file itself changes, while retaining `workflow_dispatch`. This was needed because manual dispatch requires the workflow to exist on the repository default branch; ordinary source updates do not trigger this APK build. No changes were made to `main` or production.


### Samsung S24 FE Android Keystore persistence after full device reboot — 2026-12-08

- After the successful force-stop/relaunch check, the user rebooted the Samsung Galaxy S24 FE and opened the isolated SKY AndroidKeyStore POC again.
- The user reports that **Restore saved identity and sign** again returned `Result: SUCCESS` with the same displayed values: saved identity/handle restored, device-registration payload signature verification successful, wrong account scope rejected, `securityLevel=trusted-environment`, `hardwareBacked=true`, and private-key bytes exported: `NO`.
- Per the inspected `MainActivity.kt` restore path, SUCCESS means the 39-byte opaque handle was decoded from test-only SharedPreferences, the restored public key matched the saved public key, a fresh local registration payload was signed and verified, `KeyInfo` was inspected, and use under a different account scope was rejected.
- This is user-reported physical-device evidence of handle/alias recovery after a full device reboot on this S24 FE. Together with the preceding force-stop test, the standalone POC persistence test gate for process termination and reboot is now passed on this one device. It is not a real Worker HTTP registration, production Capacitor plugin integration, Android product-app validation, or multi-device compatibility proof.
- The user also mentioned seeing the text `Content null`. That string is not emitted by the current POC `MainActivity.kt`; its source/context is not yet identified and must not be interpreted as a successful server response or as a Keystore result without seeing where it appears.


### TypeScript adapter for the native Capacitor MLS-key bridge — 2026-12-08

- Added `src/client/capacitor-mls-key-bridge.ts`. It adapts the existing `NativeMlsKeyBridge` contract to an injected JSON-only Capacitor plugin surface for generate, sign, inspect and delete. The module has no direct Capacitor package import and is not wired into the browser/PWA runtime.
- Binary public keys, signatures and signing messages cross the JSON boundary as canonical base64url strings. The adapter checks account/device scope, 39-byte opaque handle metadata, exact Ed25519 public-key/signature lengths, message size limits and consistency between KeyInfo security level and `hardwareBacked`. It never accepts or returns raw private-key bytes or KeyStore aliases.
- If a native generate response is malformed after a handle has been returned, the adapter attempts to delete the newly-created native alias before surfacing the validation failure.
- Added six focused tests covering all four bridge operations, malformed-generation cleanup, inconsistent hardware metadata, invalid scope, malformed handles, oversized messages and signature-length validation. All six pass.
- GitHub Actions CI #697 (`48039336632`) for feature commit `86c5dfe2d075bf21f76fd24c2658785001850131` completed SUCCESS: **212/212 Node tests, 0 failures**, TypeScript, migration checks, Wrangler Worker dry-run, local Worker + persistent D1 MLS and OPAQUE E2E, and Chromium PWA E2E.
- This is the TypeScript transport adapter and contract test only. No Capacitor runtime/package, Kotlin Capacitor plugin, product Android project, network registration or active PWA wiring was added. Existing browser device registration remains unchanged. The native APK POC remains isolated.
- Next technical increment: implement and test the isolated Kotlin Capacitor plugin against the same JSON/base64url contract, then exercise the bridge from a locally bundled POC WebView. Keep the Capacitor dependency inside the isolated POC; do not change root PWA packages, production Worker, D1, secrets, DNS or `main`.

### Isolated Capacitor WebView ↔ Kotlin AndroidKeyStore bridge built — 2026-12-08

- Added `SkyNativeMlsKeyPlugin.kt`, a Capacitor 9.1.1 plugin exposing only `generateKeyPair`, `sign`, `inspect` and `delete` through `@CapacitorPlugin`. The plugin calls the existing `SkyDeviceSigningKeyStore`; only an opaque handle, public key, signature, bounded message and KeyInfo metadata cross the JSON/base64url bridge. Native aliases and private-key bytes remain in Kotlin/AndroidKeyStore.
- Converted the isolated Android POC to a minimal Capacitor `BridgeActivity` shell. Local HTML/CSS/JavaScript assets are packaged into the APK; the page invokes `registerPlugin("SkyNativeMlsKey")` and the existing TypeScript `createCapacitorNativeMlsKeyBridge` adapter. It performs generate/sign/inspect/delete, verifies a native Ed25519 signature in WebView WebCrypto, checks wrong-account scope rejection and confirms deleted handles fail closed. It makes no HTTP/Worker requests.
- Added Capacitor dependencies only under `android-poc/` (`@capacitor/android` and `@capacitor/core` 9.1.1); the root PWA package/toolchain and active browser device manager were not modified. The new app uses package ID `com.sky.messenger.keystorepoc.bridge` so it installs side-by-side with the earlier standalone test app and does not replace its data.
- The isolated Android workflow now uses Node 24, JDK 21, Android SDK 37.0 / Build Tools 37.0.0, Gradle 9.8.2 and AGP 9.4.1. API 37's SDK package name is `platforms;android-37.0`; a local SDK directory alias is added for AGP lookup. The workflow triggers only when the isolated Android POC, Android workflow or TypeScript bridge adapter changes on `feature/account-registration`, plus manual dispatch; ordinary PWA source changes do not consume Android build minutes.
- Android Keystore POC Actions run #51 (`48042300541`) on feature commit `816d713514f7d9b5752c3287a7b462dcd4295b33` completed SUCCESS. Gradle `:app:compileDebugKotlin` and `:app:assembleDebug` passed, and the artifact uploaded successfully: ID `16159536839`, `sky-android-keystore-poc-debug-apk`, ZIP digest `sha256:169fea46ae3da9ee80559796a71cad6d2186d8d1fa7ffb1fa182dc46edf873ea`. The extracted APK is 10,398,644 bytes; downloaded APK SHA-256 `8733a019f1772c203f6c4e842b7d453e00085c40a1fa004250982b9ebc1ea929`. APK inspection confirms it contains the bundled Capacitor core, local POC HTML, JavaScript and compiled TypeScript bridge adapter.
- Full project CI #700 (`48042311507`) for the same commit completed SUCCESS: **212/212 Node tests, 0 failures**, TypeScript, migration checks, Wrangler Worker dry-run, local Worker + persistent D1 MLS and OPAQUE E2E, and Chromium PWA E2E.
- Verification boundary: this is a successful Android compile/package and an inspectable local WebView bridge build; it has not yet been installed or exercised on a physical Samsung through the JavaScript→Capacitor→Kotlin path. Next test this new side-by-side APK on the S24 FE, including WebView signature verification, KeyInfo, wrong-scope rejection, restore after force-stop/reboot and delete/missing-handle. Actual Worker HTTP registration, product PWA integration and Android↔PWA MLS interoperability remain open. No change was made to `main`, production Worker/D1, secrets, DNS or paid infrastructure.

### Capacitor WebView → Kotlin → AndroidKeyStore bridge проверен на Samsung S24 FE — 2026-12-08

- Изолированный APK POC №54 собран в GitHub Actions run #54 (`48051519667`): SUCCESS; артефакт ID `16164445555`. Отдельный проектный CI #703 (`48051528138`) на том же source commit `8c0b1279065faaa3dbbbd52221c435efe66fea8e` завершился SUCCESS.
- APK №54 содержит ранний диагностический bootstrap и полный отчёт о WebView/JavaScript, Capacitor plugin proxy, Android release/API/model, AndroidKeyStore provider checks, этап операции, полный error stack/cause, а также кнопку копирования диагностики. Диагностика не включает приватный ключ, alias, подпись или account/device identifiers.
- Причина прежнего наблюдения `gu is not defined` оказалась не подтверждённой ошибкой исходного JS: пользователь обнаружил, что Android фактически не обновил приложение. После удаления старой версии и чистой установки APK №54 кнопка Generate test identity вернула SUCCESS.
- Затем Restore saved identity and sign вернул SUCCESS с тем же handle prefix после повторного открытия приложения. Пользователь также сообщил, что дополнительная проверка на телефоне прошла успешно. Эти результаты подтверждают физический JS → Capacitor → Kotlin → AndroidKeyStore путь для проверенных Generate/Restore сценариев на Samsung Galaxy S24 FE.
- Граница доказательства: это локальная подпись и проверка подписи в WebView; APK POC не отправляет HTTP/Worker registration requests. Не считать это подтверждением реальной регистрации на Worker, готовой интеграции в основной PWA-клиент или Android↔browser MLS conversation interoperability. Delete/missing-handle физический сценарий и интеграция native handle в product device-registration/encrypted vault path остаются открытыми.
- APK №54 — последний Android POC build на текущем шаге. Не создавать следующие APK ради разработки UI/Worker/MLS функций: root PWA и локальные Worker+D1 сценарии проверяются через browser/CI; следующий Android build только после интеграции нативного адаптера в продукт и закрытия browser-side gates, одним согласованным контрольным выпуском.
- Рабочая ветка остаётся `feature/account-registration`, PR #1 остаётся Draft и не слит. `main` остаётся `16ac1d585d3ec10473827c672263cfa67d96c4c7`. Production Worker/D1, secrets, DNS, платные ресурсы и инфраструктура не менялись.

#### Предлагаемая следующая вертикальная цель

Сначала подтвердить пользовательский browser-to-browser сценарий на двух независимых аккаунтах/браузерных контекстах: вход, добавление контакта, direct MLS conversation, отправка/получение в обе стороны, reload/restore и offline retry. Затем подключить уже проверенный Android native signing bridge к существующему product device-registration и encrypted device-record v2, сохранив browser provider без изменений. После тестов Android shell должен загружать тот же Vite `dist` из локальных assets; APK создавать только для интеграционной проверки на телефоне, а не для каждого изменения UI/API. Полный объём 23-этапной спецификации не сокращается: это первый сквозной срез, а не отказ от остальных функций.


### Wrangler build wiring and Cloudflare CI checkpoint — 2026-12-08

- На feature-ветке создан commit `48dc468f4d9bb3f0dbb2128bbe64f0bedb3abc37` (`fix: build PWA assets as part of Wrangler deploy`). Изменены ровно `package.json` и `wrangler.jsonc`: скрипты deploy/worker:check/worker:dev больше не запускают Vite build второй раз, а Wrangler build.command задаёт `npm run build` перед прямым deploy/dev.
- GitHub Actions PR run #713 (`48059521214`) для этого SHA завершился SUCCESS 2026-12-08 12:29:38 UTC. Успешны установка Chromium, проверка локального Worker + persistent local D1, полный type/protocol/route/Worker dry-run check. Run #712 для родительского SHA также завершился SUCCESS.
- Отдельный Cloudflare Workers Builds check для #713 завершился FAILURE (build ID `747faaba-0776-40d3-964b-250246af72ba`); доступный GitHub check не содержит лога причины. Пользователь сообщил 2026-12-08, что сохранил Build command в Cloudflare Dashboard. По актуальной документации Cloudflare сохранённые Build settings применяются при следующей сборке или retry; текущий зафиксированный check относится к сборке, запущенной до подтверждения retry на новых настройках.
- Production URL ранее вернул пользователю `/api/v1/status` со stage `bootstrap` и всеми features=false. Проверка URL из внешней среды инструментами не удалась; не объявлять Worker обновлённым до ручного/доступного подтверждения нового /status.
- Важно: `main` остаётся `16ac1d585d3ec10473827c672263cfa67d96c4c7`, PR #1 остаётся Draft/open, feature HEAD на момент записи — `48dc468...`. Production Worker/D1/secrets/DNS не менялись этим checkpoint.
- Авторизация в feature требует production D1 binding и миграций, Worker Secrets `OPAQUE_SERVER_SETUP`, `OPAQUE_DUMMY_REGISTRATION_RECORD`, `AUTH_INDEX_SECRET`, `OWNER_BOOTSTRAP_TOKEN`, а также клиентский build-time pin `VITE_OPAQUE_SERVER_PUBLIC_KEY`. Сначала владелец создаёт первый production аккаунт с ID 1 и ролью owner; не запускать тестовую регистрацию в production и не включать публичную регистрацию до согласованной проверки этих зависимостей.
- Следующий проверяемый шаг: Cloudflare Dashboard → Workers & Pages → sky-messenger → Settings → Build: подтвердить Build command `npm run build`, Deploy command `npx wrangler deploy`, затем выполнить Retry последней упавшей сборки и проверить новый check/deploy + `/api/v1/status`. Не сливать PR в `main` ради retry и не мигрировать production D1 до проверки целевой базы и сохранённой резервной копии.


### Исправление Cloudflare Worker Preview build — 2026-12-08

- По предоставленному пользователем логу установлена точная причина: Cloudflare выполнял Preview command `npx wrangler preview` на рабочей feature-ветке; команда завершалась ошибкой отсутствующего `previews` block. Это ожидаемый preview flow для ветки, отличной от production branch `main`, а не неверный production Deploy command. Production deploy по умолчанию остаётся `npx wrangler deploy`.
- Согласно Cloudflare Workers Previews documentation, Preview настройки не наследуют production bindings/secrets; пустой `previews: {}` допустим, когда Worker использует только top-level settings и assets и не требует preview-specific bindings. Добавлен пустой `previews` block в `wrangler.jsonc`; top-level ASSETS/compatibility остаются без изменений. Это позволит Preview отдать интерфейс без подключения к production D1 или секретам.
- Пользовательские Preview не предназначены для настоящей регистрации: пока отдельная тестовая D1 и preview secrets не настроены, API остаётся закрытым. Не копировать в Preview OWNER_BOOTSTRAP_TOKEN или production auth secrets. Первый production аккаунт владельца создаётся только на production базе после отдельной проверки D1/секретов/pin.
- Следующий шаг: дождаться GitHub Actions CI и нового Cloudflare Preview build; проверить опубликованный Preview URL, `/api/v1/status` и убедиться, что он не пишет в production. Production Worker и `main` не должны меняться на этом этапе.


### Явное включение workers.dev адреса для Cloudflare Preview — 2026-12-08

- Cloudflare Preview build для commit `21703cc8fcbf5bca04e7547386c86f783b703ede` завершился SUCCESS, но публичный Preview host отдельно настраивается от production workers.dev.
- В `wrangler.jsonc` добавлен `preview_urls: true` согласно Cloudflare Previews Custom Domains documentation. Это включает workers.dev адрес только для Preview; production host и production branch не меняются.
- Preview продолжает иметь пустой `previews` block и не получает production D1/secrets. Он подходит для просмотра PWA UI, но настоящая регистрация будет закрыта до безопасной настройки отдельной тестовой или production auth среды.
- Следующий шаг: дождаться очередной Cloudflare Preview build и получить/проверить её preview URL. Нельзя пробовать регистрацию через Preview в качестве production-владельца.


### Руководство по безопасному включению production-регистрации — 2026-12-08

- Создан `docs/PRODUCTION_ENABLEMENT.md` с пошаговыми обязательными зависимостями: production D1, binding `DB`, полный набор миграций 0001–0013, OPAQUE setup/dummy record/HMAC secret, owner bootstrap token, production build-time pin `VITE_OPAQUE_SERVER_PUBLIC_KEY` и runtime `AUTH_ENABLED=true`.
- Зафиксировано разделение production и Worker Preview: Preview не наследует production resources/secrets; его нельзя использовать для реального первого owner-аккаунта. Production owner token должен использоваться только при твоей первой production-регистрации.
- Граница текущей готовности: PWA UI и OPAQUE client flow присутствуют в feature branch, Cloudflare Preview build успешен; production D1 binding/secrets/build pin/AUTH_ENABLED не подтверждены. Поэтому кнопка регистрации остаётся намеренно fail-closed.
- Никакие production resources, Worker, `main`, секреты, DNS или существующие базы не менялись.


### Подключение изолированной D1 к Cloudflare Preview — 2026-12-08

- Пользователь создал отдельную D1 `sky-messenger-preview-db` и передал её database_id: `d751f63c-7e41-44ea-984e-986937988773`. ID используется только как идентификатор ресурса; это не секрет.
- До изменений повторно прочитаны текущие `wrangler.jsonc`, `migrations/0001_auth.sql`, `src/env.ts`, `package.json` и руководство `docs/PRODUCTION_ENABLEMENT.md`. Runtime требует binding с именем `DB`; миграционная история проекта содержит файлы `0001_auth.sql`–`0013_mls_device_revocation_coordination.sql`.
- Обновлён только Preview-блок `wrangler.jsonc`: добавлен `previews.d1_databases` с binding `DB`, именем `sky-messenger-preview-db` и переданным UUID. Top-level production-конфигурация не получила `d1_databases` и не изменилась.
- Создан `wrangler.preview-migrations.jsonc` с отдельной верхнеуровневой миграционной целью `PREVIEW_DB`, тем же тестовым UUID и `migrations_dir: migrations`. Это нужно, чтобы удалённые миграции не могли случайно обратиться к production binding.
- Изменения сохранены отдельными GitHub-коммитами: `21b6befc891cbccf1508b9823f47047c3d0dec3f` (Preview binding) и `4ea299ccb84141c5b9aedfa3689260621cc423c9` (конфиг миграций).
- Миграции в D1 пока НЕ применены; удалённая D1 и Cloudflare Preview не проверены после этих коммитов. Следующий безопасный шаг — выполнить `npx wrangler d1 migrations apply PREVIEW_DB --remote --config wrangler.preview-migrations.jsonc`, проверить список миграций, затем настроить только отдельные Preview auth secrets и клиентский публичный OPAQUE pin. Не копировать в Preview production owner token или production OPAQUE secrets.
- `main`, PR merge state, production Worker/D1 bindings/secrets, production deployment, DNS и production данные не менялись. Не считать регистрацию включённой до применения миграций и настройки оставшихся Preview dependencies.


### Подготовка защищённого ручного запуска миграций тестовой D1 — 2026-12-08

- Пользователь подтвердил создание GitHub Repository Secret с именем `CLOUDFLARE_API_TOKEN`. Значение секрета не запрашивалось в чат, не читалось и не записывалось в репозиторий.
- В `wrangler.preview-migrations.jsonc` закреплён известный account ID Cloudflare `34840354b98b0f4caf4017be274a15f2`; конфиг содержит только binding `PREVIEW_DB`, database name `sky-messenger-preview-db`, UUID `d751f63c-7e41-44ea-984e-986937988773` и `migrations_dir: migrations`.
- В `.github/workflows/ci.yml` рабочей ветки добавлен отдельный job `migrate_preview_d1`, который требует успешного `verify`, проверяет account ID, имя, UUID и migrations_dir, затем делает migrations list → apply → list через `wrangler d1 migrations apply PREVIEW_DB --remote --config wrangler.preview-migrations.jsonc`. Токен передаётся только переменной окружения этого шага.
- Условия запуска job ограничены `workflow_dispatch` и точной ref `refs/heads/feature/account-registration`. Ветка `main` остаётся без изменений; production database ID и binding отсутствуют в миграционном конфиге. PR/Draft workflow из base branch не запускает этот job автоматически; пользователь должен выбрать рабочую ветку в GitHub Actions → CI → Run workflow.
- Первый отдельный push-trigger workflow был создан как промежуточный вариант, но не дал GitHub Actions run через текущую GitHub-интеграцию и был удалён. Итоговый job консолидирован в существующий CI workflow, который уже содержит `workflow_dispatch` в `main`; это позволяет вызвать версию workflow с feature-ветки без изменения `main`.
- Обновлённые коммиты: `b57b845c05ce5d555309a7920b0f2f4fbb4639ba` (account_id в миграционном конфиге), `7f25bb27e070b6a54432ecfe90610eaddf68d33b` (удаление промежуточного push workflow), `ed6f8d5594e4861b58dabc99f40e12b3a3fad6ab` (добавление миграционного job), `7640147c2e9f58489ef0e49e89da3e1d8f6b8003` (manual-dispatch guard), `0b004f8cb31ff9beeb0d9ac5422f3198cc0a3054` (Wrangler CLI использует binding `PREVIEW_DB`).
- CI PR runs #724 (`48065401720`) и #725 (`48065997666`) отменены последующими коммитами до завершения; run #726 (`48066048117`) для последнего workflow/config change проверяется отдельно. Полный remote migration job ещё не запускался; ни одна миграция пока не применена, валидность Cloudflare token ещё не подтверждена.
- Следующее действие: открыть `https://github.com/cobaltdaniil-byte/sky-messenger/actions/workflows/ci.yml`, выбрать branch `feature/account-registration`, нажать `Run workflow`. Дождаться успешного verify job и результата `Apply migrations to isolated Preview D1`; затем проверить final list (все migration-файлы применены). Production Worker/D1/secrets/DNS, `main`, PR merge state не изменялись.

### Preview D1 migrations successfully applied; exact-ID E2E locator fix — 2026-12-08

- Feature commit under test before the fix: `5888c2477f22a79fdbf436203240adadb02dcbb4`.
- GitHub Actions push run #732 (`48067605913`) completed **SUCCESS**. The full type/protocol/route/Worker dry-run job passed, followed by the isolated Preview D1 migration job.
- The migration workflow's explicit guard verified Cloudflare account ID `34840354b98b0f4caf4017be274a15f2`, database name `sky-messenger-preview-db`, database UUID `d751f63c-7e41-44ea-984e-986937988773`, binding `PREVIEW_DB`, and migrations directory `migrations`. It refused any mismatched target.
- Wrangler 4.171.0 applied remote migrations `0001_auth.sql` through `0013_mls_device_revocation_coordination.sql` to that isolated Preview D1 only. The final migration table showed all 13 migrations successful; a subsequent list returned `No migrations to apply!`. Workflow job `147483720362` and run #732 both completed **SUCCESS**.
- PR run #733 (`48067615509`) on the same pre-fix SHA failed only in the two-user Chromium PWA messaging E2E at `scripts/test-local-worker-auth-e2e.mjs:1576`. API failures and browser errors were both empty. Playwright strict mode reported that the partial text selector `hasText: "SKY ID " + accountAId` matched two rows because the prefix was not exact.
- Inspected `src/client/main.ts`: each contact ID is rendered as a dedicated `.item-meta` span with text `SKY ID ${contact.other_public_id}`. The failure was a test locator ambiguity, not an API/MLS failure.
- Fixed only `scripts/test-local-worker-auth-e2e.mjs`: changed the contact lookup from partial `hasText` to `filter({ has: pageB.getByText("SKY ID " + accountAId, { exact: true }) })`. The commit `0769d84e0e7f8ab1f6a6114011fe335026904e84` (`test: match incoming contact by exact SKY ID`) was verified from GitHub; its only changed path is that test script (1 insertion, 1 deletion).
- PR run #734 (`48068593343`) was automatically created for exact head `0769d84e0e7f8ab1f6a6114011fe335026904e84`; its result is pending at the time of this record.
- PR #1 remains open and Draft against `main`, not merged. The production/main base SHA remains `16ac1d585d3ec10473827c672263cfa67d96c4c7`. No production Worker/D1, production secrets/bindings, DNS, deployment or paid infrastructure was changed. The only remote database mutation in this work was applying migrations to the approved isolated Preview D1.
- Next action: inspect PR run #734. If it passes, record its exact test totals and proceed from the latest confirmed roadmap step; if it fails, diagnose the new exact failure before editing. Do not merge or enable production registration as part of this checkpoint.


### Exact SKY ID contact locator — CI verification completed — 2026-12-08

- Восстановление перед проверкой: журнал прочитан из `feature/account-registration`; PR #1 проверен через GitHub API: **open, Draft, base `main`, not merged**. Head PR/ветки на момент проверки: `1383ce2d40cd9f2217bfb665062fb37e2f665a79` (`docs: checkpoint Preview D1 migration and E2E locator fix`). Commit `1383ce2` изменил только `docs/WORK_LOG.md`; он содержит тестовый фикс `0769d84e0e7f8ab1f6a6114011fe335026904e84` в истории.
- Исходный PR run #734 (`48068593343`) для exact-ID test commit `0769d84e0e7f8ab1f6a6114011fe335026904e84` завершился **CANCELLED**, а не SUCCESS. Его сменил более новый PR run #735 (`48068674530`) после документационного checkpoint commit `1383ce2`; run #735 завершился **SUCCESS**.
- Проверен полный список jobs run #735: job `147485546143` (`Typecheck, tests and Worker dry-run bundle`) — **SUCCESS**; job `147487514135` (`Apply migrations to isolated Preview D1`) — **SKIPPED** (ожидаемо для PR run; миграции повторно не запускались).
- Изучен полный лог job `147485546143`. TypeScript `tsc --noEmit` прошёл; Node test suite: **213 tests, 213 pass, 0 fail, 0 cancelled, 0 skipped**; migration/schema checks прошли; Wrangler Worker bundle dry-run прошёл. Local Worker + persistent D1 MLS E2E, cross-device revocation E2E, fresh-device rejoin, clean second-browser history restore, client backup API E2E, local Worker+D1 history backup E2E и local Worker+D1 MLS E2E прошли. Local Chromium PWA E2E прошёл; **Two-user Chromium PWA E2E passed**, включая contact request/accept UI, targeted MLS Welcome, двусторонние live messages, offline outbox retry и reload/MLS restore. Это подтверждает, что exact SKY ID locator fix не блокирует сценарий.
- Итог: exact-ID contact locator fix подтверждён успешным актуальным PR CI run #735 (`48068674530`); run #734 отменён и не считается успешным. Run #735 проверял PR head `1383ce2`, содержащий фикс `0769d84`. Никаких повторных миграций, production/Worker/D1 изменений или deploy не выполнялось.
- Ссылки: [run #734 — cancelled](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48068593343), [run #735 — success](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48068674530), [verified head commit](https://github.com/cobaltdaniil-byte/sky-messenger/commit/1383ce2d40cd9f2217bfb665062fb37e2f665a79).
- Следующий шаг: продолжить с актуальной точки плана/ROADMAP в feature-ветке; PR #1 оставить Draft. Не считать успешный CI доказательством production readiness и не менять `main` или production без отдельного согласования.

### Newest feature head CI confirmation — PR run #736 — 2026-12-08

- Re-read this journal from `feature/account-registration`; confirmed branch HEAD `2bbc1d4c85b4bca262af6a0cacc8523cd746da1b`. This HEAD is a documentation-only follow-up commit (`docs: record exact SKY ID locator CI success`) whose only changed file was `docs/WORK_LOG.md` (11 additions); its parent is `1383ce2d40cd9f2217bfb665062fb37e2f665a79`, which already contains the exact-ID test fix `0769d84e0e7f8ab1f6a6114011fe335026904e84`.
- Reviewed the full CI job logs and step summaries for both successful PR runs:
  - Run #735 (`48068674530`), PR head `1383ce2d40cd9f2217bfb665062fb37e2f665a79`, job `147485546143`: **SUCCESS**.
  - Run #736 (`48070727061`), PR head `2bbc1d4c85b4bca262af6a0cacc8523cd746da1b`, job `147492579601`: **SUCCESS** and newest verified PR run at this checkpoint.
- Each run reported exactly **213 tests, 213 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo**. TypeScript, migration/schema checks, Wrangler Worker dry-run bundle, local Worker + persistent D1 integration checks, Chromium PWA E2E, and the two-user Chromium PWA messaging E2E all passed.
- The two-user browser E2E explicitly logged success for independent account login, contact request/accept UI, targeted MLS Welcome, bidirectional live messages, offline outbox retry, browser reload/MLS restore, and no plaintext in API request bodies. Thus the exact-ID contact locator fix is verified on the original code-bearing PR head (#735) and reconfirmed on the later documentation-only PR head (#736).
- Run #734 (`48068593343`) for the exact test-fix commit was **CANCELLED** by the newer commit and is not counted as a pass. Run #733 (`48067615509`) remains the earlier pre-fix failure; its ambiguity was addressed by commit `0769d84e0e7f8ab1f6a6114011fe335026904e84`.
- The Preview D1 migration itself was already completed and verified by push run #732 (`48067605913`): isolated database `sky-messenger-preview-db`, all migrations 0001–0013 applied, final Wrangler list returned `No migrations to apply!`. PR runs #735 and #736 correctly skipped the migration job; no repeat migration was run.
- Current repository state verified before this journal update: PR #1 is **open, Draft, not merged**, targeting `main`; feature HEAD is `2bbc1d4...`; main/base SHA remains `16ac1d585d3ec10473827c672263cfa67d96c4c7`. No production Worker/D1, production secrets/bindings, DNS, deployment or paid infrastructure was changed.
- Conclusion: the exact SKY ID locator test-only fix is confirmed; both newest relevant PR CI runs #735 and #736 are green with identical 213/213 test results. Continue from the 23-stage `docs/ROADMAP.md`; stage 2 remains in progress, and the tested browser-to-browser flow is a successful automated integration gate, not evidence that production is enabled or the whole messenger is release-ready. Keep PR #1 Draft and do not touch `main` or production without explicit approval.
- Links: [PR run #735](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48068674530), [latest PR run #736](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48070727061), [exact-ID test fix](https://github.com/cobaltdaniil-byte/sky-messenger/commit/0769d84e0e7f8ab1f6a6114011fe335026904e84), [current feature HEAD](https://github.com/cobaltdaniil-byte/sky-messenger/commit/2bbc1d4c85b4bca262af6a0cacc8523cd746da1b).

### Fail-closed native handle and native-provider/browser MLS interop — 2026-12-08

- Восстановление перед работой: повторно прочитаны `docs/WORK_LOG.md`, `docs/ROADMAP.md`, `AGENTS.md`, `README.md`, `docs/CLIENT_ARCHITECTURE_DECISION.md`, `docs/ANDROID_MLS_KEY_HANDLE_POC.md` и связанные test/provider файлы из `feature/account-registration`. Проверено, что PR #1 остаётся **open, Draft, not merged**, base `main` SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`; исходный HEAD блока — `6154ec8aaf4550f8c02033383f0e5a7c44ee2536`.
- Следующий безопасный шаг этапа 2 ограничен тестовым слоем: проверить fail-closed после удаления нативного Ed25519 handle, не менять product device-registration, Capacitor plugin, Android APK или активный PWA runtime.
- Commit `62d8ab8c0a515a206c7de1db620e518e8c31ac96` (`test: reject registration after native key handle deletion`) изменил только `test/mls-native-device-registration.test.mjs` (+34 строки). Новый тест удаляет сохранённый handle из fake native bridge, затем повторно восстанавливает device registration и ожидает отказа `native_key_handle_missing_or_wrong_scope`; проверяет, что не создаётся другая identity, не происходит повторной подписи и не отправляется второй `/api/v1/devices/register`.
- PR run #738 (`48077552078`), job `147516482917`, для SHA `62d8ab8...` завершился **SUCCESS**. Полный suite: **214 tests, 214 pass, 0 fail, 0 cancelled, 0 skipped**; новый missing-handle test записан как `ok 150`. TypeScript/schema/Worker dry-run, local Worker+D1 checks, Chromium PWA E2E, two-user PWA E2E и OPAQUE E2E прошли. PR migration job `147518506654` был **SKIPPED**, ожидаемо; удалённые миграции не перезапускались.
- Следующий изолированный тестовый шаг — проверить MLS-провайдерную совместимость между нативным opaque Ed25519 handle provider и обычным браузерным software provider без изменения ciphersuite/HPKE и product runtime.
- Commit `6154ec8aaf4550f8c02033383f0e5a7c44ee2536` (`test: cover native-to-browser MLS interoperability`) изменил только `test/mls-two-device-handshake.test.mjs` (+204/-5). Добавлен `SoftwareBackedNativeKeyBridge`, который использует non-exportable WebCrypto Ed25519 fixture и намеренно сообщает `securityLevel: software`, `hardwareBacked: false`. Новый тест создаёт KeyPackage с native-handle signature provider, добавляет browser device в текущую MLS-группу через Commit/Welcome и проверяет application messages в обоих направлениях. Используются текущий `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` ciphersuite и стандартный HPKE provider без изменений.
- PR run #739 (`48078262057`), job `147518983282`, для точного SHA `6154ec8...` завершился **SUCCESS**. Полный suite: **215 tests, 215 pass, 0 fail, 0 cancelled, 0 skipped**. Новые тесты явно записаны как `ok 150` (missing native handle fails closed) и `ok 195` (native Ed25519 handle ↔ browser MLS Welcome and bidirectional messages). Local Worker+D1 MLS/OPAQUE E2E, fresh-device rejoin, clean second-browser backup restore, Local Chromium PWA E2E и Two-user Chromium PWA E2E также прошли. PR migration job `147521260576` был **SKIPPED**; никаких повторных D1 миграций не запускалось.
- Граница доказательства: interop-тест #739 — Node-level provider/protocol test с software-backed fake bridge, **не** физический AndroidKeyStore/Capacitor тест. Он подтверждает MLS ciphersuite-level совместимость signature handle и браузерного участника с существующим HPKE, но не доказывает аппаратную защиту, реальную работу Kotlin plugin на телефоне, Worker device registration с Android или полную Android↔browser product interoperability.
- Изменения этого блока ограничены двумя test-файлами. Product runtime, Android Kotlin plugin, PWA code, `main`, production Worker/D1/secrets/bindings, DNS, deployment и платная инфраструктура не менялись. Новая APK-сборка не запускалась.
- Перед документационным checkpoint проверено: feature HEAD `6154ec8aaf4550f8c02033383f0e5a7c44ee2536`; PR #1 открыт как Draft и не слит; main/base SHA остаётся `16ac1d585d3ec10473827c672263cfa67d96c4c7`.
- Следующий шаг этапа 2: отдельно проверить физический Delete/missing-handle fail-closed на существующем изолированном APK #54 и реальный Android↔browser MLS маршрут на устройстве. Подключение native bridge к product device-registration меняет хранение и жизненный цикл identity-ключа, поэтому до такого product-кода требуется отдельное описание влияния и согласование владельца. Не создавать новые APK ради обычной разработки и не менять ciphersuite/HPKE ради обхода интеграционных ограничений.
- Ссылки: [run #738](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48077552078), [run #739](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48078262057), [commit #62d8ab8](https://github.com/cobaltdaniil-byte/sky-messenger/commit/62d8ab8c0a515a206c7de1db620e518e8c31ac96), [commit #6154ec8](https://github.com/cobaltdaniil-byte/sky-messenger/commit/6154ec8aaf4550f8c02033383f0e5a7c44ee2536).

### Strict physical Delete verification APK #55 and latest PR CI — 2026-12-08

- Starting state verified immediately before documentation: feature HEAD `a707823c4ebea430cf9c764fbdcbbd7a43d5f5df`, tree `af70ab228a46727a1d51fbe36cb38adbeb7d7287`; PR #1 **open / Draft / not merged**, base `main` SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`.
- The isolated WebView POC Delete path was tightened in commit `a707823c4ebea430cf9c764fbdcbbd7a43d5f5df` (`test: require exact native missing-handle result after delete`). Only `android-poc/web/main.js` and `android-poc/README.md` changed. After native delete, WebView now verifies that both `sign()` and `inspect()` reject with the exact native error code `native_key_handle_missing_or_unavailable`; a generic exception, wrong-scope error or a successful call is not accepted. The localStorage handle is cleared only after both expected failures. This flow remains local-only and sends no Worker request.
- Android Keystore POC build run #55 (`48080124773`) on exact SHA `a707823...` completed **SUCCESS**. `actions/setup-node` Node 24, isolated Capacitor dependencies, WebView asset/TypeScript bridge preparation, JDK 21, Android SDK 37.0, Gradle 9.8.2, Kotlin compilation and `:app:assembleDebug` all passed. Gradle reported `BUILD SUCCESSFUL in 2m 47s`.
- Artifact `sky-android-keystore-poc-debug-apk` uploaded successfully: ID `16176766808`, archive size **3,808,826 bytes**, ZIP SHA-256 `d0df3ffeb6bba0742206e7b583728acfedf58cbae7a685cad0a31ac917276e98`, expiry **2026-12-22 14:23:10 UTC**. [Build run #55](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48080124773) · [Artifact #16176766808](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48080124773/artifacts/16176766808).
- PR CI run #741 (`48080139043`) on the same exact SHA `a707823...` completed **SUCCESS**. Job `147525643844` passed setup, dependencies, Chromium, local Worker + permanent local D1 verification, type/protocol/route checks and Worker dry-run. Node test suite: **215 tests, 215 pass, 0 fail, 0 cancelled, 0 skipped**. The deleted-native-handle registration test (`ok 150`) and native-handle ↔ browser MLS Welcome/bidirectional-message test (`ok 195`) both passed. Fresh-device MLS rejoin, clean second-browser history restore, local Worker+D1 history backup and MLS E2E, Chromium PWA E2E, two-user browser messaging E2E and OPAQUE E2E all passed. PR migration job `147528241647` was **SKIPPED**, expected for pull_request; the isolated Preview D1 migrations were not repeated.
- This remains an **isolated debug POC APK**, not the product Android application and not a production deployment. The APK has not yet been installed/updated and the Delete button has **not** yet been physically exercised on the Samsung Galaxy S24 FE. Do not mark the physical Delete/missing-handle proof as passed until the owner reports a device result. Required output: `Native sign rejected after deletion: YES`, `Native inspect rejected after deletion: YES`, `Expected native error code: native_key_handle_missing_or_unavailable`, and `Saved opaque handle removed: YES`. If it fails, owner should use the in-app **Copy diagnostics** action before retrying.
- No changes were made to product runtime, root PWA code, product device-registration, Android product app, `main`, production Worker/D1/secrets/bindings, DNS, deployment or paid infrastructure. PR #1 remains Draft. The only build artifact is the isolated POC debug APK.
- Next step: owner installs the new side-by-side APK #55 and runs **3. Delete test identity** after generating/saving a POC identity. Then capture diagnostics. After physical Delete passes, the remaining Stage 2 gates still include physical Android↔browser MLS interoperability and a separately agreed product-native device-registration integration; do not wire native identity keys into the product path without explaining impact and obtaining approval.
- Links: [PR CI #741](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48080139043), [Android build #55](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48080124773), [artifact #16176766808](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48080124773/artifacts/16176766808), [POC Delete verification change](https://github.com/cobaltdaniil-byte/sky-messenger/commit/a707823c4ebea430cf9c764fbdcbbd7a43d5f5df).

### Signing-certificate compatibility and side-by-side Delete Proof APK #56 — 2026-12-08

- APK signature compatibility was checked from the downloaded v2 signing blocks of the exact archived APKs, not inferred from package names. POC #54 artifact `16164445555` / app `com.sky.messenger.keystorepoc.bridge` has signing-certificate SHA-256 `3d2e87b70b28bf76712b257233c2f959d286325f82fbbfa9a3d33d951b851dbe`. APK #55 artifact `16176766808`, which retained the same package ID, has certificate SHA-256 `ffed96a83c991c92c404ec9b9f7d0a85580a047722cb0b5e6bb5e63a12f95f9c`. They differ; Android cannot install #55 as an in-place update over #54. Do **not** uninstall #54 to force this update, because its saved test-only WebView identity and app-scoped AndroidKeyStore alias could be lost.
- To preserve the already-tested POC #54, a dedicated side-by-side Delete proof package was created in commit `6289e78414c5ff0d9410bfaae9c160dacf1c82da` (`fix: isolate strict Android delete proof package`). Only `android-poc/app/build.gradle.kts`, `android-poc/app/src/main/AndroidManifest.xml` and `android-poc/README.md` changed. The new APK uses application ID `com.sky.messenger.keystorepoc.deleteproof`, launcher label **SKY Delete Proof**, version `0.1.0`. It can install alongside #54 without replacing its package data or AndroidKeyStore UID. This new app has its own test-only identity: press Generate before Delete.
- Android Keystore POC build #56 (`48081800642`) on exact SHA `6289e78414c5ff0d9410bfaae9c160dacf1c82da` completed **SUCCESS**. Node 24, isolated Capacitor dependencies, WebView TypeScript asset preparation, JDK 21, Android SDK 37.0, Gradle 9.8.2, Kotlin compilation and `:app:assembleDebug` all passed. Gradle reported `BUILD SUCCESSFUL in 2m 25s`.
- Artifact `sky-android-keystore-poc-debug-apk` ID `16176433054`; size **3,808,838 bytes**; uploaded ZIP SHA-256 `62700974a131b2ab9e46f8e99948bc84a143faf94fa721c7a25258d1ea45be7f`; expires **2026-12-22 14:31:25 UTC**. [Android build #56](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48081800642) · [Artifact #16176433054](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48081800642/artifacts/16176433054).
- PR CI run #743 (`48081818097`) on the exact same source SHA `6289e784...` completed **SUCCESS**. Full Node suite: **215 tests, 215 pass, 0 fail, 0 cancelled, 0 skipped**. Native missing-handle registration test (`ok 150`) and fake-native-provider ↔ browser MLS interoperability (`ok 195`) both passed. TypeScript, migration/schema checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE, fresh-device rejoin, clean second-browser history restore, Chromium PWA E2E and two-user messaging E2E all passed. The PR migration job was **SKIPPED**, expected; no remote D1 operation was run.
- Run #742 (`48081312809`) for the parent documentation-only commit `401952d...` was **CANCELLED** by the newer package-isolation commit; it is not counted as a failure or a pass. Run #743 is the completed verification for current source HEAD `6289e78...`.
- The new APK #56 is still an **isolated debug POC**, not a product APK. Physical Delete has not yet been executed. Keep POC #54 installed and preserve its app data; install **SKY Delete Proof** (#56) as a separate app. In the new app generate/save a fresh test identity, press Delete, then use Copy diagnostics. Required result remains: both sign and inspect rejected with exact code `native_key_handle_missing_or_unavailable`; saved opaque handle removed. Do not treat an installation failure or an unrelated exception as a Delete proof.
- No production Worker/D1/secrets/bindings, DNS, deployment, paid infrastructure or `main` changes. PR #1 remains open Draft against main SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`.
- Links: [PR CI #743](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48081818097), [Android build #56](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48081800642), [APK #56 artifact](https://github.com/cobaltdaniil-byte/sky-messenger/actions/runs/48081800642/artifacts/16176433054), [package-isolation commit](https://github.com/cobaltdaniil-byte/sky-messenger/commit/6289e78414c5ff0d9410bfaae9c160dacf1c82da).
### Owner-confirmed SKY visual concept, notification behavior, and first-owner browser milestone — 2026-12-08

- Владелец повторно подтвердил, что визуальная концепция главного экрана и уведомлений уже обсуждалась ранее и не должна заново изобретаться. В docs/SKY_PRODUCT_SPEC.md добавлен раздел 33 с постоянной спецификацией: бело-небесно-голубая палитра, светлый мягкий градиент, минимализм и округлённые элементы; верхняя панель SKY/поиск; истории круглыми миниатюрами над категориями «Общие / Группы / Боты»; список переписок; нижняя навигация «Чаты / Контакты / Звонки / Профиль».
- Отдельно записано точное правило бейджа на значке «Чаты»: маленький красный круг в верхнем правом углу иконки; число считает переписки с непрочитанными сообщениями, а не сами сообщения; одна переписка с 10 непрочитанными сообщениями = 1, две переписки с непрочитанными = 2; при нуле бейдж скрывается.
- Записаны три пользовательских режима системных уведомлений: «отправитель и текст», «только отправитель», «скрыть содержимое». При любом режиме открытый текст не передаётся push-провайдеру: отправляется нейтральный сигнал/минимальные метаданные, а содержимое получает и расшифровывает локально приложение. Системный вид карточки подстраивается под Android/iOS, содержимое контролируется настройкой приватности.
- Проверен текущий репозиторий: в дереве файлов нет сохранённых PNG/JPG/WebP-макетов прежнего обсуждения; есть только SVG-иконки приложения. Поэтому текстовая спецификация стала постоянной точкой истины; журнал не утверждает, будто оригинальные изображения были сохранены. Не подменять старые референсы произвольным новым дизайном.
- Текущий UI сверён с этой концепцией: src/client/main.ts всё ещё вкладывает #account-panel внутрь .auth-card; после регистрации показываются блок управления устройствами, восстановление приглашений, резервное копирование, форма поиска контакта и технический рабочий блок контактов/переписок. В src/client/styles.css используется центрированная карточка авторизации и двухколоночная техническая сетка. Это рабочая инженерная область, но ещё не главный экран конечного мессенджера из раздела 33.
- В коде уже есть обновление счётчиков непрочитанных сообщений на отдельных кнопках переписок (refreshUnreadConversationBadges, polling раз в 15 секунд). Но агрегированный красный бейдж на нижней иконке «Чаты» пока отсутствует: нижняя навигация конечного продукта ещё не добавлена. Эти два уровня счётчиков не смешивать.
- Ручная контрольная точка от владельца: в Preview владелец самостоятельно завершил создание первого аккаунта; клиент показал 12 слов восстановления, владелец сохранил их, ввёл запрошенные три слова проверки, после чего открылся личный кабинет. Это сообщение владельца, а не автоматизированный CI-тест; recovery phrase и любые учётные данные в журнал не записывались.
- Владелец сообщил, что увиденный после регистрации кабинет не соответствует ранее согласованному визуальному ожиданию. Следующая UI-задача — отдельным ограниченным этапом привести авторизованную область к главному экрану из раздела 33, сохранив существующую регистрацию, recovery, ключи, MLS и текущие обработчики функций. Перед удалением/перемещением технических элементов нужно сохранить доступность соответствующих функций; не превращать Stories, звонки или push в фиктивные работающие функции.
- На момент начала этой записи PR #1 остаётся open / Draft / not merged, рабочая ветка feature/account-registration, HEAD до документационного изменения d83f679295909424da20af3ede875ed760e9b307; main не изменялся. Никаких production Worker/D1/secrets/bindings, DNS, платных ресурсов или deployment-операций не выполнялось.
- Следующий технический срез после этого документационного checkpoint: спроектировать и реализовать только каркас конечного авторизованного интерфейса (header/search, stories slot, chat categories, lower navigation) и отдельный агрегированный unread-chat badge; сохранить существующие DOM ID и безопасный MLS/auth flow, добавить точечные проверки, затем обновить журнал. Пока это не сделано, нельзя сообщать, что конечный интерфейс реализован.


### Chromium regression checks for the authenticated messenger shell — 2026-12-08

- Starting checkpoint: feature branch `a854be98595b51d8f59253d822c27a860b647ab7`; PR #1 remains the isolated Draft integration branch. This change only extends the existing local two-user Chromium PWA E2E and this work log; it does not change application runtime, server routes, D1 schema, Android POC, `main`, Preview configuration or production.
- The browser E2E now exercises all four authenticated bottom-navigation views (`chats`, `contacts`, `calls`, `profile`), checks that Stories and chat-category tabs appear only in Chats, and checks the active navigation `aria-current` state. It validates that the aggregate unread badge exists and, when currently visible, displays a positive conversation count that is also exposed in the Chats accessible label. The zero-count behavior remains covered by the dedicated `unread-chat-count` unit tests; the shared local E2E database is not assumed to be empty between browser scenarios.
- After the two accounts accept each other, the test searches for the accepted peer in Contacts and its conversation in Chats, then verifies that a non-matching query hides each result and clearing the query restores it. A helper waits for the relevant list to finish loading rather than depending on timing.
- These are regression checks for the existing shell, not a claim that Stories, Groups, Bots, Calls, push notifications, blocking, or the remaining product roadmap are complete. CI run `48125604054` on commit `b24acba...` completed with 226/226 Node tests passing and successful local Worker/D1 preparation, schema checks, Worker dry-run and local MLS E2E, but the new browser E2E had one invalid assumption that unread conversations were necessarily empty. The assertion has been corrected to validate the actual badge state and accessibility label; a fresh CI result is pending.


### Group-chat foundation — schema checkpoint — 2026-12-08

- Starting verified feature-branch HEAD: `e4d73a40cf5bc5db3014fab284a82a10ec01f1b4`; CI run `48126494735` passed (226/226 Node tests, Worker/D1 local setup, schema checks, Worker dry-run, local MLS E2E and two-user Chromium PWA E2E). PR #1 remains Draft; `main` is unchanged.
- Added migration `0014_group_conversations.sql` for named MLS group metadata. Existing `conversations` and `conversation_members` remain the authorization source; group metadata is stored separately so message envelopes and MLS state are not copied or weakened.
- SQLite trigger checks reject group metadata on direct conversations and prevent a group from becoming visible before its creator is a member. The group-name constraint is 1–64 non-whitespace characters.
- Extended the migration verifier to build a three-member group fixture and check the direct-conversation, creator-membership, and invalid-name constraints.
- This is only the schema foundation. No group creation API, participant UI, key distribution flow, or real multi-member group-message E2E is claimed complete. The migration is not yet applied to the remote Preview D1; that remains an explicit isolated Preview migration step before server code depends on this table.


### Group MLS membership safety model — 2026-12-08

- Starting checkpoint: `b171cd6c17ad33f09f4cb35954576967631bb7cb`; CI #48130877960 passed (226/226 Node tests, the three-member named-group schema fixture, local Worker/MLS E2E and two-user Chromium PWA E2E). PR #1 remains Draft, `main` unchanged.
- Added migration `0015_group_mls_device_membership.sql`. A group conversation member is not automatically an MLS participant: only a device recorded in `conversation_group_devices` receives group Commit/application deliveries. A pending invitee remains outside that delivery set until their device has processed and acknowledged its targeted Welcome.
- A group has at most one pending account/device invitation at a time. This serializes epoch-changing Commit/Welcome operations so a later Commit cannot pass an invitee before that invitee has joined the preceding epoch.
- SQLite constraints verify active device/account ownership, group membership, unjoined invitation state, and the requirement that a device joins only after the pending invitation carries its claimed KeyPackage, Commit and Welcome markers.
- This remains a schema-only checkpoint. Server routing, authenticated group APIs, UI, delivery-ack promotion and multi-member browser E2E are still to be implemented. Neither migration 0014 nor 0015 has been applied to remote Preview D1.


### Group MLS membership fixture correction — 2026-12-08

- CI `48132001546` confirmed both new migrations apply to local D1, but the schema verifier initially selected `device-owner-one`, which an earlier revocation test had already revoked. The database correctly rejected that fixture.
- Corrected the owner fixture to use the still-active `device-owner-two`, and expanded the test to model a complete invitation: an unjoined member remains outside the group device set; a claimed KeyPackage and Commit/Welcome markers are required before device insertion; successful join clears the serialized pending-invite gate.
- No production code or migration SQL changed in this correction. CI re-verification is pending.


### Group schema fixture isolation — 2026-12-08

- CI `48132615242` repeated the expected fail-closed result because `device-owner-two` was also revoked by an earlier MLS security fixture. The assertion was correct; the group test fixture was not isolated from earlier revocation cases.
- Added a dedicated fresh active `group-owner-device` row for this schema test, separate from all devices deliberately revoked earlier. This tests that group creation accepts a valid active creator device while preserving the trigger's rejection of revoked devices.
- No migration SQL or runtime application code changed. CI re-verification is pending.


### Durable checkpoint after group schema safety fixes — 2026-12-08

- Starting branch HEAD: `939e680aa7baebf1b09770d9492de98627cc271c`; CI run `48133106699` failed in the local schema verifier because the test-only creator device used public-key/fingerprint strings of the wrong length. The runtime MLS/Worker code was not changed by that run.
- Hardened migration `0014`: every group records the exact active device that created the initial MLS epoch. A different sibling device for the same account cannot be treated as already joined.
- Hardened migration `0015`: an invitee may join only after its claimed KeyPackage, matching Commit and targeted Welcome are stored, and the Welcome delivery receipt for that exact account/device has been acknowledged. The group has one pending invite at a time to serialize epoch changes.
- Updated the verifier with correctly sized device keys and real D1 fixture rows for Commit, Welcome and the device delivery receipt. These checks are intended to fail closed for an unacknowledged or mismatched invitation.
- This remains a schema-only group foundation; server/API/UI and multi-member browser E2E still remain. Remote Preview D1 has not been migrated. PR #1 stays Draft; `main` and production are unchanged. CI for this checkpoint is pending.


### Group schema safety verification and first authenticated creation API slice — 2026-12-08

- Rechecked the PR after the isolated MLS group schema fixes: head before this implementation `d59d241d31336718dc835fdd1da0ec5364774d93`; PR #1 remains **open / Draft / not merged**, targeting `main`.
- Fixed only the test fixture collision in `scripts/check_migration.py`: the fresh group creator/sibling device fixtures now use distinct correctly sized signing keys and fingerprints (`K/L` and `M/N`). The migration and runtime MLS logic were not changed by that correction.
- PR CI #797 (`48134259573`) completed **SUCCESS** on the exact head. The Node suite reported **226 tests, 226 pass, 0 fail**. TypeScript, migration/schema checks, Wrangler Worker dry-run, local Worker + persistent D1 MLS/revocation/rejoin/history-backup E2E, Chromium PWA E2E, two-user browser messaging E2E and OPAQUE login/restore E2E passed. The isolated browser Preview Worker deployed and passed its HTTP smoke checks. The PR migration job was skipped as configured; migrations 0014/0015 were **not** applied to remote Preview D1.
- The next group-chat implementation is deliberately incremental: an authenticated `POST /api/v1/conversations/groups` endpoint accepts only an existing contact with an `accepted` relationship, requires the current session to be bound to an active registered device, uses a caller-supplied conversation UUID for idempotent retries, and atomically creates the group conversation, account members, exact creator-device MLS membership and one serialized pending invite. The server does not mark the invitee as an MLS participant before a targeted Welcome is acknowledged.
- Added local Worker/D1 E2E assertions for group creation, exact creator device binding, retry idempotency, metadata-conflict rejection, invalid names, unknown invitees, unauthenticated rejection, and visibility of the group conversation to its invitee. Added a typed client API method. PR CI #801 (`48137498866`) completed **SUCCESS** on head `7d3e5c1340049ace914ebacfb848f80a11ca3601`: the group schema verifiers passed, Worker/D1 OPAQUE E2E exercised the group creation route, and the Chromium password-login + clean-browser recovery paths passed after changing their direct-conversation selectors to the exact conversation UUID. The isolated Preview Worker deployed and passed its HTTP smoke checks; the Preview D1 migration job remained skipped.
- Remote Preview migration status is unchanged: `conversation_groups` and device-scoped invite tables still need the approved manual Preview D1 migration before the new endpoint can be exercised there. The code returns a fail-closed `503 group_schema_not_ready` until those migrations exist.
- The owner separately reported a physical isolated Android Delete proof for Build ID `SKY-ANDROID-POC-54`: alias deleted; both subsequent native sign and inspect rejected with exact code `native_key_handle_missing_or_unavailable`; saved opaque handle removed. The isolated POC lifecycle result is recorded in `docs/ANDROID_MLS_KEY_HANDLE_POC.md`; it is not product integration or a Worker registration claim.
- `main`, production Worker/D1, production secrets/bindings, DNS, paid infrastructure and product Android runtime were not changed. No Android APK build was triggered. Next: add signed group-invitation finalization that binds the claimed KeyPackage to the exact Commit and targeted Welcome; route group Commit/application deliveries only to joined device records; and promote the invitee device only after the exact targeted Welcome ACK. Add Worker/D1 E2E coverage before any group UI or multi-member application delivery is enabled.


### Group invitation transport, device-scoped delivery and PWA group listing — 2026-12-08

- This checkpoint supersedes the earlier next-step note at the first group-creation API entry: the subsequent feature commits added signed server finalization for the exact claimed KeyPackage + Commit + targeted Welcome tuple; the local encrypted outbox is retained until the server confirms finalization, so a lost HTTP response can be retried with the same operation and packet bytes. Direct-conversation finalization behavior remains intact.
- Group Commit/application deliveries are scoped to devices recorded as joined in `conversation_group_devices`. The targeted Welcome is not acknowledged or promoted for the invitee until that exact device accepts it. The invite remains serialized while its Welcome is pending, preventing an epoch advance from stranding the invitee.
- The Worker/D1 regression path now covers delivery of a new-epoch application packet before Welcome acknowledgement/finalization, delivery to the exact pending device only, catch-up receipt insertion on finalization, and rejection of send attempts from a sibling device that has not joined. CI #821 (`48143901542`) passed on the preceding transport-test HEAD; the final combined verification for the PWA listing change is CI #822 below.
- Added a group-aware `GET /api/v1/conversations` result. When all three group tables are present it returns group name, creator account ID, exact creator device ID and account member count. Group rows no longer join an arbitrary second account as if the conversation were a direct chat. When any group table is absent, the endpoint deliberately uses the legacy direct-chat query and reports `groupFeaturesAvailable: false`, keeping an older Preview D1 usable.
- The PWA now enables the **Группы** category only when the server confirms the group schema is present, filters the account's conversation list by direct/group kind, and shows each group name and account-level member count. Opening a group determines the MLS role from the exact creator device: the original creator device can initiate the invitation, an invitee device can publish its KeyPackage and accept its targeted Welcome, while another device of the creator account is explicitly denied automatic MLS-state inheritance. The composer remains unavailable until that device has a joined local MLS group.
- Extended the real local Worker + D1 E2E to assert the group-list metadata, creator device/account binding, member count and absence of a false direct-peer ID. PR CI #822 (`48145712006`) completed **SUCCESS** on code HEAD `1e90e76c9bcd5302fd926c5dc3f918c0884a66d8`: **227/227 Node tests, 0 failures**, TypeScript, migration/schema checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E and Chromium PWA E2E passed.
- The isolated browser Preview Worker deployed and passed its smoke checks at https://sky-messenger-pr-1.sky-messenger.workers.dev; `/health`, auth configuration, registration and login all returned ready. The Preview D1 migration job was **SKIPPED** as configured. Migrations 0014/0015 remain unapplied to remote Preview D1, so its group category correctly remains disabled until the separate, approved manual migration step. No remote D1 migration was run in this work.
- Scope remains deliberately partial: this slice adds group listing and correct per-device opening behavior; it does **not** add the user-facing “create group” form or declare all group-chat UX/multi-member operation complete. The existing authenticated group-creation API and single pending-invite MLS flow remain the available foundation for that next UI step.
- PR #1 remains **open / Draft / not merged**, targeting `main` SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`. Feature branch HEAD at this checkpoint is `1e90e76c9bcd5302fd926c5dc3f918c0884a66d8`. No `main`, production Worker/D1, production Secrets/bindings, DNS, paid infrastructure or Android product runtime was changed.


### PWA group creation, stable retries and two-user MLS flow — 2026-12-08

- Added the authenticated PWA group-creation form for one accepted contact. Creation is available only when the server reports all group tables available and the active browser has a registered MLS device manager. The UI explicitly says that only the first participant is supported in this slice.
- Made uncertain group creation retryable across same-tab reloads: the client stores the account-scoped request UUID, group name and selected contact in `sessionStorage`; secrets and MLS private material are not stored there. A retry reuses the same UUID and immutable metadata, and the server's create route returns the already-created group rather than making a duplicate.
- The two-browser Chromium E2E now creates a real group through the PWA, simulates a lost successful HTTP response, reloads the creator tab, verifies the same UUID is reused, and completes the retry. It then verifies the invitee can publish its own KeyPackage, the creator sends a targeted MLS Welcome, both devices exchange encrypted group messages, and no tested message plaintext is present in API request bodies.
- CI #826 (`48148604908`) initially failed only at the final shared API-failure assertion: the test deliberately changed the first successful group-creation response to `503 simulated_group_response_loss`, but the generic observer counted this expected fixture response as a product API failure. The actual retry and two-user group message flow had completed; the browser recorded no page errors.
- Corrected only `scripts/test-local-worker-auth-e2e.mjs`: the observer now ignores that exact synthetic response only when the path, status and machine-readable error code all match. Other API errors still fail the test. The fix is commit `9825746c4231bcd4f8ff1aaee35c9cc8185793ee`.
- PR CI #827 (`48150956696`) completed **SUCCESS** on the exact branch/PR HEAD `9825746c4231bcd4f8ff1aaee35c9cc8185793ee`: **227/227 Node tests passed, 0 failed**; TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E, Chromium PWA restore/recovery, and the two-user group creation/retry/targeted-Welcome/message E2E all passed.
- The isolated browser Preview Worker deployed and passed its smoke test. The Preview D1 migration job remained **SKIPPED**; migrations 0014/0015 were not applied to remote Preview D1. The group feature therefore remains disabled in that Preview until the separate approved migration step.
- Multi-member UI is not yet implemented. Existing migration 0015 serializes group invitations: only one invite may be pending, and the exact invitee device is added to `conversation_group_devices` and the pending row is cleared only after acknowledgement of its targeted Welcome. The next implementation step is to expose the already-enforced sequential flow through authenticated group-member API/UI and add a third-browser E2E; it must not allow the next invite while the previous Welcome is pending.
- PR #1 remains **open / Draft / not merged**, targeting `main`. No `main`, production Worker/D1, production Secrets/bindings, DNS, paid infrastructure or Android product runtime was changed.


### Sequential PWA group membership and three-account MLS verification — 2026-12-08

- Added authenticated `GET/POST /api/v1/conversations/{conversationId}/members`. The member roster reports account membership and the single outstanding invite stage (`waiting_for_key_package` or `waiting_for_welcome_ack`). Only the exact registered device that created the group may add a member.
- Added sequential invitation creation using the existing `conversation_group_pending_invites` schema. The new member is inserted into the conversation and the pending invite is created in one D1 batch, guarded by the accepted-contact relationship, active creator device, and absence of another pending invite. A second target is rejected with `409 group_invite_pending` until the existing invitee accepts its exact MLS Welcome.
- Added idempotent outcomes for both retry points: a repeated request while that target is still pending reports the pending invitation; a repeated request after its Welcome is acknowledged reports `status: "joined"` and does not create another pending slot.
- Added PWA group-member roster and add-next-member controls. The add form is available only on the exact creator device and only when the server reports no pending invitation. The PWA refreshes membership state as MLS Welcome acknowledgements arrive; the invited device remains device-scoped and must publish its own KeyPackage.
- Replaced the two-browser PWA scenario with a three-account Chromium E2E. It verifies sequential UI invitation, a server-enforced `409 group_invite_pending` even when the UI is bypassed, targeted Welcome acceptance by the third account's own device, idempotent retry after acceptance, and encrypted group-message delivery between all three members. The test also checks that all three credentials and all tested direct/group message plaintexts are absent from API POST request bodies.
- PR CI #839 (`48153433453`) completed **SUCCESS** on the exact branch/PR HEAD `fdeb6058b0e2865c26eded1eadf6c8e07c24d63f`: **227/227 Node tests passed, 0 failed**; TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E, Chromium PWA restore and the full three-account group creation/retry/serial-invite/targeted-Welcome/message E2E passed.
- The isolated browser Preview Worker deployed and passed its smoke test. The remote Preview D1 migration job remained **SKIPPED**; migrations were not applied to remote Preview D1.
- PR #1 remains **open / Draft / not merged**, targeting `main`. No `main`, production Worker/D1, production Secrets/bindings, DNS, paid infrastructure or Android product runtime was changed.


### Group invitation authorization hardening — 2026-12-09

- Extended the three-account Chromium PWA E2E to verify that an invitee cannot add another member. The member panel omits the creator-only add form, and a direct authenticated `POST /api/v1/conversations/{conversationId}/members` from the invitee device returns `403 group_creator_device_required`.
- The API-failure observer allows only this exact expected 403 for the current E2E group and route; unrelated 4xx/5xx responses remain test failures.
- PR CI #841 (`48154592370`) completed **SUCCESS** on exact branch/PR HEAD `2857343c534e36e4c6314db77add51e8b356317e`: **227/227 Node tests passed, 0 failed**; TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E, PWA restore and three-account group creation/sequential invitations/authorization/targeted-Welcome/message E2E passed.
- The isolated browser Preview Worker deployed and passed its smoke test. Remote Preview D1 migration job remained **SKIPPED**.
- PR #1 remains **open / Draft / not merged**. No `main`, production Worker/D1, production Secrets/bindings, DNS, paid infrastructure or Android product runtime was changed.


### Exact creator-device authorization and sibling-device regression check — 2026-12-09

- Extended the three-account Chromium E2E with a second separately authenticated and registered device for the group creator's **same SKY account**. The sibling device can read the group roster but must receive `isCreatorDevice: false` and `canInvite: false`; its direct member-add request must return `403 group_creator_device_required`.
- This verifies that creator privileges are bound to the exact `created_by_device_uuid`, not inherited by all devices belonging to the creator account. The already-joined invitee remains unable to add members as verified in CI #841.
- PR CI #843 (`48156387309`) completed **SUCCESS** on exact branch/PR HEAD `af6b11bbe9a642dd3f6545a2b64dc528a3b1076c`: **227/227 Node tests passed, 0 failed**; TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E, Chromium PWA restore and the full three-account group creation/sequential-invite/authorization E2E passed.
- The isolated browser Preview Worker deployed and passed its smoke test. Remote Preview D1 migration job remained **SKIPPED**.
- PR #1 remains **open / Draft / not merged**. No `main`, production Worker/D1, production Secrets/bindings, DNS, paid infrastructure or Android product runtime was changed.


### Creator sibling MLS delivery isolation — 2026-12-09

- Extended the same-account sibling-device regression in the three-account Chromium E2E to poll the named group's MLS delivery queue using the creator account's second registered device, after the original creator device and first invitee had already exchanged encrypted group messages.
- The sibling device must receive **zero group MLS deliveries** without its own targeted Welcome, in addition to reporting `isCreatorDevice: false`, `canInvite: false`, and receiving `403 group_creator_device_required` on member-add.
- PR CI #845 (`48157601549`) completed **SUCCESS** on exact branch/PR HEAD `dc0f12d9703dc84554830d41e5f078f437584c02`: **227/227 Node tests passed, 0 failed**; TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E, Chromium PWA restore and the full three-account group creation/sequential-invite/sibling-device authorization and MLS delivery isolation E2E passed.
- The isolated browser Preview Worker deployed and passed its smoke test. Remote Preview D1 migration job remained **SKIPPED**.
- PR #1 remains **open / Draft / not merged**. No `main`, production Worker/D1, production Secrets/bindings, DNS, paid infrastructure or Android product runtime was changed.

### MLS three-account invitation recovery and Welcome acceptance follow-up — 2026-12-09

- Fixed group KeyPackage discovery to show only the account in the serialized pending invitation, and to hide sibling-device KeyPackages after the pending slot is bound to an exact device. The query checks whether group tables exist before referencing them, so an older Preview D1 without migrations 0014–0015 keeps the legacy direct-chat KeyPackage query. A regression test covers both the old-schema direct-chat fallback and direct chats after group migrations are present.
- The three-account PWA E2E now selects the invitee's exact current device rather than the first listed KeyPackage. A further client guard reserves the group invitation operation, waits for an active MLS sync/send to release its Web Lock, and blocks new background syncs while the KeyPackage claim and Commit/Welcome preparation run.
- CI #48248757082 on HEAD `e9ae1c08b02ddbf5be9c203573c74a16c95f2f51` completed **FAILURE**. The Node suite passed **227/227**, TypeScript/build and the two-user local Chromium PWA E2E passed, and the isolated Preview Worker smoke test passed. The three-account test advanced beyond the previous `waiting_for_key_package` failure: the pending invitation reached `waiting_for_welcome_ack`, and late cancellation correctly returned `409 group_invite_already_advanced`. The remaining failure was that the third browser did not enable its MLS message composer within 30 seconds, so the exact Welcome acceptance/ACK remains unresolved.
- This commit improves failure output: on an MLS composer timeout the E2E captures the current UI MLS status, member roster, composer state on all three pages, and the server-side group roster/pending-invite snapshot. It does not weaken the assertion or treat the outstanding Welcome as accepted.
- Commits in this slice: `58550c9` (pending-invite KeyPackage filtering), `53c4a45` (regression test/mock update), `4168c5f` (serialize invite creation with background sync and handle legacy Preview schema), and `e9ae1c0` (preserve direct-chat KeyPackage discovery with group schema).
- PR #1 remains **open / Draft / not merged**, targeting `main` SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`. Remote Preview D1 group migrations remain skipped/unapplied. No `main`, production Worker/D1, production secrets/bindings, DNS, paid infrastructure, or Android product runtime was changed; no APK build was triggered.

### Direct-chat invitation guard regression fixed — 2026-12-09

- The three-user Chromium run on HEAD `86ceec0fbb3951539cf1e18057f02bad25d66684` passed **227/227 Node tests**, migration/schema checks, Worker bundle build, the two-user local Chromium PWA E2E, and the isolated Preview Worker smoke test, but failed in the earlier two-account direct-chat setup before the group flow began. The diagnostics confirmed `Group conversation ID: null`.
- Root cause was in the new invitation serialization guard in `src/client/main.ts`: it required `activeConversation.kind === "group"` inside the shared KeyPackage invitation handler. That handler is also used for direct conversations, so every direct-chat invitation was rejected before Commit/Welcome creation.
- Fixed the guard to verify that the same conversation remains active by UUID, without restricting its kind. This keeps the concurrency protection for both direct and group MLS invitations.
- The existing direct-chat Chromium flow is the regression test for this fix; the subsequent three-account/group flow can only proceed after it passes.
- No APK build, remote Preview D1 migration, production deployment, or change to `main` was made. PR #1 remains Draft and unmerged.


### Three-account MLS invitation progress visibility — 2026-12-09

- CI run `48251175761` passed the isolated Preview Worker smoke test, local Worker+D1 MLS lifecycle E2E and the two-account Chromium PWA restore/revocation/targeted-Welcome/live-send scenario. The three-account scenario created the group and reached the third invitee's exact current device KeyPackage, but the pending invitation remained at `waiting_for_key_package` instead of advancing to `waiting_for_welcome_ack`.
- The failure snapshot showed no API failures or browser errors and did not reveal whether the invitation click handler was waiting for an active MLS operation, preparing the local Commit/Welcome pair, or flushing/finalizing the pair.
- Added user-visible progress states for those three phases and expanded failure diagnostics with invitation-button state plus the local encrypted invitation recovery ledger. This is observability only; it does not weaken MLS checks or mark an invitation joined.
- Next acceptance condition is unchanged: the exact server pending slot must advance to `waiting_for_welcome_ack`, then the third device must accept its targeted Welcome and exchange encrypted group messages with the other two members.
- No Preview D1 migration, production deployment, `main` change, PR merge, or APK build was performed.


### Group member selector refresh race fixed — 2026-12-09

- CI run `48252450412` passed **227/227 Node tests**, migration/schema checks, Worker dry-run bundle, local Worker+D1 MLS lifecycle E2E, and the two-account Chromium PWA restore/revocation/targeted-Welcome/live-send scenario. The three-account scenario failed when adding its third member: the creator's current roster showed `canInvite: true` and no pending invite, while the UI still showed the previous successful invite and the server had no new pending slot.
- Root cause found in `refreshGroupMembers()`: its five-second background poll rebuilt the required member selector with `replaceChildren()` but discarded the current selection. A poll completing between the user's selection and form submission could reset the field to its empty option; the browser then blocked the required form submission without a server request or JavaScript error.
- The roster refresh now preserves the selected contact when that contact remains eligible. The three-user Chromium E2E now explicitly refreshes the roster after selecting the third member and asserts the exact SKY ID remains selected before submitting.
- The MLS protocol and server invitation checks are unchanged; this fixes the client-side group-management form race.
- No Preview D1 migration, production deployment, `main` change, PR merge, or APK build was performed.


### GitHub Actions runner allocation issue — 2026-12-09

- CI run `48253488394` for `fc3bdb09ee379394e11eedcc7cbb11e2b7149c0b` failed before either job executed a step. Both jobs were created and completed in about two seconds with empty step arrays and `runner_id: 0`; their log endpoints returned no log artifact. Rerunning failed jobs produced the same runner-allocation failure. This does not establish a code/test failure and does not validate the current code.
- Tightened the selector regression test so it waits for the explicit roster refresh to finish (refresh control re-enabled) while asserting that the selected SKY ID is still retained. Added group add-form/select state to the browser failure snapshot for the next executable CI run.
- The previous commit contains the production code change; this commit only strengthens test synchronization and failure diagnostics. No production service, `main`, PR merge, Preview D1 migration, or APK was changed.


### Durable group-selector fix and CI runner checkpoint — 2026-12-09

- Code commit `fc3bdb09ee379394e11eedcc7cbb11e2b7149c0b` preserves the selected eligible SKY ID while `refreshGroupMembers()` rebuilds the group member selector. The three-account Chromium test now selects the third contact, forces a roster refresh, waits for refresh completion, and verifies that the exact selection remains before submit.
- Follow-up test commit `f94ca3cba6091b1e3ea8db163b333db3df6856c6` strengthened the wait condition and captures group add-form visibility, selector value/options, submit disabled state, and roster-refresh disabled state in failure diagnostics.
- The previous executed CI `48252450412` passed **227/227 Node tests**, migration/schema checks, Worker dry-run bundle, local Worker+D1 MLS E2E, and two-account Chromium PWA restore/revocation/targeted-Welcome/live-send. It failed in the three-account flow before the next pending invite was created; the page diagnostic supported the group selector refresh race fixed by `fc3bdb0`.
- CI runs `48253488394` (attempts 1 and 2) and `48253707522` (attempts 1 and 2) did not execute a single step: their hosted jobs completed in about two seconds with `runner_id: 0`, blank runner names, empty `steps`, and no logs. This is runner assignment failure, not a result from TypeScript or application tests. Do not mark the latest code verified until a real runner executes it.
- Updated PR CI so changes limited to `docs/**` or Markdown files are ignored by the full pull-request workflow. Changes that include code, tests, migrations, or workflow configuration continue to trigger the full CI. This follows the Stage 1 requirement and avoids consuming the full browser test allowance for log/roadmap-only commits.
- Current active stage remains **8 of 23 — full group chats**. Group creation, rename, exact creator-device authorization, serialized invitations, invite cancellation before MLS advancement, and the group-member UI exist. Completion is not claimed until the three-user E2E proves the third exact device receives and acknowledges its targeted Welcome and all three members exchange encrypted group messages in both directions.
- No production Worker/D1, remote Preview D1 migration, `main`, PR merge, DNS, paid infrastructure, or APK was changed.


### Explicit group member form readiness — 2026-12-09

- The member-add submit button now stays disabled until the roster grants creator-device invitation rights and a valid contact is selected. Changing the select recomputes readiness; the roster refresh recomputes it again after rebuilding the options.
- The three-account PWA E2E now asserts that the action is disabled with the empty placeholder and becomes enabled only after selecting the third contact, completing a real roster refresh, and confirming the exact SKY ID remains selected.
- This prevents native required-field validation from silently swallowing an attempted click when the selector is empty, while retaining the server's independent creator-device and pending-invite authorization.
- Code is saved on the feature branch; the next real CI runner must execute the full test before this change is considered verified. No `main`, production service, remote Preview D1 migration, or APK was changed.


### Latest explicit runner retry — 2026-12-09

- The latest source/test checkpoint remains `f8a85d74b8960466054eb0f4f148b10dd672d21b`. It includes selection preservation during group roster refresh and explicit enable/disable state for the add-member action.
- CI run `48254597473` retry attempt 2 again completed before any job step ran. Both executable jobs received `runner_id: 0`, blank runner names, empty step arrays, and no logs. This confirms the hosted-runner allocation blocker is still active; no CI success or code-level failure is inferred from this attempt.
- The active roadmap checkpoint is corrected to point to `f8a85d7` (the previous text had a stale SHA and a Markdown punctuation typo). This documentation-only commit must not launch full CI due the configured docs path exclusions.
- Resume by inspecting the next actual executable CI result, then continue the three-account MLS group E2E until the third device's Welcome ACK and bidirectional encrypted group messages pass.


### Third-member POST outcome diagnostics — 2026-12-09

- The last executable three-account PWA run reached a group with two joined members, no pending invitation, and server response `canInvite: true`; the creator UI likewise reported that the previous invitation had been accepted. The missing third-member row and absent pending slot established that the add-member POST did not complete successfully in that run.
- Added a narrowly scoped Playwright route observer around the third-member submission. The E2E now asserts that the exact request payload reaches the server and receives HTTP 200 with a pending status for the expected group and SKY ID. Failure reports include the request/response result, allowing a native form submission failure to be distinguished from an API rejection.
- The production selector-preservation and submit-readiness fixes remain unchanged; their next acceptance is a real three-account CI run.
- No `main`, production Worker/D1, remote Preview D1 migration, PR merge, or APK was changed.


### First group-member invitation HTTP contract aligned — 2026-12-09

- Inspected the authoritative `POST /api/v1/conversations/{id}/members` route. A newly inserted pending invitation returns **201 Created**; an idempotent retry for the same pending invitation returns **200 OK**.
- Corrected the new third-member E2E assertion to expect 201 on the first add. The follow-up duplicate retry continues to assert 200 and `duplicate: true`.
- This removes an incorrect test expectation without changing the API or group invitation behavior.


### Latest CI status and API response contract — 2026-12-09

- The latest test checkpoint is `a020869ef35dedeee02a6e95d8799625ebdbe8e7`. The three-member E2E instruments the exact third-member POST and verifies the returned group ID, member SKY ID, pending status and non-duplicate creation.
- The server's first successful add-member insert returns `201 Created`; same-target retry while the slot is pending returns `200 OK` with `duplicate: true`. The E2E now expects these distinct paths correctly.
- CI run `48255385048` on `a020869` again failed before execution: both executable jobs had `runner_id: 0`, blank runner names, empty steps and no logs. This confirms hosted runner allocation remains blocked; it is not a code-level test result.
- Current stage remains **8/23 — full group chats**. The selector-preservation fix and form-readiness guard are committed but await a real test execution. Do not mark the third-device Welcome/ACK or three-way encrypted group messaging complete yet.
- PR #1 remains open/Draft/unmerged, based on `main` SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`. No `main), production Worker/D1, remote Preview D1 migration, DNS, paid infrastructure or APK was changed.

### Resume MLS sync when the PWA returns to the foreground — 2026-12-09

- The active MLS sync routine skips network work whenever `document.visibilityState` is not `visible`. Previously, the PWA relied on its five-second polling interval after a page became visible again and had no immediate foreground-resume trigger.
- Added a `visibilitychange` listener that immediately synchronizes the currently open conversation when the page becomes visible. The hidden-page guard remains unchanged.
- Updated the three-account Chromium group E2E to bring the third invitee page to the foreground before waiting for its targeted Welcome to be accepted and its group composer to become available.
- This is a targeted fix for the background-resume gap, not proof that the three-user flow is complete. Stage 8 remains open until an executable CI run passes the full scenario. No production service, remote Preview D1 migration, `main`, PR merge, APK, DNS, or paid resource was changed.

### Foreground-resume fix CI allocation result — 2026-12-09

- Saved code commit: `d884d49844e839ce5c1c53695a15a8ca0b711143`. The PWA now calls the existing active-conversation MLS sync immediately when the document becomes visible; the three-account Chromium E2E brings the third invitee page to the foreground before waiting for Welcome acceptance.
- Exact PR CI run `48255801945` was created for this commit but both executable jobs completed with empty step arrays and unavailable log artifacts. The Preview D1 migration job was skipped. No TypeScript, unit, Worker, or Chromium step ran; therefore this run is **not** a code-level failure and does not verify the fix.
- Do not repeatedly rerun empty runner-allocation failures. The next valid acceptance signal must be a CI run where the verify job actually executes, followed by the full three-account Welcome ACK and bidirectional-message assertions.
- PR #1 remains Draft/open/unmerged. No `main`, production Worker/D1, remote Preview D1 migration, secrets, DNS, paid resources, or APK were changed.

### MLS sync trigger coalescing and accurate Playwright foreground test — 2026-12-09

- Public Playwright issue #3570 explains that Playwright generally keeps pages active rather than truly backgrounding inactive tabs; `page.bringToFront()` is not a valid simulation of browser timer throttling. The three-account E2E no longer claims to background/foreground Chromium. It explicitly dispatches the PWA's visible-state notification to test the resume hook.
- Added a single-flight MLS sync runner. When a timer, visibility event, or user action requests sync while a poll is already in flight, the request is coalesced into one immediate follow-up instead of being silently dropped. The callback re-reads the active conversation/device state on each run.
- Added unit tests for concurrent-trigger coalescing and recovery after a failed poll.
- The separate upstream OpenMLS issue #2316 documents premature one-time KeyPackage deletion on failed Welcome processing. SKY already follows the safer ordering: join, persist the new ClientState + inbox marker, verify persisted state, then consume the one-time KeyPackage and ACK. No rollback of this existing security ordering was made.
- CI must execute the new tests and full three-account Chromium Welcome/ACK scenario before Stage 8 can close. No production service, remote Preview D1 migration, `main`, PR merge, APK, DNS, or paid resource was changed.

### Group Welcome ACK is now one atomic D1 transaction — 2026-12-09

- Fixed the Worker ACK path: for named groups, `delivered_at`, insertion into `conversation_group_devices`, and deletion of the exact pending invitation now execute in one `D1.batch()` transaction.
- Before this fix, the delivery receipt was committed by a standalone UPDATE before the group-membership batch. If the second operation failed, the Welcome disappeared from future polls while the target device remained absent from `conversation_group_devices`; its locally saved MLS state could not make progress because the Worker rejected group traffic from a non-joined device.
- Added a transport test that injects a failure after the receipt UPDATE inside the batch and verifies D1-style rollback: the receipt stays undelivered, the pending invite remains, and the same Welcome is still pollable. The retry joins the exact device, retires the pending row, and repeated ACKs remain idempotent.
- D1 `batch()` is documented as one ordered SQLite transaction with all-or-nothing rollback on a statement failure. This is a local feature-branch change only; no remote D1 migration or production binding is involved.
- CI must execute the new failure/retry test and full three-account Chromium scenario before Stage 8 can close. No `main`, production Worker/D1, remote Preview D1, Secrets, DNS, paid resource, PR merge, or APK was changed.

### Atomic group Welcome ACK fix and CI result — 2026-12-09

- Public source review: the MLS specification requires the Welcome's ratchet tree to be available to the joining device; `ts-mls` already uses the Ratchet Tree Extension in SKY's add-member Commit path. OpenMLS issue #2316 documents a separate one-time KeyPackage deletion-before-validation bug; SKY's current client already persists and verifies the joined ClientState before consuming the KeyPackage, so that upstream bug was not copied into SKY.
- Public Playwright issue #41873 documents that Chromium focus emulation keeps pages focused and does not model real background-tab throttling. The previous `bringToFront()` E2E claim was therefore invalid; the current test explicitly dispatches the PWA foreground event rather than pretending Playwright backgrounded the page.
- Code commit `c4dbb9e6257297409ec6228c4a6eec238134c7e8` adds a single-flight/coalescing scheduler for MLS sync, so a sync trigger arriving during an in-flight poll schedules one immediate follow-up.
- Code commit `5c80daa0d5f5256fa711e9252bd30774162ae9f8` fixes a concrete Worker transaction bug: group Welcome receipt update, exact device membership insertion, and pending invitation deletion now run inside one atomic D1 batch. Previously the receipt UPDATE committed before the group-membership batch, so a failure in the latter could hide the Welcome from subsequent polls while the device remained unjoined.
- Added a regression test that fails the membership insertion after the receipt UPDATE and verifies rollback, repeat poll visibility, successful retry, and idempotent ACK.
- CI run `48257566015` for exact HEAD `5c80daa` completed with empty step arrays for both executable jobs and unavailable log artifacts. No TypeScript, unit, Worker, or Chromium step ran; this is not a code-level failure and does not verify the fixes.
- PR #1 remains Draft/open/unmerged. No `main`, production Worker/D1, remote Preview D1, Secrets, DNS, paid resources, or APK was changed.

### Reject orphaned group Welcome ACKs — 2026-12-09

- Tightened the Worker receipt UPDATE: a group Welcome can be marked delivered only when its delivery ID is still bound to the exact pending account/device invitation, or that exact device is already a joined group member.
- If the receipt row exists but the Welcome no longer has a matching pending invite and the device is not joined, the ACK returns HTTP 409 `group_welcome_not_pending_or_joined`; the receipt remains undelivered and the client can still investigate/recover the invitation rather than silently accepting an orphan.
- The check is inside the same atomic D1 batch as membership insertion and pending-invite retirement. Non-Welcome group packet receipts and direct-conversation ACK semantics are unchanged.
- Extended the transport regression test with a separately registered but uninvited device, proving it cannot ACK a group Welcome or become a member without the exact invitation binding. Updated the in-memory D1 model to preserve SQL NULL receipt rows.
- CI runner allocation is still blocking executable verification; this code and regression test remain pending an actual run. No production service, remote D1, `main`, PR merge, APK, DNS, or paid resource was changed.

### Preserve the MLS inbox cursor at an unacknowledged Welcome — 2026-12-09

- Found a client pagination bug in `MlsGroupSession.syncInbox`: it skipped Welcome packets correctly, but still returned the server's cursor after the last row in the page. A skipped, unacknowledged Welcome could therefore sit behind `activeMlsInboxCursor`; the next `listPendingWelcomes(..., after)` poll started after it and never found the targeted invitation again.
- The inbox now advances its cursor only through packets it successfully processed and acknowledged. Encountering a Welcome blocks cursor advancement for the rest of that page; later non-Welcome packets are still processed and ACKed, but the cursor remains immediately before the skipped Welcome so the next sync sees it again.
- Added a regression test for a sibling device without the targeted KeyPackage: its Welcome remains unacknowledged and the returned cursor stays at the prior position rather than moving past the invitation.
- This is a separate client-side correction from the Worker ACK transaction fixes in `5c80daa` and `f87037d`. It targets the exact failure mode where a joining device can lose sight of a still-pending Welcome after pagination advances.
- GitHub Actions runner allocation is still failing before any executable step; code and regression test are committed but require a real CI execution for verification. No `main`, production Worker/D1, remote Preview D1, Secrets, DNS, paid resources, PR merge, or APK was changed.

### Cursor-preserving Welcome fix and CI retry — 2026-12-09

- Code commit `97788fc56e2c9f65f660b5c58959f5046e327a9c` fixes the cursor skip: when `syncInbox` encounters an unacknowledged Welcome, it keeps the cursor before that delivery while still processing and ACKing later non-Welcome packets in the same page. This allows the intended joining device to rediscover the pending Welcome on its next sync.
- The regression test now verifies that a sibling device without the matching KeyPackage leaves the Welcome unacknowledged and does not advance the returned inbox cursor beyond it.
- GitHub Actions run `48259307290`, attempt 2, again completed with empty step arrays for both executable jobs; no typecheck, unit test, Worker dry-run, or Chromium E2E was executed. This is a runner allocation failure, not a test result.
- The latest Cloudflare build notification still reports the Preview deployment for `f87037d`; `97788fc` has not yet been confirmed deployed. Do not direct-device test the cursor change against the older Preview build.
- PR #1 remains Draft/open/unmerged. No `main`, production Worker/D1, remote Preview D1, Secrets, DNS, paid resources, or APK was changed.

### Public-source investigation of GitHub-hosted runner failures — 2026-12-09

- The repeated private-repository Actions signature (jobs end before any visible step, `steps: []`, no runner name/ID in current job payloads, and `BlobNotFound` when retrieving logs) matches GitHub Community discussions #213180 (Nov 15, 2026) and #214765 (Dec 4, 2026).
- Discussion #213180 records a GitHub Free account whose included Actions compute was fully consumed (`$12 / $12`), whose Actions budget was set to stop usage, and which had no payment method; its jobs showed the same pre-step failure pattern. This is a plausible cause to check for SKY, not a confirmed account diagnosis.
- Discussion #214765 reports the same failure on a Free private repository even after repeated reruns, but remains unanswered. Discussion #203003 describes the corresponding empty-step/BlobNotFound pattern as a runner-provisioning or log-storage failure and recommends stopping workflow-YAML churn, checking Actions settings/budget, and escalating fresh run/job IDs to GitHub Support if it persists.
- Current GitHub documentation lists `$12 USD` monthly included compute for GitHub Free, which can be consumed by standard hosted runners in private repositories; included compute is a monetary allowance, not a fixed number of minutes. Official status currently reports Actions operational; the latest listed broad disruption was resolved on Dec 7.
- SKY CI run `48259307290`, attempt 2, still produced no executable steps or logs. Do not spend more Actions attempts until the repository owner checks **Settings → Billing & licensing → Usage → Actions** for included compute and any stop-usage budget. If that allowance is not exhausted and Actions is enabled, preserve run IDs `48259307290` and `48258838990` plus jobs `148148985323` and `148148985829` for GitHub Support.
- Cloudflare Workers Builds check for code SHA `97788fc56e2c9f65f660b5c58959f5046e327a9c` completed with `success`; the GitHub Actions typecheck/test and isolated deploy jobs did not execute, so this is not a substitute for application test verification.
- No paid usage, billing settings, public repository, external runner, `main`, production Worker/D1, remote Preview D1 migration, DNS, PR merge, or APK was changed.

### Cursor-preserving per-Welcome acceptance — 2026-12-09

- Fixed a page-boundary inconsistency in the targeted MLS Welcome flow. `listPendingWelcomes` queried deliveries using the current inbox cursor, but `acceptWelcomeDelivery` restarted its payload lookup from the beginning of the conversation. With enough older unacknowledged deliveries, the metadata page could contain a Welcome while the second lookup could miss that same delivery outside its first page.
- `MlsGroupManager.acceptWelcomeDelivery` now accepts an optional cursor and uses it for the payload poll. `acceptPendingMlsWelcomes` forwards the exact cursor used for the metadata lookup to each acceptance attempt. Existing callers without a cursor remain compatible.
- Added a regression test asserting that the metadata lookup and Welcome payload lookup receive the same cursor.
- Implementation commits: `6a37bda7bf19cef8050018a4f8c840918cd78a45` (manager), `d3d25d477db5cdef1d442ae6ae5ebdd5cd9e8dcc` (service), `cda14fafe5098cc399a35c9b6f8de98f04d3b8ff` (regression test).
- Verification status: the test has been added but has not yet been executed. The last observed GitHub Actions failures were hosted-runner allocation failures before any step began; they are not application test results. An actual executable CI run is still required before this fix can be called verified.
- Current stage remains **8/23 — full group chats**. Third-device Welcome acceptance/ACK and three-way encrypted group messaging remain release gates. PR #1 remains Draft/open/unmerged; no `main`, production Worker/D1, remote Preview D1, Secrets, DNS, paid resources, or APK was changed.

### Cursor-preserving Welcome fix — first CI attempt could not start — 2026-12-09

- GitHub Actions run `48260755549` was created for implementation/test HEAD `cda14fafe5098cc399a35c9b6f8de98f04d3b8ff` and completed as failure before any job step. The verify and isolated Preview deploy jobs both had `steps: null` / no steps; the Preview D1 migration job was skipped. Both log downloads returned `BlobNotFound`.
- This is the same hosted-runner/log-allocation signature already recorded above. It is not a TypeScript, unit-test, Worker, Chromium, or application failure. Do not churn workflow YAML or spend repeated retries on empty jobs; the new regression test remains unexecuted pending an actual runner allocation.
- Run `48260755549`; jobs `148153729485` (verify) and `148153730120` (isolated Preview deploy). PR #1 remains Draft/open/unmerged. No Preview D1 migration, production deployment, `main`, secrets, DNS, paid resources, or APK was changed.

### Manager-level Welcome cursor regression coverage — 2026-12-09

- Extended the real MLS group-manager integration test to use a non-empty inbox cursor when listing the pending Welcome, then pass that same cursor to the first acceptance attempt and the idempotent ACK-recovery retry.
- The test transport now records every `pollDeliveries` cursor and asserts that all three operations use the exact same value. This complements the service-level test and exercises the manager implementation that was changed.
- Test commit: `0eff1bbcd5af17908d9a08427befa48c959cb8e8`. This additional coverage is committed but still awaits execution on an actual runner.

### Manager-level Welcome cursor test — Actions run `48261050901` could not start — 2026-12-09

- The new manager-level regression test was committed at `0eff1bbcd5af17908d9a08427befa48c959cb8e8`. GitHub created CI run `48261050901` (run #891), but both executable jobs again completed with `steps: null` and no log URLs; the Preview D1 migration job was skipped. No TypeScript, unit, Worker, or Chromium step ran.
- This is the same hosted-runner allocation failure, not a result of the code or the new test. The next valid verification signal remains an actual run with executable steps. Preserve run `48261050901`, verify job `148154744285`, and Preview deploy job `148154744996` for the open GitHub Support case.
- Current stage remains 8/23. No main, PR merge, Preview D1 migration, production deployment, secrets, DNS, paid resources, or APK was changed.

### One controlled CI retry after Support escalation — 2026-12-09

- Requested one rerun of failed jobs for workflow run `48261050901` after the repository owner reported submitting the GitHub Support ticket. GitHub accepted the rerun (`success: true`).
- At the latest status read, verify job `148155637460` and isolated Preview deploy job `148155637818` were both `queued`; Preview D1 migration job `148155639661` remained `skipped`. No test step had started at that point, so no verification result is claimed.
- Do not launch repeated retries if this attempt again fails before its first step. Continue only after a real job result is available. Production, `main`, and remote Preview D1 migrations remain untouched.

### Controlled CI retry still failed before steps — 2026-12-09

- The controlled rerun of run `48261050901` was accepted but both jobs completed with failure and empty step arrays: verify job `148155637460`, isolated Preview deploy job `148155637818`. Preview D1 migration `148155639661` remained skipped.
- This confirms the hosted-runner allocation blocker remains unresolved after the retry. No TypeScript, unit, Worker, Chromium or Preview deployment commands ran; this is not an application test failure. Do not retry this empty-step pattern again until GitHub Support responds or runner availability changes.

### Recover a group Welcome after the server committed its ACK but the response was lost — 2026-12-09

- Found a real idempotent-recovery gap in `MlsGroupManager.acceptWelcomeDelivery()`: it polled the server before checking the encrypted local inbox marker. When the Worker committed the group membership/receipt but the HTTP response was lost, that Welcome was already absent from later polls, so the retry failed before reaching the locally committed MLS state.
- Reordered the operation: under the existing per-delivery lock, first scan and validate the account-encrypted inbox marker, then confirm the corresponding MLS ClientState is still restorable, and repeat the idempotent Worker ACK. Only when no local marker exists does the client poll for and process the targeted Welcome payload. The original security ordering remains unchanged: join → atomic local state+marker commit → remove one-time KeyPackage pair → ACK.
- Strengthened the MLS group-manager integration test to simulate the Worker committing the ACK before the first HTTP response is lost. The next poll would therefore return an empty delivery page. The retry must recover from the local marker and complete the ACK without issuing another delivery poll.
- Implementation commit: `ff2efdd166d9635f7f7d554f01ed65235e09162a`. Regression test commit: `e6617509b19b0406ed040cbac7074afcc3a8b843`.
- CI run `48261913813` (run #898) was created for the test commit but again failed before execution: verify job `148157643754` and isolated Preview deploy job `148157644792` both had empty step arrays; Preview D1 migration job `148157646255` was skipped. No TypeScript, unit, Worker, Chromium or Preview deploy step ran. This is the known hosted-runner allocation failure, not a result of the changed code.
- Verification remains pending a real runner execution. Current stage remains **8/23 — full group chats**; third-device Welcome ACK and three-way encrypted group messaging are not marked complete. PR #1 remains Draft/open/unmerged. No `main`, Preview D1 migration, production deployment, secrets, DNS, paid resources, or APK was changed.

### Hide MLS KeyPackage mechanics and automate one-to-one chat setup — 2026-12-09

- Product issue reproduced from the existing PWA flow: after registering a second account and opening a direct conversation, the user had to press a technical "publish my device key" button; the other user then had to find the package and click the manual invitation button. This was an internal MLS handshake leaking into the ordinary messaging UX.
- Direct conversations now prepare the recipient device KeyPackage automatically when the recipient opens the chat. The contact-accepting side automatically polls for that exact peer's KeyPackage, creates the existing durable MLS Commit + targeted Welcome invitation, and retries discovery while the conversation remains open. Direct chats no longer show the manual publish, refresh, inbox-sync, device-list or empty technical-action controls.
- The message composer becomes available immediately while the handshake is pending. The user can type a draft; Send remains disabled until this device has accepted the Welcome and its MLS group state is committed. An early submit keeps the text in the field and explains that sending will unlock after setup. A browser E2E now types a draft before the peer opens the chat, then checks that the same draft is preserved and delivered after the automatic handshake.
- Group behavior remains intentionally differentiated: the group creator still selects the next member/device, while the invited member's KeyPackage publication is automatic. The three-account E2E no longer manually publishes the third invitee's key. Existing creator-device authorization and Welcome acceptance checks are unchanged.
- Also corrected composer permissions for an already-joined sibling device: joined MLS membership grants sending/typing even when that device has no creator/recipient invitation role. The invitation role is required only for an unjoined device preparing a new handshake.
- Relevant implementation commits: `c921c3e9d8fab1ea7685c803e8fcb57bb6d571ce` (automatic direct discovery/handshake), `946d9e1f1d71a50b457f834e54243740601327a2` (auto setup on open and hide manual controls), `cb71c03acd73bbb5c9c336a052c67500ff421147` (plain-language connection status), `6f2d35f9044238adb63cd575fed821c58c9b5e2a` (editable pre-connection draft), `34b857f6344e6ba04fa51be7c8dad95188fdaf73` (retain draft and keep send locked), `2e861c54ab17734ba3cc56f25ff382cdb3e3a68e` (hide empty technical action strip), `bfc7ed51bcd5e41a2cced8b4600a7529e03790e5` (preserve composer for joined sibling devices).
- E2E commits: `e4733b8225c0041781c7d47c8e55dad794af7a14` (automatic direct and group setup expectations), `cbc25c12735d127671636f65303c80fdd2e3f782` (automatic third-member KeyPackage), `8a10a2feaab2866b5750e295e81fcac94516329b` (compose draft before peer opens chat), `59d6f8c0fabac9ef83bb87e38c20b9a53c65c542` (recovery without manual publish/sync), `70317a67efe08f88ac8b8b1c8d4ab08fb8c48519` (group invitation label alignment), `96bd2a9faa4cbad0058ba5e98224ddb7cbc8d52c` (assert direct chats hide all technical controls).
- Verification blocker remains unchanged. CI run `48263528337` (run #910) and run `48263632449` (run #912) completed before the first step; verify/deploy jobs had empty step arrays and Preview D1 migration was skipped. Latest run `48263853875` (run #913) for joined-sibling composer fix also had empty step arrays: verify job `148164175574`, Preview deploy job `148164176275`; migration job `148164180038` skipped. No TypeScript, unit, Worker, Chromium or Preview deploy commands ran. This is GitHub hosted-runner allocation failure, not a result of the application tests.
- Stage remains **8/23 — full group chats**. The new direct-chat UX and revised browser E2E are committed but unverified until a real runner executes. The three-account Welcome ACK and bidirectional encrypted messaging gates remain open. PR #1 remains Draft/open/unmerged; no `main`, Preview D1 migration, production deployment, secrets, DNS, paid resources, or APK was changed.

### Prefer the newest unclaimed MLS KeyPackage — 2026-12-09

- Follow-up review of the automatic direct-chat handshake found a page-starvation edge case in the Worker KeyPackage discovery query: rows were ordered oldest-first with a hard maximum page size of 20. After repeated logins or chat opens, 20 older unclaimed packages could hide the newly published package, leaving the automatic initiator waiting even though the recipient had prepared its device.
- Changed both KeyPackage listing query variants (legacy schema and group-aware schema) to order by `created_at DESC, package_uuid DESC`. This preserves deterministic ordering while making the newest valid package discoverable first. The client already selects the first matching owner in the returned list, so it now naturally chooses the freshest package for a direct chat.
- Expanded the Worker transport regression test by seeding 20 older unclaimed packages for the same recipient before listing. It verifies the 20-row page still puts the newly published package first, for both legacy and group-aware query paths. The test mock follows the actual SQL ORDER BY direction so reverting the Worker query to ASC makes the regression fail.
- Implementation commit: `dbd52b43d5e98f35dc9a484ef992618a07b38111`. Test fixture/contract commit: `d24b82524d1273ba175d728389a4f95c28e1bbf3`. SQL-aware mock commit: `2980a49075c6809d99f515e63932258c8b076754`.
- Verification is pending: the earlier Actions runner allocation failures remain the last observed execution state. No application test result is inferred from empty runner jobs. No production Worker/D1, remote Preview D1, `main`, secrets, DNS, paid resource, PR merge, or APK was changed.

### Newest-first KeyPackage query — CI runner result — 2026-12-09

- CI run `48264274392` (run #918) was created for the newest-first KeyPackage query and regression test. It again completed before any executable step: verify job `148165596537` and isolated Preview deploy job `148165597270` both had empty step arrays; Preview D1 migration job `148165599181` was skipped.
- No TypeScript, unit, Worker, Chromium or Preview deploy command ran. This is the known hosted-runner allocation failure and must not be interpreted as a failing or passing result for the new sorting change. Do not retry empty-step jobs repeatedly.

### Make one-to-one MLS controls fail-closed in the initial page markup — 2026-12-09

- The previous automatic-chat implementation hid direct-chat controls inside `openConversation()`, but the HTML template still emitted the manual KeyPackage, device-discovery and inbox-check actions as visible elements before that function completed. This left the UI dependent on successful/early client initialization and made the old technical workflow visible in the first paint.
- Changed the initial HTML so the entire MLS action strip and KeyPackage list start with the native `hidden` attribute. Added an explicit CSS `[hidden]` rule so flex/grid styles cannot override the hidden state. The existing `openConversation()` logic deliberately reveals the list/actions only for group conversations; a group creator still gets the group member selector, while group recipients and all one-to-one chats keep manual device operations hidden.
- Source commits: `aa95f6799de9287dcbe8cb0470c9a2f1a1a6b518` (safe initial markup), `aaa0627772520ef46394d7f1ac46a46f484caf6e` (CSS hidden-state enforcement).
- CI run #924 (`48265046384`) for this checkpoint failed before execution: the TypeScript/test job `148168199654` and isolated browser Worker deploy job `148168200345` both returned empty step arrays; Preview D1 migration job `148168202824` was skipped. No typecheck, unit test, Chromium test, or preview deployment ran. This confirms the revised build has not yet been delivered to the browser Preview environment; refreshing an older deployed URL will continue showing that old build until deployment succeeds.
- Runtime verification is pending. Stage remains **8/23 — full group chats**; the three-account Welcome ACK and bidirectional encrypted group-messaging gate remain open. PR #1 remains Draft/open/unmerged. No `main`, production Worker/D1, secrets, DNS, paid resources, or APK was changed.

### Make one-to-one messaging behave like an ordinary chat — 2026-12-09

- The user-facing requirement is explicit: a person opens a direct chat, types and presses Send; device keys, KeyPackages, Welcome acceptance and MLS setup must remain internal application behavior. The user must not be asked to publish a key, find a peer device, poll invitations or understand MLS.
- Direct conversations now hide the complete setup panel (not only the buttons and key list). It starts hidden in the HTML and has a dedicated CSS `[hidden]` rule so the panel's `display:grid` styling cannot accidentally reveal it. The technical strip/list also start hidden; group creators still get their explicit member/device selection controls.
- Direct-chat initiator selection now uses the durable `created_by_public_id` on the conversation record (the account that accepted the contact request and created the direct conversation). This makes both accounts agree on the same initiator/recipient roles without depending only on the contacts list having finished loading.
- Send is available during the initial direct-chat handshake. If the user presses Send before the fresh Welcome is accepted, the message stays in the composer and is marked for automatic submission. Once this device has joined the MLS group, the app submits the retained composer text itself; plaintext is not put into the outbox until the joined MLS state exists. Pending drafts are scoped to one conversation, switching chats clears the unsent draft, and clearing the draft cancels its pending-send marker.
- Direct-chat feedback no longer exposes MLS/KeyPackage terminology: the user sees ordinary sending/sent/retry wording. The explanatory footer is simplified to “Сообщения в SKY защищены.”
- Browser E2E now verifies the direct PWA composer can be used before Welcome, the whole device setup panel stays hidden, Send queues the draft, a targeted Welcome leads to automatic send, and the composer clears only after the joined client has saved the message. Test commit: `547ed55648d8162421015307d25dacbfb52f0e01`.
- Implementation commits: `08181f0aa282acdfa95a34f66154a8a8bae9c073` (hide the whole panel, durable role selection, queued send), `cad04e376e996a5a19392b10933c58f482f5eb90` (CSS hidden-state enforcement), `90cd7064c3eba3aefa2c16701ca279ce3280a863` (plain-language direct delivery feedback), `b15cb0a10d74145e43cf89cee81af6d271298466` (preserve send-queue availability through invitation setup), and `cf5bbe691806bb093ac000bc8693e561bb986358` (scope pending text to the active chat and allow cancellation by clearing it). Earlier fail-closed markup commits: `aa95f6799de9287dcbe8cb0470c9a2f1a1a6b518` and `aaa0627772520ef46394d7f1ac46a46f484caf6e`.
- Verification is blocked before application code executes. CI runs #927–#931 include jobs with `steps: null` and `logs_url: null`; no checkout, Node setup, typecheck, unit test, Chromium test, build or Preview deploy ran. Latest observed run #931 is `48266380962`, on commit `b15cb0a10d74145e43cf89cee81af6d271298466`; verify job `148172759911` has no steps/logs and Preview deploy likewise failed before execution. The current head `cf5bbe691806bb093ac000bc8693e561bb986358` has not yet produced a workflow run in the queried Actions API.
- GitHub Status currently reports Actions operational; recent public GitHub Community reports describe this same 0-step/no-log signature as a pre-runner provisioning failure. Because this repo is private, included compute and account budget restrictions may block hosted-runner allocation; the exact cause requires the owner's GitHub Billing/Actions annotation and cannot be read from the available repository connector. See the run link and GitHub billing guidance before changing workflow YAML or spending more code commits solely to retry CI.
- The latest Preview remains older and does not contain these commits. Runtime verification and deployment remain pending; do not ask the owner to refresh the old Preview as though the new build had been deployed. Stage remains **8/23 — full group chats**, not complete. PR #1 remains Draft/open/unmerged. No `main`, production Worker/D1, Preview D1 migration, secrets, DNS, paid resources, or APK was changed.

### Real-time web messenger foundation — 2026-12-09

- The owner identified a core product gap: an open SKY page did not update like a live messenger. The prior client only polled unread counts every 15 seconds and the currently open MLS conversation every 5 seconds; incoming activity in another conversation did not reliably update the chat list or badge without a manual page refresh.
- Added an account-authenticated WebSocket endpoint backed by a Cloudflare SQLite Durable Object. The connection is opened at `/api/v1/live`, with ping/pong heartbeat, exponential reconnect, browser online/offline and page visibility handling. The Durable Object stores no message contents; it forwards only small invalidation events (`message.created` / `conversation.changed`) containing the conversation ID and timestamp.
- Isolated WebSocket rooms per registered device. Worker authorization binds the room to the current account and registered device. Live fan-out consults active, unrevoked device registrations and unexpired sessions; MLS deliveries can target the exact device receipt rows. This prevents a revoked or expired device session from receiving new live invalidations merely because a stale socket remains open.
- Added event publishers for MLS deliveries, group Welcome finalization and KeyPackage publication, delivery/read receipts, ordinary encrypted messages, contact changes, group creation/invites/cancellation and group rename. Message payloads and MLS cryptographic material are not sent over WebSocket; clients retrieve them through the existing authenticated/MLS delivery APIs.
- The browser refreshes the conversation list and unread-chat badge on live invalidations. When the current chat receives an event, it syncs the active MLS inbox immediately. When the socket is unavailable, the client retains bounded recovery polling: active-chat synchronization every 5 seconds and list/unread reconciliation every 15 seconds. Once the live connection is restored, the client reconciles missed events and disables the redundant active-chat poll for an already joined conversation.
- Unread counts now include queued active-device delivery receipts, not only receipts already polled by a device. This allows the unread chat badge to appear as soon as the server has durably queued the incoming message.
- Conversation list ordering now compares the newest legacy encrypted message and newest MLS application delivery in both group-aware and legacy Worker query paths.
- Added `test/live-events.test.mjs` for validated event fan-out, account-wide invalidation, malformed event rejection, active-session/device routing and explicit device-target routing. Added a Worker route test requiring a WebSocket upgrade.
- Implementation checkpoints include `aac5342006e3249c9a2d09938e6c4182d1b684fb` (Durable Object), `05b267e7b4e53e9e9c34cb05f08f17cc9d0c7e5e` (Wrangler namespace/migration), `f7fbc99c4f71f1c317ad554d50a79336244c7604` (authenticated Worker route), `ecbdaa5120904b24981d4c02ee922093a6279528` (MLS live notification and unread semantics), `5c1a8ede9ca7a060d53ab2bf6cd8434d6aec2262` (browser connection/reconnect), `0804346772b03caa1c8e5d859f4f8e58ab2b4284` + `7ae30ae9e53d07103f9ec2e6bd9ecb61ee05162a` (message list activity ordering), `d4f2bb1a05f3553c74cf5ba5d3d9b625195e8f08` and `df16b57c8d543e88da5d1e76a9f654c2172a15b2` (offline fallback), `ddfea3a0bb99a3b798c68241e78241cc5285108b`, `c9479219e998a6db6087d8ae9f3dc5418ce410df`, `ccb91e4dd5f0f395aa10927e2a47af051e2b13df` and `31f01dc7358a41ea27e5c79d1ae6c484c5ec7470` (device/session isolation and exact MLS target routing), and `014f71e26c942cc1fc1348f1a06e3853e21eeb18`, `12672b44a85e60a9fe2380c4fead79745cd890b3`, `74c413f79e7594581abc267d0bfc605068459cb2` and `6a24b55f8c9318d12f7615dff1eb6c858e5baedf` (regression test sources).
- Verification status: the tests have been committed but **not executed**. GitHub Actions remains blocked at runner provisioning by the previously documented billing/spending-limit failure. No Action run/retry was launched for this change. Cloudflare Preview deployment has not been confirmed for this head; an older Preview URL does not include these commits. The Live feature must not be described as running in the user's browser yet.
- Current branch head at this checkpoint: `a137785abbaac5911c3f5ee552b6bce871dbaeb1`. PR #1 remains Draft/open/unmerged. The `main` branch remains at `16ac1d585d3ec10473827c672263cfa67d96c4c7`. No production Worker/D1, remote Preview D1 migration, secrets, DNS, paid resource, PR merge, APK or Android release was changed.

### Live-mode hardening and queued-unread regression — 2026-12-09

- Follow-up review tightened the device boundary: exact MLS receipt targets are revalidated against both `account_devices.revoked_at IS NULL` and an unexpired `sessions` row immediately before sending a live invalidation. Account-wide events are expanded only to devices with active, unexpired sessions. This is in addition to the per-device Durable Object namespace and Worker authentication check.
- MLS delivery notifications are sent to the exact device IDs recorded in the delivery receipt rows. Group invitee publication wakes only the original active creator device; group Welcome finalization wakes only the target account/device pair. Account-level contact/group metadata events continue to reach all active devices belonging to the account.
- The active-chat fallback now also starts while the browser is still in WebSocket `CONNECTING`, so a stalled network handshake cannot leave an already-open chat without message synchronization. The 15-second fallback refresh now reconciles the complete contact/chat list while Live is unavailable, rather than only refreshing badge metadata.
- Added a transport regression case proving a queued MLS application delivery counts as unread before any device has acknowledged polling it. Updated the in-memory D1 model to match that server contract. Added targeted device routing and expired/revoked-session suppression tests.
- Final implementation checkpoint before this log update: `cf2dabc84de4672aa4b558714a6234c21499f860`. These additional tests remain committed but unexecuted due the existing GitHub Actions billing/runner block. No typecheck, unit test, browser E2E, Preview deployment, production deployment, or APK result is claimed.

### Keep the Send button stable during background MLS sync — 2026-12-09

- Fixed the visible five-second Send-button flicker. `syncActiveMlsConversation()` previously set `#mls-message-send.disabled = true` at the start of every inbox refresh, then recomputed the disabled state in `finally`. The user could see the button deactivate/reactivate on every background poll.
- The Send button availability is now derived from actual composer conditions: joined membership (or an allowed direct-chat queued draft), an explicit send currently in progress, an invitation currently being prepared, or a retained pre-connection draft. Background sync no longer disables Send, and sync completion simply reapplies the same real composer state.
- An explicit Send click during an already-running background sync is accepted. The explicit send action reserves the composer, waits for that in-flight sync to release its MLS operation slot, then reads the current textarea value and queues it. Text entered while reconciliation was running is therefore not discarded. New background syncs are held off while the message is being queued/sent.
- After sending, the composer is re-enabled from the actual joined/send state before post-send reconciliation; the refresh itself no longer causes a false disabled state.
- Added a browser E2E regression to `scripts/test-local-worker-auth-e2e.mjs`: it holds the next MLS delivery-poll request open and asserts that the Send button remains enabled during background sync.
- Implementation commits: `7c283bc5a59935009adb3d1484dce117211a61c2` and `7786ab331bae1d947f22db3526258270265b3d09` (composer availability and serialized send), `8a1ad2ea8e0a0bee844884da3d708aa8a904d245` (post-send composer remains available). Regression test commit: `002685b713cebc2ff49449267234903c9c838a58`.
- Verification status: the source and E2E regression are committed but **not executed**, because the previously documented GitHub Actions billing/runner block remains active. No Actions run/retry, Preview deploy, production deployment, or APK was started.


### MLS group member removal — 2026-12-09

- Added migration `0016_group_member_removal_coordination.sql` with a durable one-Commit coordinator for each (group, removed account). The original active creator device is the only allowed coordinator until group admin roles are implemented. Claims are non-expiring so a competing device cannot build a Remove Commit from the same MLS epoch.
- Added the signed device-proof claim endpoint `POST /api/v1/conversations/{conversationId}/mls/group-member-removals/{memberPublicId}/claim`. The Worker verifies the original creator account/device, active device state, joined group membership for both creator and target, and rejects pending invitation or concurrent epoch-change operations.
- Added client transport claim/signature binding and `MlsGroupSession.removeMember()`. The client scans authenticated MLS leaf credentials, derives the target device from the locally held ratchet tree, refuses partial removal if multiple target device identities are present, creates an MLS Remove/Commit, and persists the advanced state plus immutable Commit bytes in the encrypted outbox.
- Added dedicated outbox routing. Retrying after a lost response reuses the saved Commit and idempotency key; it does not construct a second Commit. The server requires the signed group-removal target metadata to match the durable creator claim.
- The Worker accepts the Commit and records the one-time coordinator delivery in a D1 batch, creates receipts only for remaining joined group devices, removes the target's outstanding receipts and group-device membership, and removes account-level conversation membership only when no other device membership remains. This is group-scoped removal; it does not revoke the person's SKY account or other conversations.
- Serialized group epoch changes against invitations, other member removals, and device revocations. Group invitation creation now refuses while a member removal is being prepared; database triggers provide a second guard.
- Added a creator-device-only “Удалить из группы” control for joined members, excluding the creator. Confirmation text explains that only this group is affected. The user-facing action loads the existing local MLS state, commits removal, flushes the durable outbox, closes the group session, and refreshes the roster.
- Added a server transport regression test covering rejection from a sibling creator device, a successful original-creator claim, idempotent claim retry, and rejection of a concurrent second-member claim.
- Code commits in this implementation sequence include `3b37eb88684bca5c510fc103bf0c6d6750ab5ad7`, `2b625f0b5b2538d63bdec25237cb1ad717048fcd`, `af1905e40f9896b9e5a26fe871045e8cfb051fff`, `097ec19ec0a115afe7b1205ab2d8e495a9d4b81d`, `a239b0c7b1a5c0b09f3d8d0edc506ceec19d4e91`, `1245fa40317fd0f2a9f6ac8f1181fd49b16e92a3`, `a1db51515392dc3b480fb821a433c397db36c593`, `f7298b433f4c7b7db59e421c5ed528254345f156`, `b897f656c0746a9db01f4acfbc0db049c1d42c3e`, `c129cfc65da519a6e53c1daed7f39cb9c8bc3252`, `3af65fa6c029cfe75bbdcb619557e65e58863df1`, `f19960b90f7ac5296e01d59bb4c2ea39db807c4c`, `3e13fd3bf8b829536dffe00d4c07f935f2144111`, `97000e6f5c296b63cf3f7d87cd75237085f1c4b2`, `f2eccb11bff15576c7bf59baf10d9df317ba17c7`, `521c317e0ca2ac19eb97fcabec32f956dbcf6150`, and `526a94d1f185bf075d558262679c1aba75c4d70b`.
- Current verification boundary: branch source and migration are committed. The newly added regression test, TypeScript checks, unit tests, local Worker E2E, Chromium E2E, and Preview behavior have **not** been executed because the existing GitHub Actions billing/runner block remains. No Actions run/retry, Preview deploy, production change, PR merge, or APK was started. Stage 8 remains in progress pending the full three-account MLS group E2E and real removal/rejoin checks.


### Same-device MLS group re-invitation after removal — 2026-12-09

- Fixed the re-invitation path for an account that was removed from a group and later added again on the same browser/device. The device may still hold its previous encrypted MLS ClientState and a local cache entry for the old KeyPackage expiry; neither is proof of current membership or of a still-available server KeyPackage.
- The PWA now treats a server roster entry showing this account in the pending-invite slot as a pending rejoin. A stale local ClientState can keep encrypted history visible, but it does not unlock the composer while the device is waiting for its fresh targeted Welcome.
- A re-invited device publishes a new one-time KeyPackage even when its in-memory expiry cache remembers the previous package. The old package was consumed on the original Welcome and must not suppress a new publication.
- On accepting the fresh targeted Welcome, the client replaces the old live ClientState for the stable conversation-derived group record. It discards obsolete encrypted transport-outbox packets from the previous epoch so old ciphertext cannot be delivered after rejoin. It deliberately retains the transport-inbox history records so the previous local encrypted chat history remains available.
- The conversation sync result now distinguishes a stale group state with a skipped Welcome (not joined) from a successful fresh Welcome acceptance (joined). If this account has multiple Welcome deliveries and at least one is accepted by the current device, its new membership is considered joined; a Welcome for another sibling device remains unacknowledged.
- Added a client service regression case for a stale local group state while a targeted Welcome belongs to a different KeyPackage/device. Added an MLS manager flow that removes a joined account, re-invites that same account/device, accepts a fresh Welcome, checks that the new epochs match, confirms old encrypted inbound/outbound history survives, confirms previous-epoch outbox items are gone, and sends a new-epoch message successfully.
- Extended the three-account Chromium PWA E2E to remove the third member, verify the remaining two continue in the group and the removed user keeps their direct conversation, then invite the same account/device again, require a fresh KeyPackage and Welcome, verify old local history is still visible, and send a new encrypted group message after rejoin.
- Follow-up commits include `155e6ba6324e6a6d30cb85c42bd7f9d91ff94712` (stale Welcome is not membership), `20db60bb43f8ed1703c977016dc5070440adfd77` (replace stale group state on Welcome), `c026b8050716e006b35ca13cbb371327b366de45` and `45a473383f05a2809def4e5d650c143488205a2f` (pending rejoin UI/composer guard), `e0688fd00f0981727dba4a43d410eb2268b8eb6b` (accepted Welcome membership), `93bb7651a09c1317b84f22c357c5e3b17786f2ae` (status cleanup), `9fdc0d797487c630a87011345aab7cd59efb9bba` (stale state service regression), `199c5cabd0d87eed53ee31fc3dd613a18899082e` and `cd773e359147f97754b79fbd002cf7c4997d070d` (same-device rejoin manager test and exact outbox retry assertion), `d9d25d4cd9f165f4402a8c839caf1c7b6d5bf743` (republish consumed KeyPackage), and `263d8456ccd02f159cb35b5c82e8c819f41e46aa` (three-account PWA re-invite E2E).
- Verification status: all code and regression additions are committed, but none of the newly extended unit, migration, typecheck, local Worker, or Chromium E2E tests has been executed. The documented GitHub Actions billing/runner block remains active. No workflow was started, no Preview or production deployment was made, and no APK was built. Stage 8 remains open until the three-account lifecycle has actually passed on a runnable test environment.


- Follow-up E2E assertion: the post-rejoin message from the creator to the re-invited account must also appear in the still-joined third browser session. This checks delivery to both the returning member and an existing member in the new epoch (`d21dd5c5584fc8985bfc3d1fa3e6b0fbaaa2ba25`).


- Follow-up hardening: live `conversation.changed` events now await the conversation/roster refresh before running MLS sync for an open group. This closes the window where an old local group state could transiently make the composer appear joined before the pending re-invite roster state arrived. Ordinary `message.created` events retain the fast sync path and do not wait for a full list refresh (commit 54be819e0f233e1a7f43be0d4fd8884db672df34, refined by 26a41ac2f05a75641c56200bcc36e89697a262ec).
- The same-device re-invite Chromium E2E now also asserts that the Send control remains disabled while the device is waiting for its fresh Welcome, then waits for it to unlock after acceptance (commit d222a2238ff201ecc64175ada24db62510b0b58b).


- Further rejoin hardening: a fresh KeyPackage published for a pending rejoin is tracked separately from the consumed package's old expiry cache. The five-second fallback poll now reuses the still-valid fresh package instead of publishing duplicates. An unclaimed rejoin package is retained across an invite cancellation until it expires or a Welcome is accepted. The PWA E2E now waits one fallback interval and asserts that exactly one KeyPackage remains available. Commits: `0173c4724ef133a53aa41e699b35f17b79ffe460`, `383f600307e67518bb02c60ec77fc39cb46139db`, `503d63bee9afaff05930faf86f114da4e2a2dc6a`.


### Bind MLS inbox and outbox operations to the owning conversation — 2026-12-09

- A focused review found that an already-open MLS group session accepted any syntactically valid conversation UUID in `syncInbox()` and `flushOutbox()`. The signed transport validated the UUID format, but the session itself did not verify that the requested conversation ID derived the same stable MLS group record as the open session. This left room for an application-level cross-conversation routing mistake.
- `syncInbox()`, `flushOutbox()` and `send()` now fail closed unless `mlsConversationGroupRecordId(conversationId)` exactly matches the current session's `recordId`. The checks run before polling, sending, or advancing the MLS sender state. This binds inbound processing, queued ciphertext delivery and local message-history metadata to the same group.
- Added a regression case using a second valid UUID: mismatched inbox polling is rejected before the delivery transport is called; mismatched outbox flushing is rejected before any packet is sent; and mismatched message queueing is rejected without advancing the MLS epoch.
- Implementation commits: `2107c1fc0b50e10ada8cfa481730ce6b8ae3ed41` and `e8c475f9546325f663cc922805b2a01e32d150f9`. Regression-test commits: `0c38807b992f7f6493bff165e0b55b2bf5ada3f9` and `d1dfbf7ae7a2f810bd8bd6719f3f8398737b02fe`.
- Verification boundary: test source is committed but was **not executed**. GitHub Actions remains blocked by the previously documented billing/runner limitation; no workflow retry, Preview deployment, production change, PR merge, APK, or Android build was started. Stage 8 remains in progress.


### Bind MLS invitations to the owning group before epoch changes — 2026-12-09

- Follow-up review found that `MlsGroupSession.addMember()` validated the conversation UUID and recipient/KeyPackage metadata, but did not independently verify that the conversation ID derived the same stable group record as the currently open MLS session. The invitation ledger happened to detect this only when present; its binding is optional at the lower-level manager API.
- Added an unconditional `mlsConversationGroupRecordId(delivery.conversationId) === recordId` guard before processing the KeyPackage or calling `createCommit()`. A cross-conversation invitation now fails before any cryptographic state mutation or outbox write.
- Added a regression to the existing manager lifecycle test: a different valid conversation UUID without an invitation-ledger payload is rejected, and the sender's MLS epoch remains unchanged.
- Implementation commit: `c43aae7e3497df68ec91219f9e361cb45afa11ce`. Regression-test commit: `33332af01496e56f2ef0161415344daf37ac057b`.
- Verification boundary: the regression is committed but **not executed**. GitHub Actions remains blocked by the known billing/runner limitation; no workflow retry, Preview/production deployment, PR merge, APK, or Android build was started. Stage 8 remains in progress.


### Group descriptions in the web/PWA client — 2026-12-09

- Implemented the next visible group-profile feature from stage 8: a group now has a persistent description (up to 280 characters), displayed to every joined participant in the group panel. The original active creator device is the only device allowed to edit it, matching the existing group-name authority boundary.
- Added migration `0017_group_description.sql`; existing groups receive an empty description by default and keep their current name/creator metadata.
- Added authenticated `PATCH /api/v1/conversations/{conversationId}/description`. The Worker checks group membership, requires a registered device, enforces the 280-character limit, and updates the row only when the exact original active creator device is joined. It sends a metadata-only `conversation.changed` Live event to the other group members; no message body or MLS key is involved.
- Extended the group-members response and browser API with the description. The PWA shows it to all members and renders an edit field only on the creator device. Save/clear works without reloading the page; the Live invalidation makes other open clients refresh their group details.
- Added migration-script assertions that old groups receive an empty default, updating a description preserves the group name, and a 281-character value is rejected.
- Commits: migration `37f466d802228071cac1286a1af235e8c557c40e`; Worker route and response `2521e1e3cae278b1894949cd53d28b7a302d397b`; browser API `551d13fe284b159552dc314fd37718355ccc0d05`; PWA UI `111ce904fd8f5a945fae504b14bf386718165a92`; styles `c57478c49d92873587b76c3815d6356d7e4a6c3d`; migration assertions `99bf8da588e710bd976df96ddbf93516b23e5ef1`.
- Verification boundary: no tests, typecheck, Preview deployment or browser E2E were run because the GitHub Actions included-compute limit is exhausted. This is committed implementation, not a confirmed live deployment. No `main`, production Worker/D1, PR merge, APK or Android build was changed. Stage 8 remains in progress.

- Integration follow-up before stopping: corrected the description route's path matcher and selected `g.description` in the actual group-members query (the first implementation had put the extra column in the idempotent group-creation lookup instead). Fix commit: `1bca1da7e6d2e99bad4a5b774676594257ddaa08`. Runtime/typecheck is still pending because Actions quota is exhausted.

### Group administrator roles with MLS-safe authority boundaries — 2026-12-09

- Added migration `0018_group_admin_roles.sql` with a separate per-group admin role, a foreign key back to group membership (role removal follows membership deletion), and a trigger that accepts a grant only from the group creator to a different account that already has an active joined MLS device.
- Added authenticated `PUT /api/v1/conversations/{id}/admins`. Only the original active creator device can grant or revoke roles. A target must already be a joined group member; the owner is implicit and cannot be assigned a second admin role.
- The members response now includes owner/admin/member labels. A group admin's ability to edit the name and description is checked against that exact active device's joined MLS membership, not merely the account session. The PWA exposes owner-only “Назначить администратором” / “Снять права администратора” actions and allows admins to edit group name/description.
- Deliberately did **not** delegate participant addition/removal or MLS epoch changes to admins. These actions still use the original creator-device Commit coordinator; moving that authority requires a separate protocol change and tests for signed Commit ownership and epoch serialization.
- Added migration assertions for valid owner-granted roles, rejection of a not-yet-joined member, rejection of an owner self-role, rejection of a non-owner grantor, and demotion. Preview compatibility is fail-closed: before migration 0018 is applied, the roster still loads without admin roles and creator-only name/description edits retain their previous SQL authorization; admin controls are not exposed.
- Source checkpoints: migration `c4a2c5286e5334d25647622bc8b0fe51f9e69b18`; API `31050b907c227f47c244bbaa23f076ab0d5302c0`; admin metadata authorization `5a62a917889ab3d5c8d3b1cd4af773504aa8cff6`; member roles/capabilities `595a8e320f91a690b606e73a9709b1c59ce1955b`; client API `bb41cb7ff85abcd8835dd17f5bc9b74907cd3028`; UI `c0320bef6ce353dd61cd6d8da48d8ef0e8319cb7`, `780c356d04389637e6e7c5bf2e5788c60a47d216`, `2a73651fa1dedd9f8e2a93a38ff1208c69b71ed2`; migration tests `721f0e92ec13f3169a9026b411f12e76bf857a5f`; Preview migration fallback `77a6b53937e6f5e665a09fe744c80827e6137e73`, `46717561b7cad9e36f58aeaccefeeae30200768c`, `d85093618b9c0e2f29ede3fd693e7826263e4666`.
- Verification boundary: the new source and regression assertions are committed but **not executed**. The latest known CI run before this batch (#1046, run `48298109979`) failed before any job step; CI and Preview deploy jobs exposed empty step lists and no downloadable logs, so no typecheck, unit test, browser test, or Preview deployment was performed. No CI retry was started to conserve the GitHub Actions allowance. Migration `0018` has **not** been applied to remote Preview D1; deployment remains gated on its separate explicit migration workflow. No production Worker/D1, secrets, DNS, paid resources, `main`, PR merge, or APK was changed. Stage remains **8/23 — full group chats**.

### CI checkpoint for group administrator implementation — 2026-12-09

- PR #1 current source checkpoint `b76c97aa4448ae5c13e7431ca7c1766004a40d3e`; PR remains open/Draft and based on the unchanged `main` SHA `16ac1d585d3ec10473827c672263cfa67d96c4c7`.
- Automatic CI run **#1060** (`48300691183`) ended in failure before execution: verification job `148291863024` and Preview deploy job `148291863488` reported no steps (`steps: null`); their log blobs are unavailable (GitHub `BlobNotFound`). The isolated Preview D1 migration job `148291867418` was skipped.
- Therefore this run did not execute TypeScript, unit tests, migration checks, browser E2E, Worker dry-run or Preview deployment. Do not treat the failure as an application test result. No retry was started; preserve the remaining Actions allowance.
- Migration `0018_group_admin_roles.sql` is still not applied to Preview D1. The schema-only SQLite smoke check passed locally, but the committed full `scripts/check_migration.py` and Worker code remain unexecuted pending a functioning runner and the separately approved Preview migration workflow.

### Revocable group invite links and owner-approved join requests — 2026-12-09

- Added migration `0019_group_invite_links.sql`. It stores only an HMAC digest of a 256-bit random bearer token, not the token itself. Links are limited to 24 hours, 7 days or 30 days, have a maximum of 100 join requests, and one newly issued link revokes prior active links for that group.
- Added immutable schema guards: link identity/owner/device/expiry/limit cannot be rewritten; usage increments at most once per request; revoked links cannot be reactivated. Join-request identity/origin are immutable and a request can move only once from pending to approved/declined. A partial unique index allows one pending request per account/group.
- Opening a link uses a URL fragment (`/#join=<token>`) so the token is not sent in the initial HTTP request or Referer query. The authenticated PWA posts the token in the request body after the user presses “Запросить вступление”. The Worker HMACs the token with the existing `AUTH_INDEX_SECRET`, checks expiry/revocation/use count and the original creator device's still-active MLS membership, then creates a pending join request only. Duplicate pending requests are idempotent and do not consume another use.
- Added owner-only list and decision routes for join requests. Approval uses a D1 batch to add the account to the group conversation and the existing single-flight pending-MLS-invite slot; it does not mark the device joined. The invitee must open the group, publish a device KeyPackage, receive the targeted Welcome and complete the existing MLS acknowledgement flow. Decline records a terminal decision. Approvals remain serialized with group invitations and removals.
- Added creator-only link creation/revocation and active-link metadata. The complete URL is shown and copyable on the device that created it; after a page reload the server can report expiry/use count and permit revocation, but cannot reconstruct the bearer token. A new link replaces the old one.
- Added PWA controls for link duration, generation, copy, revoke, incoming join requests and approve/decline actions. A URL containing the fragment opens a small join-request prompt after the user is signed in and has confirmed a device. The client clears the fragment after the request succeeds and keeps the confirmation visible.
- Added SQLite migration assertions for creator-device-only link creation, 30-day expiry ceiling, digest immutability, requests by non-members without accidental conversation/MLS membership, duplicate-pending rejection, member rejection, one-way decline, usage increment limits and irreversible revocation.
- Source checkpoints: migration `cbe1f68ea083c5271e6a5679c8f2c24b280fe838` and hardening `cc72ab828602de8172b36289ebffefdd50c16831`; Worker routes `9660fe0c6b94f9b889d53543f57ba9b67fc5b4e3`, creator-device revalidation and link metadata `1b71592616cfb3b57e9ab686a04bc91d2786ec78`, type hardening `046d4acd92b4804dab731068963930720abada25`; API `1867d1e83c4ffad258c9fd71a9f11a6d7d389f35`, link metadata API `c4e2744d8c14025bcd32c6284adf335e13710bc3`; UI `ddfcf3876fbf16b97a36c8f5e55f68ee2492d5c0`, request decision UI `989700d147e2b6b9e75bf59b8024df605c6dd301`, link form/actions `31dbdb841f3e800a032aa34e66d0eae008b4c99d`, styles `9d160407e01706c62bc9f7c125548e3082e0a01d`, link state restoration `02f8d6e23bbcd000dc87162563bf2a8686c6bf27`, in-session link retention `83e01404d461b39949752555f5b73f3994a0f295`, type narrowing `bab198734d547465868b87785230de7513328127`; migration tests `f7ed609c606efff07b6d95b57c9c723381da69b8`, lifecycle tests `908655e6b377b749ce51beccbe00850b2a549b02`.
- Verification boundary: implementation and test sources are committed, but TypeScript, unit tests, full migration script, Worker local integration and Chromium E2E have **not** been executed in this checkpoint. The known GitHub Actions runner-provisioning failure remains unresolved; no Preview migration or deployment was triggered. Migration `0019` must be applied only through the dedicated isolated Preview D1 migration workflow after runner recovery. No `main`, production Worker/D1, secrets, DNS, paid resources, PR merge or APK was changed. Stage remains **8/23 — full group chats**.

## Temporary public-repository preparation — 2026-12-09

- The owner requested a temporary public visibility window to use free standard GitHub-hosted Actions runners. GitHub's current billing policy states that standard runners such as ubuntu-latest are free for public repositories; this does not cover larger paid runners or unrelated metered services.
- Prepared the Preview provisioning workflow for public visibility: the isolated Preview owner bootstrap token is still rotated on deploy, but public-repository Actions output now suppresses the token from job summaries, runner files and upload artifacts. If the Preview Worker has never been provisioned and its required secrets are absent, the public workflow fails closed and requires private first-time provisioning.
- Commits: workflow safeguard c60f078db30adeb35394080445ca025f11187712; provisioning-script safeguard and current branch head before this log update a5a9ed3149727ba801675508052272e39b103e3f.
- Existing Preview owner registration was completed previously by the owner; old bootstrap artifacts therefore refer to a one-time first-owner gate that is already claimed in the existing database. Existing historical artifacts/runs have not been deleted.
- Verification boundary: the repository remains PRIVATE at this checkpoint. The connected GitHub integration can inspect and commit repository files but does not expose a repository-visibility mutation. The owner must use repository Settings → General → Danger Zone → Change repository visibility. No visibility change has been claimed. No main merge, production change, Preview D1 migration or APK build was performed. The new safeguards are committed but have not yet been executed by Actions.

### 2026-12-09 — публичный режим GitHub Actions и очистка старых артефактов

- Владелец переключил репозиторий в Public. Проверка GitHub API подтвердила `visibility: public`; default branch по-прежнему `main`.
- PR #1 остаётся открытым Draft, base `main`, head `feature/account-registration`; слияния в `main` нет.
- На момент начала этой проверки HEAD рабочей ветки: `a8d86d15593d900bbf6a4da564b4d164ddb0b01c`.
- CI #1081 / run `48306791590` создан `2026-12-09T12:55:59Z`, завершился failure через три секунды. Оба job вернули пустые списки steps, журналы вернули `BlobNotFound`, Preview D1 migration job был skipped. Это не результат тестирования кода. Запуск мог начаться до смены видимости; по нему нельзя заключить, что бесплатный public runner уже проверен.
- Через публичный Actions artifacts API обнаружено 89 неистёкших артефактов: 63 `preview-owner-bootstrap-code` и 26 `sky-android-keystore-poc-debug-apk`. Содержимое артефактов не скачивалось и не копировалось. Артефакты с кодами первоначальной настройки больше не должны быть доступны публично.
- В `scripts/provision-preview-auth.mjs` подтверждено: при уже созданных Preview secrets и `SUPPRESS_OWNER_BOOTSTRAP_OUTPUT=true` скрипт может ротировать bootstrap secret, не печатая код и не создавая файл артефакта. В текущем CI этот флаг уже установлен, но шаг загрузки старого артефакта всё ещё присутствовал.
- Следующее изменение workflow удаляет все артефакты только с точным именем `preview-owner-bootstrap-code`, удаляет шаг загрузки таких кодов из будущих запусков и требует успешной очистки до Preview deploy. Отдельные артефакты Android Keystore POC не являются релизным APK и этим изменением не затрагиваются.
- Никакие значения секретов не читались/не выводились. Preview D1 migrations, production Worker/D1, `main`, DNS и платные ресурсы не менялись.

### 2026-12-09 — первый CI на публичном runner и MLS syntax fix

- После подтверждённого Public новый GitHub Actions run #1082 (`48307944667`, HEAD `8923752ae3b8d7d5f0065001221f8289c02e3963`) действительно получил стандартный `ubuntu-latest` runner: setup, checkout, Node 22, `npm install`, Chromium install и локальная проверка Worker/D1 прошли.
- Шаг `npm run check` достиг TypeScript и обнаружил реальные синтаксические ошибки в `src/mls/transport.ts`: TS1472 line 1302, TS1005 line 1533, TS1128 line 1573. Это была ошибка исходного кода, не billing/quota и не runner provisioning.
- Причина: закрывающая скобка после coordinator UPDATE преждевременно закрывала условие `groupMemberRemovalTargetPublicId !== null`; следующий cleanup DELETE оказывался вне guard, а структура try/catch нарушалась.
- Исправление сохранено commit `d3728fd24bc33c7c206c3e4c9794ee0a213b5395`: UPDATE и cleanup DELETE теперь находятся в одном условном блоке; обычные сообщения больше не попадают в ветку очистки group-member-removal пакетов.
- Preview deploy на старом HEAD `8923752...` успел выполнить setup, dependency install, OPAQUE provisioning и browser-asset build, но Wrangler Worker deploy завершился ошибкой на старом синтаксисе. Smoke test был skipped. Это изолированный Preview Worker, не production.
- В этом запуске migration job оставался skipped; Preview D1 migration 0019 не применялась.
- Cleanup job завершился SUCCESS: список Actions artifacts повторно проверен, `preview-owner-bootstrap-code` = 0. Оставлены 26 `sky-android-keystore-poc-debug-apk` POC artifacts.
- CI #1083 (`48308267693`) создан для исправленного HEAD `d3728fd...`; на момент записи ожидает выполнения. Исправление пока нельзя считать прошедшим typecheck до результата этого/следующего run.
- Следующее изменение workflow сделает Preview deploy зависимым и от `verify`, и от очистки artifacts; это предотвращает деплой кода с красным typecheck.
- `main`, production Worker/D1, DNS и пользовательские данные не менялись.

### 2026-12-09 — исправление первых реальных ошибок публичного CI

- CI #1084 (`48308372585`) запустил standard `ubuntu-latest` runner после включения Public. Установка Node/npm/Chromium и `npm run local:check` завершились SUCCESS.
- `npm run check` на HEAD `ea6719ef939c26c4cd506182d8447014dce530fd` прошёл typecheck, но выявил два несоответствия в тестовых сценариях:
  1. `test/mls-group-manager.test.mjs`: ACK mock помечал доставку подтверждённой до имитации потерянного ответа, из-за чего серверный mock закономерно не возвращал её повторно, хотя тест ожидал redelivery. Сценарий изменён на failed ACK request до server commit; повторная доставка проверяет локальную дедупликацию и успешный ACK.
  2. `test/mls-transport-client.test.mjs`: подпись для device revocation проверялась по шестипольному request binding; актуальный клиент формирует seven-slot binding с отдельным пустым полем `groupMemberRemovalTargetPublicId`. Ожидание теста приведено к полному подписываемому payload; проверка подписи не отключалась и не ослаблялась.
- До этого закрыты и сохранены две статические ошибки TypeScript:
  - `src/client/main.ts`: browser `window.setInterval` handle задан как `number`, не как Node `Timeout` (`2d7bdb0b84ab7f760fc18612481186b9436b32a1`).
  - `src/mls/transport.ts`: `existing.delivery_uuid` нормализуется через `String(...)` до D1 bind (`ea6719ef939c26c4cd506182d8447014dce530fd`).
- Первый syntax fix в `src/mls/transport.ts` сохранён commit `d3728fd24bc33c7c206c3e4c9794ee0a213b5395`; misplaced closing brace удалена, cleanup DELETE снова находится внутри guard group-member-removal.
- Обновлены тесты отдельными коммитами: `1d0e4c19c19460545717987bfd7dbc061c63c55b` (ACK retry mock) и `aaa25e30eed515f5f2e1625dfeffcb33f54448d2` (seven-slot revocation proof binding).
- CI #1085 (`48308828065`) на SHA `ea6719e...` прошёл setup, `npm install`, Chromium install и local Worker/D1 check, но упал только на указанных двух test assertions. TypeScript ошибок в нём больше не было.
- Текущий CI #1087 (`48309271827`) создан для HEAD `aaa25e30eed515f5f2e1625dfeffcb33f54448d2`; на момент записи run `in_progress`, verify job устанавливает dependencies. Его итог ещё не известен.
- Artifact cleanup job повторно завершился SUCCESS; публичный Actions artifact list подтверждает `preview-owner-bootstrap-code` = 0. Остаются 26 `sky-android-keystore-poc-debug-apk` POC artifacts.
- Preview deployment ожидает успешного `verify` и artifact cleanup; в #1087 он ещё не запускался. Preview D1 migration job skipped.
- PR #1 остаётся open Draft против `main`, не merged. Production Worker/D1, `main`, DNS и финальный APK не менялись.



### 2026-12-09 — отдельные desktop/mobile интерфейсы мессенджера

- В рабочей ветке оформлены два разных режима, а не одна сжатая страница: desktop сохраняет Telegram-Web-подобную раскладку со списком слева и активной перепиской справа; навигация разделов вынесена в компактную фиксированную боковую рейку слева.
- На ширине телефона приложение занимает весь экран (100dvh), верхняя панель, поиск, истории и категории находятся над списком, основная навигация закреплена снизу с учётом safe-area. При открытии чата список, истории, категории и нижняя панель убираются, а переписка открывается отдельным полноэкранным слоем с кнопкой «Назад» и полем ввода у нижнего края.
- Авторизованная оболочка больше не наследует карточку регистрации: скрываются шапка авторизации, служебный статус и нижний security footer. Разделы «Контакты» и «Профиль» получают внутреннюю прокрутку на узком экране; поле поиска использует 16px, чтобы Safari на iPhone не увеличивал страницу при фокусе.
- PWA manifest уже задаёт display: standalone, portrait orientation, theme/background и иконки; HTML имеет Apple PWA meta tags, service worker зарегистрирован. На iPhone уже показывается отдельная инструкция: Safari → «Поделиться» → «На экран Домой»; оптимизированный PNG apple-touch-icon и ссылка на него в HTML остаются последующей доработкой.
- Безопасность composer: обычные новые direct-чаты и группы могут показывать поле для черновика, но отправка до принятия адресного MLS Welcome остаётся заблокированной. Предварительно поставить Send в очередь разрешено только для direct-переписки с восстановленным архивом после локально подтверждённой 12-словной recovery phrase; очередь отправляется после подтверждённого MLS join. Восстановленная история с обычным входом по паролю остаётся read-only.
- Изменения в этой серии: мобильная оболочка da9680cd8ab23b86d6bff1f7b8e4d2c6cb6b560c; desktop rail 51627d47f20c070f7511241180ca2c248b6e2105; границы отправки до Welcome 318124c69ff43c2bc5744efc86400ca423e82fa5, восстановление direct queue 49fb51ac8955267b123b1a74ba453285f50c2d2c, её ограничение на проверенное восстановление a4bb9f73d17ec54e6d6c73e1fdff0af5cfc84dfb; исправление служебных элементов/прокрутки 1d001afe5b418a4c4ee174b25d36de99d859b927; тесты мобильной навигации и чата 66551a9830310d63b0126b2f2055042134bcdab9, 1d66a154b36d03056c09a9e2b9017ba6e20f153a, коррекция regex 43b53c89317f4607e0031baa616703772d588611. Предшествующие базовые компоненты workspace сохранены коммитами 6354b5b26d3c2b66c8a69cd6141659cbfebee356, 6ca3e533e134ebab45eac27cdaa533e61b3d65e9, 0b322e3036106c1bd9e3f22a23200f502d330ed3.
- Браузерный E2E теперь проверяет мобильную оболочку на 390×844, desktop-рейку и две колонки, полноэкранный чат на телефоне и side-by-side чат на desktop. Ветка уже проходит Cloudflare Workers Builds check для preview build c11e2b3e-c0b5-4718-956a-7da1aaae8681; это подтверждение сборки ветки, не замена GitHub Preview deploy и smoke test.
- Текущая проверка на момент записи: GitHub Actions #1112, run 48323929319, HEAD 43b53c89317f4607e0031baa616703772d588611; установка Node/Chromium и локальная Worker/D1 setup завершились SUCCESS, полный npm run check (включая Chromium E2E) выполняется. Предыдущий run #1111 показал 241/241 unit tests и прошедшие migration/schema assertions, но остановился на проверке ранней Send-кнопки; guard был сужен последним кодовым исправлением и ждёт повторной проверки в #1112. Не считать текущий HEAD полностью прошедшим до финального заключения #1112.
- Известные ограничения интерфейса/функций: в аватарах пока используются инициалы — загрузка пользовательской фотографии не реализована; voice/video/group calls пока disabled placeholders без медиасигнализации; создание/просмотр историй пока disabled placeholders. Эти функции не объявляются реализованными.
- PR #1 остаётся open/Draft против main; последний source HEAD при записи 43b53c89317f4607e0031baa616703772d588611. main, production Worker/D1, пользовательская production-база и DNS не менялись. Preview D1 migrations не запускались вручную; миграция 0019 остаётся за отдельным ручным workflow gate. APK/Android packaging остаётся последним этапом 23/23.


### 2026-12-09 — сокращение расхода GitHub Actions

- Пользователь справедливо указал, что серия мелких commits запускала дорогой полный Chromium + Worker CI слишком часто, отменяла предыдущие прогоны и тратила Actions quota.
- Изменён файл .github/workflows/ci.yml (commit b7467892071a66fbd8dc9f026d4c473d97387503): pull_request CI теперь срабатывает на opened/reopened/ready_for_review, а не на каждый synchronize/push. Сохранён workflow_dispatch для одного осознанного полного прогона после завершения связанного пакета изменений.
- Проверка конфигурации подтвердила types: [opened, reopened, ready_for_review] и наличие workflow_dispatch. После commit b746789 новая GitHub Actions run не возникла — последние записи остались завершёнными #1114 и ранее.
- Последний фактический полный run #1114 (48324764205, HEAD ea751a8c0e0a258a8d1936e03ce4ebdcadb99ca0) завершился FAILURE: 241/241 unit tests прошли, MLS schema/protocol checks, Local Worker + persistent D1 E2E, fresh-device history restore/rejoin, history-backup E2E и Local Chromium auth/recovery E2E прошли. Трёхпользовательский Chromium messaging E2E завершился тайм-аутом 20 секунд до подтверждённого создания группы (firstGroupConversationId оставался null); API failures и browser page errors отсутствовали. Причина timeout ещё не установлена, не маскировать его и не объявлять сценарий исправленным.
- Следующий этап: разбирать трёхпользовательский E2E статически и вне полного CI, накопить связанные правки и сохранить единым пакетом. Не запускать повторный полный CI до готовности этапа; затем один ручной workflow_dispatch и читать конкретный результат.
- PR #1 остаётся open/Draft, main, production Worker/D1 и production data не менялись. APK остаётся этапом 23/23.


### Интерфейс мессенджера — перестроена компоновка — 2026-12-09

- Перемещены лента историй и вкладки «Общие / Группы / Боты» внутрь левой колонки чатов. Они больше не занимают отдельные полосы над всей рабочей областью и не остаются видимыми при переключении в Контакты/Звонки/Профиль.
- На широком экране авторизованная часть переведена на полноэкранную компоновку: фиксированная левая панель разделов, колонка чатов и правая область открытой переписки; убраны ограничения ширины карточного макета.
- На телефоне сохранена компоновка установленного приложения: список занимает доступную высоту, нижняя навигация остаётся на месте, открытая переписка по-прежнему занимает весь экран с кнопкой возврата.
- Сохранены существующие ID и обработчики историй, категорий, списка переписок и навигации. Действия раздела «Группы» по-прежнему включаются только если сервер сообщает, что group-функции доступны; «Боты» не активируются до реализации самого раздела.
- Полный GitHub Actions не запускался, чтобы не расходовать лимит на промежуточный CSS/HTML-коммит. Нужна одна целевая проверка браузерной геометрии и один полный CI после исправления прежнего timeout; Preview deploy пока не обновлён.
- main, production Worker и production D1 не изменялись.


### Точечное исправление трёхпользовательского PWA E2E — 2026-12-09

- По job log run 48324764205 установлено, что timeout произошёл до POST создания группы: `firstGroupConversationId` остался `null`.
- Найдено неверное ожидание на повторной доставке личного сообщения. UI корректно выбирает `Сообщение отправлено.` для `kind === direct`; тест ошибочно ждал только group-статус `Сервер принял сохранённые зашифрованные пакеты.`.
- Исправлен только этот assertion: теперь проверяется точный финальный direct-статус и скрытая кнопка повтора. Следующая проверка в сценарии по-прежнему ждёт отображение сообщения у получателя.
- Возвращён PR trigger `synchronize`, чтобы текущий собранный пакет прошёл один автоматический CI и, при успехе, изолированное Preview deployment. Отдельный push trigger не добавлен.
- Preview D1 migrations остаются ручными; `main`, production Worker и production D1 не изменялись.


### Точечная проверка PWA после исправления direct outbox — 2026-12-09

- Run `48333625678` на commit `9385b88` подтвердил: typecheck, 241/241 unit tests, migration checks, Worker dry-run и полный локальный MLS E2E прошли; recovery/browser PWA сценарий также прошёл.
- Исправленный direct-chat outbox retry больше не падает; тест дошёл до реального создания группы и получил ID/снимок сервера.
- Следующий timeout был в тесте UI группы: после открытия группы форма rename корректно оставалась скрытой вместе с закрытой панелью деталей. В тест добавлено явное нажатие `#group-info-toggle` и ожидание видимой панели перед проверкой формы.
- Для коммита с маркером `[pwa-messaging-e2e]` CI выполняет только typecheck и `check:local-auth-e2e`; повторный запуск unit suite и независимого MLS E2E не требуется, так как они уже прошли на этом кодовом checkpoint.
- Preview deployment по-прежнему зависит от успешного verify job; Preview D1 migrations остаются пропущенными. Production и `main` не изменялись.


### 2026-12-09 — composer stability with sibling-device Welcome and fail-closed group roster

- The active-chat fallback syncs the MLS inbox every five seconds when Live is unavailable. A pending Welcome for a sibling device must not disable an already-joined device's composer when the current account is not the pending rejoin target.
- The PWA now distinguishes the server-confirmed group roster from an unverified/failed roster fetch. A group composer remains locked until the roster is confirmed or this exact device accepts a fresh targeted Welcome; same-device rejoin protection remains fail-closed.
- The MLS sync service now has an explicit `requireFreshWelcome` mode: normal joined members may continue while a sibling-device Welcome remains pending; rejoin mode requires an accepted Welcome from this device.
- Added service regression coverage for both sides: sibling Welcome does not block a verified existing member, and a confirmed rejoin stays locked even when no Welcome is currently queued.
- First implementation commit: `1b4fa0326d9c8cc65814f4c4c6a28f8a417a857e`; this follow-up tightens roster verification. GitHub Actions run `48337378825` for the first commit was in progress when this note was prepared. Do not mark the behavior verified until the current follow-up CI completes.
- PR #1 remains Draft/open/unmerged. `main`, production Worker/D1, Preview D1 migrations, DNS, production data and APK are unchanged.


### 2026-12-09 — correct third-invitee Chromium E2E interaction

- CI run `48337378825` on commit `1b4fa0326d9c8cc65814f4c4c6a28f8a417a857e` completed TypeScript, unit tests (241/241), migration checks, Wrangler Worker dry-run and local MLS Worker/D1 E2E successfully. The recovery/browser PWA E2E also passed.
- The three-account PWA E2E reached group creation and returned the expected server roster/pending invite (HTTP 200); there were zero API failures and zero browser errors. It failed because the test waited for the third invitee's group-details panel to be visible without clicking `#group-info-toggle`. The panel is intentionally collapsed by default.
- Added the same explicit user interaction already used elsewhere in the test: open the group details control, then wait for the roster panel. This corrects the test expectation; no product access control was relaxed by this test-only change.
- Latest implementation head before this test correction: `44a9938e3150b2f263630d75ac3354eeb2e028b1`. The next CI run must verify the combined composer fix and this corrected three-user flow before Preview can be considered current.
- PR #1 remains Draft/open/unmerged. `main`, production Worker/D1, Preview D1 migrations, DNS, production data and APK are unchanged.


### 2026-12-09 — keep direct-chat MLS Welcome checks strict

- Narrowed the sibling-device Welcome exception to group conversations only. Group sync can skip a sibling Welcome only after the group roster has been fetched successfully; a confirmed same-account rejoin requires this exact device's fresh Welcome.
- Direct conversations now leave `requireFreshWelcome` undefined and retain the original strict behavior. This prevents a stale local direct-chat MLS state from becoming send-enabled merely because a Welcome is pending for a different device.
- Existing service regression coverage keeps both paths explicit: default strict mode denies skipped Welcome membership, `requireFreshWelcome:true` requires a fresh targeted Welcome, and verified-group mode may skip a sibling Welcome.
- `44eb608eef700f3bbd5bcbd572de7f1a1f2b301d` was the branch head before this safety narrowing. A CI run for that HEAD was active; it will be superseded by this final source commit and its follow-up run.


### 2026-12-09 — TypeScript exact-optional property correction

- The final-scope CI run `48339116192` passed Chromium installation and local Worker/D1 setup, then caught TS2379 at the new direct/group sync option because `exactOptionalPropertyTypes` forbids an explicit `undefined` value on an optional boolean property.
- Changed the call to conditionally spread `requireFreshWelcome` only for group conversations. Direct chats now omit the option entirely and preserve strict default behavior; group roster/rejoin policy is unchanged.
- No other test or build failure was reported before typecheck stopped the job. A fresh CI run on the next HEAD is required.


### 2026-12-09 — bounded MLS invitation progress

- The three-user Chromium E2E reached same-device re-invite, but the creator remained at the generic “Подключаем…” state and the server pending slot stayed `waiting_for_key_package`; browser/API error collections were empty.
- The invitation UI now distinguishes waiting for background MLS sync, generating Commit/Welcome, sending the encrypted packets, and persisting the invitation ledger. This makes a stalled stage visible instead of showing one generic spinner.
- Waiting for an in-flight MLS sync/send is now bounded to 15 seconds with an actionable error containing the busy flags. The exclusive Web Lock and fail-closed MLS state access remain intact; no concurrent group-state mutation was enabled.
- This is a focused diagnostic/product UX correction. The next Chromium run must confirm that the invitation reaches `waiting_for_welcome_ack` and all three devices can send after Welcome.


### 2026-12-09 — pinpoint the stalled MLS invitation preparation stage

- CI #1122 on `0081ab2dc9173877bd521289657b841b2c0d5032` confirmed the creator passed the background-sync wait; the live UI status at the 20-second E2E failure was `Создаём защищённые Commit и Welcome…`. The server still reported `waiting_for_key_package`, with no browser JS errors and no recorded API failures.
- Added progress callbacks inside the invitation preparation service for ledger read/save, server KeyPackage claim, opening the group's encrypted MLS state, generating/persisting Commit+Welcome, and closing the group session. The creator UI now shows the exact substage instead of one generic creation label.
- The next focused Chromium E2E will expose which internal operation is stalled. No lock semantics or MLS membership checks were relaxed.


### 2026-12-09 — split the internal MLS member-add operation into diagnostic stages

- CI #1123 on `6c1b57eb3a3af1cf9ed912729f9bd976e5f56761` still failed in the same-device re-invite. The UI was specifically at `Формируем MLS Commit и Welcome…`; server pending state remained `waiting_for_key_package`, with no browser JS errors and no recorded API failures.
- Added opt-in progress callbacks within `MlsGroupSession.addMember` to distinguish KeyPackage cryptographic validation, MLS Commit/Welcome creation, durable MLS epoch/outbox/ledger persistence and successful persistence.
- The invitation UI now exposes these internal sub-stages. This does not change cryptographic operations, packet contents, membership authorization, or lock behavior; it only reports progress while awaiting existing operations.
- The next focused Chromium E2E should identify whether the wait is in credential/KeyPackage validation, Commit construction or IndexedDB state persistence.

### 2026-12-09 — stage 8 group-chat interface refinement

- Replaced the outdated creation-form note that claimed additional members would only be supported in a later stage. The interface now explains that the creator chooses the first participant and can invite other accepted contacts from the group’s Participants section after creation.
- Refined the group workspace presentation: active/disabled category states, clearer group-creation card and fields, consistent action buttons, focused keyboard outlines, member/request cards, and touch-friendly mobile layout.
- Changes are limited to user-facing copy and CSS; MLS membership authorization, cryptographic operations, invite delivery and server behavior were not changed.
- Commits: `f39d12d4e1565fb5cfa760058290091be3dc03dc` (copy) and `ac514c1fab3e60aaa819e4b484754a6c9a07c552` (group UI styles).
- Validation: files were committed to `feature/account-registration`; no CI or browser E2E result is claimed for these UI-only changes. Stage 8 remains in progress pending the full three-account MLS group E2E.

### 2026-12-09 — rebuild the messenger interface as a Telegram-Web-style workspace

- Reworked the authenticated application shell from a wide top-header layout into a full-viewport messenger workspace.
- Moved the existing brand/search/account header into the chat-list sidebar. Desktop now uses a compact left navigation rail, searchable chat list with the existing Общие / Группы / Боты categories, and a full-height conversation pane with its own header, message history and composer.
- Removed the empty, disabled Stories strip from the active workspace until story publishing/viewing is implemented; no fake story controls are presented in the primary chat layout.
- Reworked the responsive layout so mobile keeps the search and chat list at the top, navigation at the bottom, and opens a conversation as a full-screen view.
- Kept the existing data flow, chat selection, unread indicators, MLS composer, group controls and navigation handlers; this change is layout/presentation only and does not change security or message protocol behavior.
- Commits: `0d8468d620123f6d195212a39931e003668546e5` (move search/header into chat sidebar) and `aee428ea87cebf5c1dee14324563401321101d76` (full desktop/mobile workspace styles).
- Validation: source changes are saved on `feature/account-registration`. Build/CI for the new layout must pass before it is called verified; no Preview deployment is claimed here.


### 2026-12-09 — wait for asynchronous KeyPackage list refresh in Chromium E2E

- CI #1127 (`48344144630`) passed setup, TypeScript and local Worker/D1 preparation, then failed at the third invitee's KeyPackage assertion immediately after clicking the creator's Refresh button.
- The failure snapshot showed the refresh had completed by diagnostic capture: creator UI reported one available device and rendered its Invite button; invitee UI reported its device prepared; the server had no API failures and Chromium recorded no browser errors. The test read the DOM before the fire-and-forget refresh promise had populated it.
- The Chromium test now explicitly waits for a KeyPackage owned by the third account before reading the initial list, and for exactly one fresh package matching the current device ID before the same-device rejoin assertion. It still verifies ownership and device identity; no product behavior or authorization was relaxed.
- The retry commit uses `[pwa-messaging-e2e]` so CI runs typecheck plus the focused local auth/three-user Chromium E2E instead of repeating already-passed unrelated suites.


### 2026-12-09 — align PWA navigation E2E with deliberately hidden Stories

- CI #1131 passed typecheck, unit/protocol and migration checks, Wrangler Worker dry-run, local MLS E2E including rejoin/recovery, and PWA production build. It stopped in the earlier basic PWA navigation browser test before the three-user group scenario.
- The failing assertion expected the Stories strip to be visible on the Chats home screen and during Chats navigation. The Telegram-Web workspace deliberately hides the non-functional Stories strip until publishing/viewing exists; category tabs remain visible only in the Chats view.
- Updated both stale assertions to verify Stories is hidden in all views and category tabs are visible only for Chats. No Stories functionality has been fabricated or enabled; implementation remains a later feature.
- This remains a focused `[pwa-messaging-e2e]` CI retry. The asynchronous KeyPackage DOM waits from commit `743b96b2b16e734785024f70679622680377add5` are preserved.


### 2026-12-09 — align desktop navigation E2E with the new workspace rail

- CI #1132 passed the earlier auth/PWA home-navigation checks after the Stories assertions were updated. The three-user Chromium run then stopped at its desktop-shell assertion: it expected the previous fixed 66px grid navigation, while the new workspace CSS deliberately places a 72px vertical `flex` rail inside the application grid (`position: relative`).
- Updated the browser assertion to verify the current contract: a visible 72px flex rail, relative to the app grid, with two side-by-side chat workspace columns. Mobile still uses its four-column bottom grid and remains separately asserted.
- This is a test expectation update for the new desktop/mobile workspace; no layout behavior was removed or weakened.
- CI #1132 run `48346278493` passed TypeScript, unit/protocol, Worker dry-run and local MLS E2E; it reached the three-user PWA scenario after Stories checks and failed only at this stale desktop navigation expectation.

### 2026-12-09 — implement the approved Telegram-Web-style SKY visual design

- Implemented the approved three-column design in the authenticated app: a branded blue navigation rail, wide chat-list column with search and category tabs, and a full-height conversation area.
- Added real navigation controls for Chats, Groups, Calls, Contacts and Settings. The Groups rail item uses the existing Groups category action and remains disabled whenever the server reports group features unavailable. Stories and Bots are shown as disabled future sections rather than fake working destinations.
- Restyled the selected conversation header, avatar, controls, pale chat background, responsive message bubbles, composer and circular paper-plane send button. The send button still submits the existing MLS message form.
- Updated the MLS message renderer to group messages by local calendar day, format time in Russian locale, and show compact delivery/read ticks while preserving archived read-only labels and secure message payload handling. Invalid timestamps are ignored safely; yesterday is calculated by local calendar date to remain correct across daylight-saving transitions.
- Changes were saved to `feature/account-registration` in commits: `0453bf5648369195f048c658ee3b411f2555cd47` (navigation rail and send icon), `dd36a8f5cec7691af26b59afbace2501ea1b8a49` (message timeline), `52d9a093237c45276f79063b46064292b0f732c8` (approved visual styling), and `e0cd197d4654c33cd09e2a0cc6caeaa324f12870` (calendar-safe date grouping).
- Earlier layout foundation commits: `0d8468d620123f6d195212a39931e003668546e5` and `aee428ea87cebf5c1dee14324563401321101d76`.
- Validation: source files were re-fetched from GitHub after writes and checked for expected markup, renderer classes and desktop layout rules. A new complete CI/E2E result for this UI batch is not yet available; do not describe the redesign as browser-verified or deployed until that run and Preview smoke test succeed.


### 2026-12-09 — align desktop rail-width E2E with the approved visual mockup

- The approved Telegram-Web-style design superseded the earlier compact 72px rail: the final desktop CSS uses a 154px branded vertical rail beside the wide chat-list column and conversation workspace.
- Updated the E2E width assertion from 72px to 154px while keeping the verified `flex` / `relative` rail and two-column chat workspace assertions. The mobile four-item bottom bar remains unchanged and is tested separately.
- CI #1135 was cancelled before the main validation step when the approved styling commits arrived. CI #1136/#1137 are being superseded by the newest branch HEAD; run a focused validation on the next coherent UI/test batch.


### 2026-12-09 — preserve the explicit read-only archive label after chat visual refresh

- Full CI #1139 (`48348592543`) on HEAD `487c8f2f5938e27b448c5d771cbf3940211f658b` passed TypeScript, all 243/243 Node tests, migration/schema checks and Wrangler Worker dry-run. Cross-device MLS revocation also passed before the local clean-second-browser history restore assertion failed.
- The history restore had the correct remote snapshot ID and revision, cached all 3 records locally, rendered all 3 application messages in the correct conversation, and returned exactly the expected message texts. The only mismatch was `renderedReadOnlyCount: -3`: the updated bubble renderer had shortened the visible archive label from `Архив · только чтение` to `Архив`, while the clean-browser restore check counts the explicit read-only wording.
- Restored the clear `Архив · только чтение` label without changing the new message bubble styling or archive data. Archived history remains visibly and accessibly read-only; it is not represented as a live/editable message.
- Added a focused `[mls-history-e2e]` CI mode that runs TypeScript plus `check:local-e2e`, so the next run directly rechecks clean second-browser encrypted history restore, fresh-device rejoin and MLS D1 behavior without repeating all unrelated test suites. Existing full CI behavior and `[pwa-messaging-e2e]` scope are unchanged.

### 2026-12-09 — decouple isolated visual Preview from the full E2E gate

- The isolated `sky-messenger-pr-1` browser Worker already has its own provisioning, production build, deployment and HTTP/authentication smoke test. Its previous `needs: [verify, purge_public_bootstrap_artifacts]` dependency unnecessarily blocked visual review on unrelated full MLS/auth E2E scenarios.
- Changed only the Preview job dependency to `needs: [purge_public_bootstrap_artifacts]`. Preview still must build and pass its Worker URL, `/health`, and configured registration/login smoke checks before the job succeeds. The full verify job remains mandatory CI validation and continues independently; this change does not merge the PR, touch `main`, change production, or weaken production gates.
- Commit: `9229ca00ac1c907341d3d53076b529034225f8d4`.

## 2026-12-09 — Settings scroll and compact conversation list
- Fixed the authenticated settings view so its long content scrolls independently while desktop/mobile navigation stays in place.
- Reduced conversation list rows from the enlarged 88px desktop / 72px mobile styling to a compact 44px row, with proportionally smaller avatars, metadata and unread badges.
- Kept the row title, preview text and unread count visible; no authentication, messaging, MLS or production logic changed.

## 2026-12-09 — Remove technical invitation-recovery controls from Settings
- Removed the invitation journal, operation IDs, and manual "Повторить доставку" / "Восстановить приглашение" controls from the ordinary account settings screen.
- Removed the settings-only renderer and its refresh hooks; the normal in-chat delivery retry remains available for an actual message-send failure.
- Kept the durable MLS invitation ledger and recovery service implementation intact; this UI cleanup does not change MLS invitation records, message delivery, or group membership flows.

## 2026-12-09 — Message footer layout
- Changed message bubbles to show message text first and the compact timestamp/read-receipt row beneath it, aligned to the bottom-right.
- In group chats, the optional sender label remains above the message text; personal chats remain label-free.
- Removed the last stale Settings cleanup reference left after hiding the technical invitation-recovery panel.

## 2026-12-09 — Stop chat-list and timeline flicker; stabilize receipts
- The conversation sidebar no longer clears and rebuilds all rows on every refresh. Rows are reconciled by conversation ID, preserving existing DOM nodes, scroll position, and unread badges.
- Contacts are not re-rendered when their visible data has not changed; overlapping messenger refreshes ignore stale responses.
- Active message history is only repainted when a message or receipt status changes. Receipt summaries are retained in memory across transient status-fetch gaps so a successful delivery/read state does not fall back to one tick.
- Reduced active-conversation fallback sync cadence from 5 seconds to 15 seconds; live WebSocket events remain the fast path.
- Forced message bubble layout to place text first and the time/receipt footer directly below it.
- Bumped the service-worker static cache to v2 so installed PWA/browser sessions replace older cached app assets after the next update check.

## 2026-12-09 — Reliable active-chat receipt refresh
- Added a lightweight 15-second receipt-only refresh for the active conversation, including when the WebSocket is open but a live invalidation event is missed.
- It updates the existing tick element in place and never rebuilds or flashes the message timeline.
- Message bubbles expose their opaque delivery ID only as a DOM data attribute so the matching receipt can be updated precisely; no plaintext or key material is added to the attribute.
- The fallback account poll now also reconciles the active MLS inbox when the live socket is unavailable.

## 2026-12-09 — Keep inbox delivery polling active alongside WebSocket
- Fixed a delivery gap: a healthy-looking WebSocket could miss a live invalidation while the fallback inbox poll was disabled.
- The active conversation now reconciles its MLS inbox every 15 seconds even while WebSocket is connected; WebSocket events still trigger immediate sync.
- The poll updates only changed message/receipt state and does not clear or repaint the conversation list or unchanged history.

## 2026-12-09 — Faster invisible inbox fallback
- Tightened the active conversation reconciliation interval to 5 seconds while keeping the WebSocket fast path.
- The keyed sidebar renderer and message fingerprint ensure this fallback does not flash the chat list or repaint unchanged message bubbles.

## 2026-12-09 — Receive and acknowledge messages in every chat
- Added a background MLS inbox-only synchronization path for non-active conversations. It accepts targeted Welcomes and persists/ACKs incoming encrypted deliveries without returning plaintext history or marking the conversation as read.
- New live events now trigger inbox sync for their conversation even when the recipient is viewing another chat, Contacts, or Settings.
- On reconnect and every 15 seconds, the app reconciles all conversations in the loaded list so a missed WebSocket event cannot strand a message.
- The currently open conversation continues to use its full history renderer and read-receipt path. Background sync does not touch the visible message timeline.
- Per-conversation cursors are retained for the session and shared with the active conversation when it is opened.

## 2026-12-09 — Refresh unread badges after background delivery
- After a background inbox receives and acknowledges packets, unread conversation badges are refreshed in place so the recipient sees the new count without opening the thread.

## 2026-12-09 — Keep read receipts tied to the visible conversation
- Background sync now handles a previously selected conversation after navigating to Contacts or Settings instead of invoking the active-chat sync path.
- The active-chat read-receipt path runs only while the Chats panel and conversation preview are actually visible; background delivery updates unread badges but does not mark messages read.



### 2026-12-10 — расследование остановки доставки сообщений после обновления интерфейса

- Получен пользовательский симптом: сообщения остаются в локальной зашифрованной очереди; пользователь сообщил, что регрессия проявилась после обновления дизайна. Production и `main` не трогать.
- Сверены журнал и source: визуальная перестройка workspace и рендерера сохранена отдельными коммитами `0453bf5648369195f048c658ee3b411f2555cd47`, `dd36a8f5cec7691af26b59afbace2501ea1b8a49`, `52d9a093237c45276f79063b46064292b0f732c8`, `e0cd197d4654c33cd09e2a0cc6caeaa324f12870`. Позже независимо менялась логика автоматического retry и фоновой синхронизации входящих inbox-пакетов; её нельзя путать с CSS/layout.
- Подтверждена существенная ошибка публикации: Worker delivery path использует `mls_device_delivery_receipts`, создаваемую migration `0011_mls_device_delivery_receipts.sql`, и более поздние per-device/group coordination tables. В более ранних записях CI отдельно зафиксировано, что Preview D1 migrations пропускались, тогда как Preview Worker обновлялся; такая рассинхронизация объясняет отказ записи/опроса пакетов при схеме БД старше кода.
- Подтверждение текущего блокера: CI run `48371502796` / job `148592538862` дошёл до удалённого D1 target, но Wrangler получил Cloudflare code `7403` для account `34840354b98b0f4caf4017be274a15f2` / database `d751f63c-7e41-44ea-984e-986937988773`. Миграция не была применена; Preview deploy был skipped из-за зависимости от миграции.
- Тот же run: все Node/unit assertions завершились с `# fail 0`; Local Worker + persistent D1 MLS E2E и Local Chromium auth/recovery PWA E2E прошли. Трёхпользовательский Chromium group-invitation сценарий остаётся отдельным открытым отказом: ожидался `waiting_for_welcome_ack`, фактическое состояние — `waiting_for_key_package`; не объявлять его исправленным.
- Кодовый safeguard сохранён commit `02dd2629fe4bdda01a42f90d52b72a08cf95bf9a`: Preview Worker deployment требует успешного Preview D1 migration job.
- Дополнительно изменён только `.github/workflows/ci.yml`: job миграций теперь предпочитает отдельный least-privilege GitHub Actions secret `CLOUDFLARE_D1_MIGRATIONS_API_TOKEN`, оставляя `CLOUDFLARE_API_TOKEN` как fallback. Это позволяет использовать выделенный Cloudflare токен D1, не меняя токен deploy/provisioning. Commit: `a6bdb48e98658242ca043f55c91073b16fb94817`.
- Ограничение доступа: GitHub connector не предоставляет чтение/изменение секретов Actions; значения секретов не запрашивались и не выводились. Для применения выделенного токена его значение должно быть задано владельцем в Settings → Secrets and variables → Actions под именем `CLOUDFLARE_D1_MIGRATIONS_API_TOKEN`. До этого старый fallback может продолжить давать 7403.
- На этом checkpoint `feature/account-registration` продвинута до `a6bdb48e98658242ca043f55c91073b16fb94817`; PR #1 остаётся open/Draft/unmerged. `main`, production Worker/D1 и APK не менялись.
- Следующий шаг: получить подтверждение удалённой схемы через успешный D1 migrations job, проверить актуальный Preview URL, затем проверить доставку между двумя реальными Preview аккаунтами в обоих направлениях. Отдельно исправить и повторно пройти групповой Welcome E2E.



### 2026-12-10 — подтверждена причина direct-message delivery regression и добавлен legacy-schema guard

- Уточнение к предварительной гипотезе выше: миграции `0001–0013`, включая `0011_mls_device_delivery_receipts.sql`, действительно были применены к изолированной Preview D1 ранее — это подтверждено run `48067605913` / job `147483720362` и финальным Wrangler ответом `No migrations to apply!`. Поэтому отсутствие 0011 не является установленной причиной текущего direct-chat сбоя.
- Найдена более точная несовместимость: обычный `sendDelivery` до вставки любой Application/Commit записи выполнял idempotency lookup с безусловным `LEFT JOIN mls_group_member_removal_coordinators`. Таблица создана только миграцией `0016_group_member_removal_coordination.sql`; журнал до текущей сессии подтверждал, что новые group migrations 0014+ оставались не применёнными к Preview D1.
- Следствие: даже обычное личное сообщение выполняет SQL с отсутствующей group-only таблицей и падает ещё до `INSERT INTO mls_deliveries`. Это согласуется с симптомом клиента: ciphertext уже сохранён локально, но сервер не принимает delivery. Это конкретная кодовая регрессия в серверном пути, а не CSS/иконка кнопки.
- Проверены визуальные коммиты: `0453bf5648369195f048c658ee3b411f2555cd47` меняет send button markup, но оставляет `type="submit"`; `52d9a093237c45276f79063b46064292b0f732c8` меняет только CSS; `dd36a8f5cec7691af26b59afbace2501ea1b8a49` меняет renderer. Ни один из них сам по себе не удаляет обработчик отправки или не меняет транспорт.
- Мой ошибочный инфраструктурный шаг: commit `9229ca00ac1c907341d3d53076b529034225f8d4` убрал зависимость Preview Worker deploy от миграционного job (`needs: [purge_public_bootstrap_artifacts]`). Комментарий предполагал, что D1 уже актуальна, но к тому времени в коде существовали более новые group-only зависимости, чем подтверждённая схема 0001–0013. Такая политика позволяла Worker и D1 расходиться по версиям. Позже safeguard восстановлен commit `02dd2629fe4bdda01a42f90d52b72a08cf95bf9a`: Preview deploy ждёт успешную миграцию.
- Исправление совместимости: в `src/mls/transport.ts` idempotency lookup теперь разделён. Обычные Application/Commit/Welcome запросы выбирают `NULL` для group-removal полей и не обращаются к таблицам migration 0016; только запрос Remove Commit с явным target выполняет join group-removal coordinator. Это сохраняет прямую доставку на Preview со схемой 0001–0013 и не ослабляет group-removal authorization.
- Добавлен regression test в `test/mls-transport.test.mjs`: имитация отсутствующей таблицы `mls_group_member_removal_coordinators`, при этом обычная отправка остаётся идемпотентной, получает device receipt, polling возвращает исходные opaque bytes и ACK очищает pending delivery.
- Источники изменений: `src/mls/transport.ts` commit `79d43aed28a4d7b29712355fbd921b73ae3264ff`; regression test commit `ccb79ece5bad51ee219829c758629974426f419d`; focused CI scope commit `5d00f43a270ee0b143da88d07fee09cb97b38991`.
- Следующий code checkpoint должен запустить только typecheck + `test/mls-transport.test.mjs` через marker `[mls-transport-e2e]`; затем провести Local Worker/D1 and PWA checks. Успех локального теста ещё не равен реальной доставке между двумя пользовательскими Preview аккаунтами.
- Cloudflare remote migrations остаются заблокированы ошибкой 7403: job `148656532900` в run `48402672808` не может прочитать migration table. Ветка имеет выделенный secret fallback `CLOUDFLARE_D1_MIGRATIONS_API_TOKEN`, но GitHub Actions продолжает использовать fallback `CLOUDFLARE_API_TOKEN` и получает 7403. GitHub connector не поддерживает чтение/установку secret; значения токенов не раскрывались.
- PR #1 остаётся open/Draft/unmerged. `main`, production Worker/D1 и APK не изменялись.


## 2026-12-10 — Preview D1 migration and deploy follow-up

- Added the dedicated `CLOUDFLARE_D1_MIGRATIONS_API_TOKEN` path while preserving the original Worker deployment token.
- Confirmed the dedicated token can access the isolated Preview D1 database. Migrations `0014` through `0019` applied successfully; Wrangler confirmed `No migrations to apply!` on the final check.
- The first Preview deployment attempt reached OPAQUE identity provisioning but failed while rotating `OWNER_BOOTSTRAP_TOKEN` through the Cloudflare secrets-bulk endpoint (API code `10013`).
- Because the Preview identity already has all required secrets, the deploy workflow now reuses the existing one-time bootstrap secret instead of rotating it on each redeploy. This avoids unnecessary secret mutation and keeps the OPAQUE identity stable. The isolated Preview Worker deploy still needs a fresh workflow run and smoke test.
- No changes were made to `main`, the production Worker, or the production database. PR #1 remains Draft.
- The same workflow's browser E2E validation also failed in the three-user group-invitation scenario: after clicking the invite action, the invite remained at `waiting_for_key_package` instead of advancing to `waiting_for_welcome_ack`. API failures and browser console errors were empty; this is a separate remaining group-invitation test failure, not proof that ordinary direct-message delivery is failing.


## 2026-12-10 — Persistent sign-in until explicit logout

- Removed the optional “Запомнить это устройство” checkbox. Successful registration, password login, and recovery now always persist only the existing non-extractable HKDF account key plus its encrypted self-check in IndexedDB; passwords and recovery words are never stored.
- The HttpOnly session cookie and D1 session now use a 400-day lifetime instead of 14 days. When the application is reopened, `GET /api/v1/auth/me` extends the valid session and refreshes the cookie. Explicit logout still revokes the D1 session and deletes the locally remembered key.
- Updated the browser E2E to verify there is no opt-in checkbox, registration and password login automatically remember the device, reload restores the account, logout removes the key/cookie, and the session cookie lasts at least a year.
- Changes are confined to `feature/account-registration`; no main/production changes and no PR merge.

## 2026-12-10 — Group chat simplification and inline message metadata

- Group conversation headers no longer expose the group-management button or open the membership panel; the conversation remains a straightforward messaging view. MLS setup and key-package controls remain hidden and are handled automatically in the background.
- Message bubbles now render the text and compact timestamp/delivery receipts in the same inline flow. Short messages keep everything on one line; long messages wrap naturally while the timestamp and receipts stay together at the end. Group sender labels remain on a separate line above the message.
- Changes are isolated to the feature branch. No transport, delivery, receipt, production, main branch, or APK behavior was changed.

## 2026-12-10 — Resume after chat interruption: stage 8 message UI

- Reconnected to the existing repository state and verified feature/account-registration at parent HEAD 83ec678f02e313792890ae93eeeb3d0457225097. Read AGENTS.md, README.md, the current chat client, message renderer, styles and this work log before editing.
- Confirmed the open PR #1 remains Draft, base main, and unmerged. No changes were made to main, production Worker/D1, secrets, DNS or deployment settings.
- Inspected the group conversation controls: MLS setup, KeyPackage publish/refresh and inbox-sync controls are hidden when a conversation opens. The group-members/details panel is initially hidden and is reachable from the group title; there is no separate visible MLS toolbar button in the normal group timeline. Existing disabled call/video placeholders were left unchanged.
- Changed only src/client/styles.css so each message bubble uses a two-column layout: message text in the first column and timestamp/delivery receipts together at the right edge on the same row; group author labels span the bubble above the message. This is a CSS change only; message transport and receipt logic were not changed.
- GitHub accepted commit 2869fa7bc64f490f5d32f8433eb9da31f0ece4ac (fix(ui): keep message timestamps and receipts aligned with message text). The branch head and updated CSS blob were read back from GitHub and matched the committed change.
- CI for the new commit: PR run 48578776386 was in_progress at the last check; no passing result is claimed yet. The prior run 48505307308 was on parent SHA 83ec678... and failed the three-user group-invitation E2E: the pending invitation remained at waiting_for_key_package after the test expected the targeted Commit/Welcome transition. That failure predates the CSS commit and is a separate group-invitation E2E issue.
- Next: check the current PR run for 2869fa7...; if it fails, inspect the exact failing step before making any additional change. Do not remove group membership or cryptographic controls based only on CSS symptoms. Do not create the Android APK before roadmap stage 22.

## 2026-12-10 — Hide inactive call controls in group headers

- Follow-up inspection of the conversation header found two disabled voice/video call placeholder buttons still visible in group chats. They are not functional features and conflict with the requested plain group-conversation view.
- Updated src/client/main.ts to hide the conversation-header actions container only when opening a group conversation; it is restored for direct conversations. Membership/details access and the MLS background flow were not modified.
- Updated src/client/styles.css with an explicit hidden-state rule so the group header action container remains hidden despite its flex layout.
- GitHub commits: 589f49dc79e23f9c7b3098f6cd93f27e722c9ae9 (main.ts) and 219ceb8e33c563f63ac743c5fcbae4a94633586c (styles.css). Both files were fetched back from GitHub; the feature branch head was confirmed as 219ceb8e33c563f63ac743c5fcbae4a94633586c.
- The new PR workflow run 48579195240 was in_progress on intermediate commit 589f49... when checked. A completed result for the final CSS commit 219ceb... had not yet appeared. No test pass is claimed.
- No group-member management, MLS cryptographic control, transport, delivery, receipt behavior, main branch, production service, or APK was changed.

## 2026-12-10 — stage 8 UI cleanup and explicit Chromium regression assertions

- Confirmed branch HEAD before this slice was 72d90231beec4b035d02e12be7bafc925a5e90d8; PR #1 remained Draft/open/unmerged. The new isolated Preview Worker was deployed and its smoke-test job succeeded; the remote D1 migration job was correctly skipped because this UI change contains no migration.
- The validation run on HEAD 72d9023 completed with failure only in the three-user group invitation flow. TypeScript/build and the earlier local clean-context auth/recovery PWA E2E passed. The third participant's KeyPackage was successfully published (HTTP 201), but the creator had not completed the claim/Commit/Welcome before the E2E assertion; the server still reported waiting_for_key_package. API failures and browser console errors were empty. At failure capture the creator's claim request had only just started (16 ms elapsed), so this is not yet a proven product-side root cause; do not mark stage 8 complete or weaken the assertion.
- The earlier run's detailed snapshot confirms the group chat UI had the technical MLS setup panel hidden on all three pages. The creator page still showed its member roster for the separate management flow. The UI status at failure was the KeyPackage-list refresh status; the group invitation still requires further diagnosis.
- Added focused Chromium assertions to scripts/test-local-worker-auth-e2e.mjs: group conversations must hide the inactive call/video action container, and a short sent group message must render as a two-column bubble with timestamp/receipts at the right and aligned to the message-text baseline. No server, cryptographic or transport behavior was changed by these assertions.
- The test-only commit 29a6161c72b7a34131c751e0d592ca09d1e9a2d8 initially contained an over-escaped whitespace regex in the new grid-column assertion. This was caught before relying on its result and corrected immediately in commit 98edd2c4cca01b410264e3f4a126484593200b83. The corrected file was read back from GitHub and now contains split(/\\s+/u) in the JavaScript source.
- Current validation run for corrected head: PR run 48580290721 is in_progress. The focused run is selected by the commit marker [pwa-messaging-e2e]; no pass result is claimed yet. Preview deployment and smoke checks are also running for this head.
- Next: read run 48580290721 to confirm the new layout assertions and inspect the next exact three-user invitation failure stage. Do not retry the same invitation implementation blindly; use the progress/HTTP timing evidence to isolate whether the delay is in KeyPackage discovery, claim, MLS state lock, Commit/Welcome creation, or finalization. Keep stage 8 open until all three independent accounts exchange encrypted group messages after the targeted Welcome.
- main, production Worker/D1, secrets, DNS, billing, and Android APK were not changed.

## 2026-12-10 — уточнён UX приглашения в группу и авторство сообщений

- Требование пользователя подтверждено: создатель выбирает контакт, после приглашения группа появляется у приглашённого; никаких кнопок «Принять/Вступить», ручной публикации ключа или экранов настройки MLS. Когда участник открывает эту группу, устройство автоматически публикует KeyPackage, принимает адресованный Welcome и открывает обычный composer после вступления.
- Для каждого сообщения в группе обязательно показывать настоящее имя автора и круглый аватар; в личных чатах подпись автора не нужна. Текущий `src/client/mls-history-view.ts` пока отображает только «Ты»/«Собеседник» и не рисует аватар — это незавершённое требование. Нужно связать `senderLeafIndex` с проверенной MLS identity участника и его публичным профилем, не добавляя plaintext-идентичность в сетевой MLS payload.
- Повторная проверка CI #48581318756 на HEAD `7d1692644c528fb44b6a9898147e41da9ff931c4` завершилась FAILURE: TypeScript/build и local clean-context auth/recovery PWA E2E прошли; three-user group E2E снова остановился на `waiting_for_key_package`. Устройство третьего аккаунта успешно опубликовало KeyPackage (POST /api/v1/mls/key-packages → 201), но создатель не перешёл к targeted Commit/Welcome; его UI оставался на «Обновляем список устройств приглашённых участников…». API failure и browser JS errors не зафиксированы. Тестовая проверка exact owner+device KeyPackage visibility не разрешила блокер; не ослаблять membership/MLS checks и не объявлять групповой flow готовым.
- Latest isolated Preview Worker for this commit passed deployment and browser/API smoke checks; remote D1 migrations were skipped because this batch contains no schema change. Preview URL: `https://sky-messenger-pr-1.sky-messenger.workers.dev`.
- Текущая вкладка «Админка» — только ограниченный Cloudflare usage/limits dashboard (Workers, D1, Durable Objects), gated by owner role. Она не реализует roadmap stage 17: user search, SKY ID management, verification, bans, complaints, audit log and bot management. Do not describe the full owner/admin system as complete.
- Следующие implementation priorities: (1) diagnose why the creator does not discover/claim the already-published exact invitee KeyPackage; (2) complete automatic no-click Welcome onboarding for each invited member; (3) resolve sender leaf identity to account name and render the sender's round avatar in every group message; (4) expand the owner admin system according to Stage 17. Stage 8 and Stage 17 remain open. PR #1 remains Draft/open/unmerged; `main`, production Worker/D1 and APK are unchanged.

## 2026-12-10 — group message author header: avatar/name above text

- Implemented the group message author layout requested by the user: a circular avatar placeholder with initials and the author's display name share the top row; the message body is directly below; time and delivery/read checks remain alongside the message body at the lower right. Direct one-to-one chats keep author labels hidden.
- Added MlsGroupSession.resolveSenderAccountPublicId(senderLeafIndex). It resolves the MLS sender leaf to an account public ID only after parseMlsDeviceIdentity verifies the device Credential's signing-key fingerprint. No unauthenticated display name was added to the MLS payload.
- The PWA caches the active group's member display names from the authenticated members roster, maps inbound senderLeafIndex through the verified MLS credential, and renders the matching name. Outbound messages use the active account's roster entry. Unknown or archived identities fail safely to a generic author label; verified message text is never hidden if author decoration fails.
- The code currently has no profile-photo upload/storage/API. The circular avatar therefore uses the author's initials as the visual fallback; actual user-selected profile photos remain a separate profile feature and are not claimed as implemented.
- Added a three-user Chromium E2E assertion: the creator's outgoing group message must show SKY Local Owner and a circular initials avatar; an incoming message from the other member must show SKY Local User, and the message text must start below the author row. Existing compact time/check alignment assertion remains.
- Commits in this UI slice: eeb23d3cc38933bfcfd98d819c0219cdcbd37981 (verified MLS sender identity accessor), bb4b2adbc659eaff264f22a1ac5f8cf6ed471631 (render stacked avatar/name header), d53907dd3e743435a79b7abdd0b5b9d9b53fc25d (regex correction), 7484bcbd48609d6b355bcbed2b381f8df27a70bf (round avatar styling), 7e390784b3725dfe17703c5d8de8ab3d26947b92 (author-to-roster mapping), 914ea946a659899b3abc8715bda9c8b9dab2beba (Chromium assertions).
- CI run 48583537666 is queued/pending for exact HEAD 914ea946a659899b3abc8715bda9c8b9dab2beba. No pass result is claimed yet. Earlier intermediate CI jobs were cancelled when later commits superseded their heads.
- Stage 8 remains open until the independent three-account automatic invitation/Welcome flow passes end-to-end. Stage 17 full owner administration also remains open; current admin tab is only the Cloudflare usage/limits dashboard. PR #1 remains Draft/open/unmerged. main, production Worker/D1, and Android APK were not changed.

## 2026-12-11 — восстановление MLS outbox после перезапуска PWA

- Причина статуса «Сообщение сохранено на устройстве…»: зашифрованный пакет уже сохранён в IndexedDB, но сервер ещё не подтвердил его приём. Повторы до исправления планировались таймерами только в памяти вкладки; после закрытия или перезагрузки PWA таймер терялся, хотя сам зашифрованный outbox оставался на устройстве.
- В `src/client/main.ts` добавлен `retryLoadedMlsConversationOutboxes()`: после загрузки списка переписок приложение проходит по известным чатам и повторно отправляет уже сохранённые пакеты. Такой же проход запускается при возвращении сети и вкладки на экран, с ограничением частоты. Повтор использует исходные ciphertext bytes и тот же idempotency ID; новый MLS-пакет из текста сообщения не создаётся.
- Кодовый коммит: `e411a8b89dab2aad5002b056211fef7463ecab19` в `feature/vds-node-migration`. PR #2 остаётся Draft/open; `main` не менялся.
- GitHub Actions validation run `48727524913`: TypeScript, тесты, PostgreSQL migration/transport checks и PWA build завершились успешно.
- Важно: push исходного изменения автоматически запустил настроенный в этой ветке VDS deployment workflow `48727524915`. Он завершился успешно и развернул commit `e411a8b89dab2aad5002b056211fef7463ecab19` на `https://msg.cobaltinc.ru`; проверка PostgreSQL schema прошла. Workflow не импортировал D1 snapshot и сообщил, что существующие пользовательские данные не перезаписывались. Деплой перезапустил службу приложения и обновил веб-конфигурацию.
- Реальная доставка сообщения между двумя независимыми пользовательскими устройствами после этого коммита ещё не подтверждена ручным E2E-тестом. Не считать проблему доставки полностью закрытой до проверки: отправитель должен повторно открыть PWA/войти, дождаться загрузки переписок и проверить переход статуса; получатель должен получить и расшифровать сообщение.
- Не отправлять тот же текст повторно вручную, пока не проверен исходный queued message: автоматический retry использует его прежний idempotency ID и предназначен для безопасного продолжения той же отправки.

## 2026-12-11 — устранена блокировка MLS-доставки на PostgreSQL

- Read-only диагностика VDS подтвердила: `sky-messenger` активен, localhost/public HTTPS health отвечали OK, PostgreSQL schema ready, 23 миграции установлены. За последние 24 часа было 32 опубликованных KeyPackage (31 активный неприсвоенный, 1 присвоенный), но 0 строк `mls_deliveries`. Значит, устройства публиковали криптографические пакеты, однако серверная очередь доставки не принимала MLS-пакеты.
- Причина найдена в `src/mls/transport.ts`: SQL для создания device delivery receipts использовал необъявленные параметры в выражениях `? IS NULL` при необязательных получателе и исключённом устройстве. PostgreSQL не выводил тип таких bind-параметров; обработчик перехватывал ошибку batch-записи и возвращал `delivery_store_unavailable` (HTTP 503). Клиент поэтому правильно сохранял ciphertext локально и оставлял outbox для повторной отправки.
- Исправлены все 6 соответствующих условий в трёх SQL-ветках доставки: `CAST(? AS TEXT) IS NULL`. Это покрывает личные сообщения, Commit/Welcome и групповые device receipts; очередь и содержимое сообщений не очищаются, исходные ciphertext и idempotency ID остаются прежними.
- Кодовый коммит: `d00fb155f987ee7930e29e34f362ad20dfefb2db`. VDS deployment workflow `48728434900` завершился success: приложение пересобрано и запущено на VDS; миграции не перезаписывали пользовательские данные.
- Усилен `scripts/check-mls-postgres-transport.mjs`: тест теперь создаёт временные две учётные записи, два устройства и direct conversation в отдельной временной PostgreSQL базе GitHub Actions, подписывает реальный device-bound POST proof, вызывает настоящий `handleMlsTransportRequest`, проверяет HTTP 201, созданную MLS delivery row и receipt на устройстве второго пользователя. Временные записи удаляются в `finally`; production PostgreSQL и пользовательские данные в этом тесте не задействованы.
- Финальный GitHub Actions run `48729612098` на HEAD `8e911af4ef6ccf92b09fba7dcfe0199fe2e6118f` завершился success: TypeScript, 277 тестов, все 23 PostgreSQL миграции, authenticated MLS polling, nullable routing predicate, реальный authenticated MLS POST + recipient receipt, 46 security triggers, auth rate-limit upsert, D1 snapshot/import safety, migration idempotency и PWA build.
- Промежуточные ошибки CI были ошибками самого нового тестового скрипта (TypeScript-аннотация в `.mjs`, затем неверное ожидаемое количество тестовых устройств); обе исправлены. Финальный run выше проходит полностью.
- PR #2 остаётся Draft/open/unmerged. `main` не менялся. Финальная отправка с двух реальных пользовательских устройств после VDS deployment ещё требует проверки; автоматический CI доказывает, что production-совместимый PostgreSQL handler теперь принимает пакет и записывает receipt, но не заменяет проверку расшифровки на втором устройстве.


## 2026-12-11 — исправлена блокировка верификации обычных аккаунтов

- Разобрана ошибка админ-панели при включении верификации. В исходной схеме `migrations/0001_auth.sql` табличное ограничение `accounts_check` требовало, чтобы у любого обычного аккаунта `is_verified = 0`. Админский PATCH корректно пытался сохранить `is_verified = 1`, но PostgreSQL отклонял UPDATE по CHECK constraint; это совпадает с ранее наблюдавшимися ошибками `accounts_check` в журнале.
- Не изменял уже применённую миграцию `0001_auth.sql` и не переписывал историю миграций. Добавлена отдельная PostgreSQL-only миграция `server/postgres-migrations/0001_allow_regular_user_verification.sql`, которая снимает только старое табличное ограничение и создаёт новое: обычный аккаунт может иметь `is_verified = 0` или `1`; инвариант владельца (owner, SKY ID `1`, verified) сохранён. Колонные ограничения, уникальные индексы, foreign keys и пользовательские данные не меняются.
- В `server/migrate-postgres.ts` добавлен отдельный checksum-ledger `sky_postgres_schema_migrations` для PostgreSQL-only исправлений. Обычные 23 D1-совместимые миграции остаются неизменными и учитываются в прежнем ledger; повторный запуск проверяет checksum и не применяет исправление повторно.
- В `.github/workflows/vds-node-ci.yml` добавлена регрессия на реальном PostgreSQL: тестовая обычная запись вставляется внутри транзакции, получает `is_verified = 1`, проверяются неизменность role=user/is_owner=0 и запись версии миграции, затем вся транзакция откатывается. Пользовательские/production данные тест не использует.
- Коммиты: `b4f851ff503e012f82b9b865f7608d3367300de9` (SQL migration), `2949b6c1f8c27153a0da217e8d0634c4cc07a81c` (PostgreSQL migration runner), `8ccf9b7addb5d29d90932f0c3890d6019db89af5` (PostgreSQL regression test).
- Push автоматически запустил VDS schema/deploy workflow `48730886277` на коммите `2949b6c1...` и VDS CI `48730886295`; на момент этой записи оба были pending. Проверка реального теста и факт успешного production deployment пока не объявляются до завершения этих запусков.
- PR #2 остаётся Draft/open/unmerged в `feature/vds-node-migration`; `main` не менялся. Миграция не сбрасывает таблицы и не переимпортирует D1 snapshot. Полное разделение admin principal и обычной user session — отдельная архитектурная работа, не считается выполненной этим исправлением.


- Дополнительная проверка перед применением на VDS обнаружила ошибку в regex списка PostgreSQL-only migration files: двойное экранирование не позволяло найти файл миграции. Исправлено в коммите `4812340abd740e62b9a984ff71fb7188cfbb45c2`; файл прочитан обратно из GitHub, regex подтверждён как `/^\\d{4}_[a-z0-9_]+\\.sql$/i`.
- Предыдущий deploy run `48730886277` завершился success на HEAD `2949b6c1...`, но его версия мигратора содержала неправильный regex; поэтому этот запуск не считается подтверждением применения verification migration. Новый deploy run `48731095568` и новый VDS CI `48731095413` запущены на исправленном HEAD `4812340abd740e62b9a984ff71fb7188cfbb45c2`. До их завершения исправление на production/VDS не считается подтверждённым.


- Повторный запуск на исправленном HEAD `4812340abd740e62b9a984ff71fb7188cfbb45c2` завершился success: deploy run `48731095568`. По журналу GitHub Actions мигратор вывел `[postgres] applied PostgreSQL-only migration 0001_allow_regular_user_verification.sql`, затем `schema ready; applied migrations: 23`; второй запуск пропустил уже применённую версию. Проверка БД подтвердила 23 штатные миграции и сохранение существующих данных.
- Сборка Vite прошла; скрипт развертывания вывел `[vds] DEPLOYMENT_OK https://msg.cobaltinc.ru/`, `Build commit: 4812340` и `PostgreSQL data preserved; no D1 snapshot imported`. Все шаги deploy workflow завершились success. Значит, исправленная схема и серверный build фактически установлены на VDS; пользовательские аккаунты, пароли/OPAQUE identity, сессии, переписки и ключи не сбрасывались.
- CI run `48731095413` для того же кода пока остаётся в состоянии pending без созданных jobs (очередь GitHub Actions); поэтому отдельный автоматический regression test на временной PostgreSQL базе пока не объявляется пройденным. Production deploy, однако, подтвердил само применение миграции.


## 2026-12-11 — отображение значка верификации и PostgreSQL BIGINT

- Разобрана причина отсутствующей галочки. Серверный `publicAccount()` сравнивал `account.is_verified === 1`. PostgreSQL через пакет `pg` возвращает `BIGINT` строкой (`"1"`), поэтому API превращал реально включённую верификацию в `verified: false`. Такая же строгая проверка была в публичном профиле и в выдаче админского списка.
- Исправлено преобразование на `Number(value) === 1` в публичном API аккаунта, публичном профиле контакта и админской карточке. Типы отражают оба допустимых представления значения `BIGINT`.
- Публичные API контактов и переписок теперь возвращают признак верификации второго участника. Интерфейс принимает число или строку и рисует синюю галочку рядом с именем в списке контактов, списке личных чатов, заголовке открытого личного чата и публичной карточке профиля.
- Собственный аккаунт также показывает галочку рядом с именем в верхней панели и в разделе аккаунта. Статус берётся из существующего `/api/v1/auth/me` и обновляется при восстановлении сессии/повторном входе; клиент не хранит и не придумывает верификацию локально.
- Коммиты: `8bb462e1d38d726f66935fb9a1e7c549cf2f52e9` (включить флаг в API контактов/чатов), `d93d2b69f45f2e420530f6d1f60264360718c575` (типы полей), `803b0bb40675ce71e3be03496570062c254c1293` (галочки в интерфейсе), `6055ef1a89660e1ed8f138c3e936251152c2f291` (стили), `cd035b49909ced450cd62b39f82783ea9b15851d` (auth API BIGINT normalization), `8fb05f128c3b10f62b6a089cdf63d150b0325cef` (public contact profile normalization), `358481ecd45a84f00a52bcad6c4fdc1e10b1289e` (admin list normalization), `22fd0da053a4aeed4353e87349f6ea8d01c0d932` (contact/chat API types), `ef567be4f5ccb5b279c72be7870e1e1291d57bdb` (client handles bigint strings).
- Все изменения выполняются только в `feature/vds-node-migration`; PR #2 остаётся Draft/open/unmerged, `main` не менялся. Финальная сборка/деплой и TypeScript/тесты ожидают проверки GitHub Actions; до них не заявлять новую галочку как уже установленную на сайте.


- Финальная проверка выявила побочный эффект нового ledger: CI D1-import preflight считал непустой служебный `sky_postgres_schema_migrations` пользовательскими данными и правильно отказывался продолжать. Исправлена только allowlist системных таблиц в `server/import-d1-export.ts`: оба журнала миграций (`sky_schema_migrations`, `sky_postgres_schema_migrations`) и маркер импорта исключаются из подсчёта пользовательских таблиц; любая таблица с пользовательскими строками по-прежнему блокирует импорт.
- Добавлен `test/d1-import-protection.test.mjs`, фиксирующий этот инвариант.
- Коммиты исправления импорта/теста: `5c9b90fa043887e564c71bf40622c81261a45f44`, `5bf8e46d4f504634716e3d3569fdb8de301a1563`.
- Финальный VDS deployment run `48732290723` на commit `5c9b90fa...` завершился success: все семь шагов, включая проверку SSH host identity, применение схемы PostgreSQL, сборку и запуск SKY Messenger, прошли. Деплой обновил приложение без сброса PostgreSQL и без D1 snapshot import.
- Финальный VDS CI run `48732303290` на commit `5bf8e46d...` завершился success: TypeScript, все unit-тесты, миграции PostgreSQL, тест включения `is_verified=1` для обычного пользователя с rollback тестовой строки, authenticated MLS transport, проверка 46 security triggers, rate-limit upsert, безопасный D1 snapshot/import preflight, binary preservation, idempotency и PWA build — все этапы success.
- Обновление галочки уже установлено на `https://msg.cobaltinc.ru/`. После жёсткого обновления страницы (`Ctrl+F5`) клиент запрашивает актуальный `/api/v1/auth/me`; верифицированный владелец аккаунта увидит синюю галочку у собственного имени и в профиле. Контакты и личные переписки также получают признак верификации собеседника и показывают значок рядом с его именем.
- PR #2 остаётся Draft/open/unmerged; `main` не менялся.


## 2026-12-11 — изоляция административной личности и пользовательской сессии

- Добавлен отдельный административный клиент и OPAQUE-flow: `src/client/admin-auth-api.ts`, `src/client/admin-auth-flow.ts`. Вход на `/admin` использует только отдельные маршруты `/api/v1/admin/auth/*` и cookie `__Host-sky_admin_session`; парольная OPAQUE-проверка и выпуск сессии не используют пользовательскую cookie `__Host-sky_session`.
- Экран `/admin` больше не восстанавливает пользовательскую сессию, локальный master key или MLS-устройство. Для администратора показывается отдельная административная сессия; выход из админки отзывает только её cookie/session и не затрагивает одновременную пользовательскую сессию браузера.
- Обычная авторизация больше не выдаёт пользователю административную роль через `publicAccount()`. Административные API панели и лимитов принимают только `__Host-sky_admin_session`; регрессионные тесты отдельно проверяют, что `__Host-sky_session` не авторизует административные запросы.
- Добавлена миграция `0025_retire_legacy_admin_user_sessions.sql`: существующие административные principals блокируются в старом пользовательском контуре причиной `administrative_identity_migrated`, а старые messenger sessions отзываются. Таблицы аккаунтов, устройств, контактов, зашифрованных переписок и MLS-истории не очищаются; новая таблица `admin_sessions` остаётся отдельной.
- Назначение роли в админ-панели создаёт/обновляет запись в `admin_principals`, блокирует старый пользовательский вход и удаляет только его обычные server sessions. При снятии административной роли удаляется principal и снимается только специальная блокировка миграции, чтобы аккаунт можно было вернуть в обычный режим.
- В админ-каталоге административные записи отображаются отдельно: без SKY ID, верификации и пользовательских устройств. Для них скрыты действия смены SKY ID/верификации/блокировки и недоступен список устройств; журнал аудита и авторство ботов отображают административное имя, не SKY ID.
- PostgreSQL-конвертер дополнен поддержкой SQLite `strftime('%s','now')`; тест отдельно проверяет преобразование в `EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)`. Проверка списка миграций обновлена с 23 до 25; CI проверяет 49 триггеров и 20 ключевых таблиц.
- Важные коммиты этого этапа: `9de89621b09adf9d16f7b37a5a34f7f0f3a0cfd2` (независимое хранилище principals), `ab03a6f97e278ee3671d36f1150910011aa9653f` (OPAQUE-сессии администратора), `4ebd6cca55e2c15ece9babb0438f2913293c6272` (авторизация админ-консоли), `b8861e8b03361559b58feb9f9109e78d563e1c07` (инфраструктурные лимиты), `6b6c4c450689eb218613fda2b06a7f1a705ac2c7` (маршрутизация admin auth), `f135478fcdd170e98d0e988b2a1c7879eae176b9` / `390295ceecb28278dd159877dc987c6c7f5bdd95` / `4b3f17473f85a260cc6c0ff54c0143bd738b6322` (клиентский вход и разделение UI), `b99c6295392b390d691da074a9c76ac025068672` и `1b961af69734a586eb344bb3433cf56cc17d74d6` (изоляция пользовательской авторизации и отзыв старых сессий), `cc768b74b31dc68a7330d46b55e325c5e2060796` (серверные ограничения административной записи), `c8186afa791b4a36aa809ff741eb5d66e5d91eb8` и `3fba7762ac21a28020b682f1ec5f16e8b2c608e0` (интерфейс без SKY ID), `a4aeda959d90f500464f43762b2785ed3db1ad12` / `51b4e58a91868bf9f1e69144c73c14e2c4f06ab1` (PostgreSQL timestamp conversion).
- VDS deployment run `48739291612` завершился success на commit `51b4e58a91868bf9f1e69144c73c14e2c4f06ab1`: PostgreSQL сообщил `MIGRATIONS=25`, `SECURITY_TRIGGERS=49`, `ACCOUNTS=3`; миграция `0025` применена, повторный запуск idempotent, сборка и проверка Nginx прошли, `DEPLOYMENT_OK https://msg.cobaltinc.ru/`. Лог явно подтверждает сохранность PostgreSQL и отсутствие D1 snapshot import.
- VDS Node CI run `48739319464` завершился success на текущем HEAD `845580dcb289fa779cf58f4f96d9a8ec17424d63`. Последний коммит относительно задеплоенного SHA изменил только тест PostgreSQL-конвертера; runtime-код совпадает с задеплоенным commit `51b4e58`.
- PR #2 остаётся Draft/open/unmerged и направлен в `feature/account-registration`; `main` не изменялся. Все изменения сохранены только в `feature/vds-node-migration`.


### 2026-12-11 — восстановление и аудит разделения административной личности

- Проверен актуальный PR #2: Draft/open, base `feature/account-registration`, head `feature/vds-node-migration`, подтверждённый HEAD на момент восстановления: `f51289edb03ed02aea13220a0de73aabf4835428`. PR не слит; `main` и production не менялись.
- Повторно прочитаны `migrations/0020_admin_console.sql`, `0022_admin_owner_role_and_bootstrap_grantor.sql`, `0024_independent_admin_identities.sql`, `0025_retire_legacy_admin_user_sessions.sql`, `src/admin-auth.ts`, `src/admin-console.ts`, `src/auth/handlers.ts`, `src/client/main.ts` и связанные клиентские auth API/flow.
- Подтверждено частичное разделение: существуют `admin_principals`, `admin_sessions`, `admin_identity_audit_log`, отдельная HttpOnly cookie `__Host-sky_admin_session`; административные API используют `resolveAuthenticatedAdmin`, а пользовательские жалобы по-прежнему требуют обычную пользовательскую сессию.
- Подтверждён оставшийся критический дефект первичной настройки: `src/client/main.ts` вызывает `authFlow.beginOwnerRegistration()`; маршруты `/api/v1/auth/admin-registration/*` идут через обычные `startRegistration/finishRegistration`; создаются запись в `accounts`, обычная cookie/session, owner-роль через `account_admin_roles`, затем клиент запускает recovery phrase, сохраняет пользовательский ключ, регистрирует устройство и вызывает `showAccount()`. Это воспроизводит смешение администратора с обычным профилем.
- Подтверждён второй дефект: изменение `adminRole` в `src/admin-console.ts` копирует `login_digest` и OPAQUE registration record обычного аккаунта в `admin_principals`, а затем блокирует обычный аккаунт. Назначение административной роли всё ещё использует аккаунт пользователя как источник личности/учётных данных.
- Миграции `0024` и `0025` уже существуют; повторно создавать их или считать их полным решением нельзя. Текущие проверки только подтверждают наличие раздельных таблиц/сессий, но тест миграции по-прежнему моделирует owner как обычный аккаунт.
- Безопасный план продолжения: перевести создание первого owner на отдельный OPAQUE registration и `admin_sessions`, запретить legacy admin-registration через пользовательскую auth-систему, убрать recovery/device/user session из админ-настройки, затем заменить promotion из пользовательского аккаунта независимым созданием административной личности. Существующие аккаунты, чаты, устройства и зашифрованные данные не удалять без отдельного анализа миграции и сохранности.
- Все эти действия пока являются аудитом; исходники и БД в этом блоке не изменялись. Следующий шаг — реализовать отдельный owner-bootstrap внутри `src/admin-auth.ts` и его клиентского flow, с тестами на отсутствие любых записей в `accounts`, `sessions`, `account_devices` и MLS-таблицах.


## 2026-12-11 — административные записи исключены из публичного поиска контактов

- Уточнён переходный сценарий: административная запись может иметь сохранённый legacy account row для сохранности зашифрованных архивов, но этот внутренний row не должен обнаруживаться обычным пользователям по старому SKY ID и не должен становиться новым контактом.
- Общий lookup `findAccountByPublicId()`, публичный профиль `contacts/profile`, создание личного чата `contacts/open` и выдача контактов теперь исключают аккаунты, связанные с `admin_principals`. Создание нового чата с административной записью возвращает `account_not_found`; существующие зашифрованные исторические записи не удаляются.
- Добавлен тест, который доказывает, что административная запись не раскрывается публичным профилем и не может стать участником нового личного чата. Обновлены тестовые заглушки lookup-запросов.
- Коммиты: `5638003448d7eb71dea37fb55b7642f4dc389df3` (серверный фильтр), `f51289edb03ed02aea13220a0de73aabf4835428` (регрессионный тест), `fd5b72bd9001493441b24923e2faf440fed594d9` и `00bd343cc709fccedcf0d25772d40d6f4c2586a2` (обновление тестовых заглушек).
- VDS deployment run `48740046583` завершился success на runtime commit `5638003448d7eb71dea37fb55b7642f4dc389df3`: `MIGRATIONS=25`, `SECURITY_TRIGGERS=49`, `ACCOUNTS=3`, PostgreSQL данные сохранены, D1 snapshot не импортировался, `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.
- CI run `48740173620` на commit `00bd343cc709fccedcf0d25772d40d6f4c2586a2` завершился success: typecheck, все тесты, 25 миграций, 49 security triggers, регулярная верификация пользователя, MLS transport, importer protection, idempotency и PWA build прошли.
- PR #2 остаётся Draft/open/unmerged. `main` не менялся.


## 2026-12-11 — изоляция независимой административной личности (продолжение)

- Подтверждён текущий контур PR #2: `feature/vds-node-migration` → `feature/account-registration`; PR остаётся Draft/open/unmerged. `main` не менялся.
- Реализован отдельный первичный OPAQUE owner setup в `src/admin-auth.ts`: создаётся случайный административный идентификатор, запись в `admin_registration_invites` и затем независимая запись в `admin_principals`; сессия выдаётся только cookie `__Host-sky_admin_session`. Клиентский flow `src/client/admin-auth-flow.ts` больше не запускает обычную регистрацию и не создаёт пользовательский master key, recovery phrase, устройство или MLS-состояние.
- Экран `/admin/setup#token=...` читает одноразовый токен из URL-фрагмента и удаляет его из адресной строки до сетевых запросов. Поле телефона убрано. После настройки открывается `/admin`.
- Обычная авторизация в `src/auth/handlers.ts` больше не содержит owner-bootstrap/админ-роли и отвечает HTTP 410 на старые `/api/v1/auth/admin-registration/*` маршруты. В пользовательских ответах больше нет вычисления административной роли через `account_admin_roles`.
- Серверный PATCH пользовательского профиля отклоняет `adminRole` с `independent_admin_identity_required`; из UI удалено назначение админской роли обычному пользователю. В пользовательский каталог админские shadow-аккаунты не включаются.
- Добавлена миграция `0027_admin_identity_isolation.sql`: удаляет legacy role-sync triggers, запрещает больше одного активного owner, блокирует вход через старые messenger-shadow аккаунты, удаляет только их обычные сессии и отзывает их device credentials. Сами account rows, ciphertext, contacts и история не удаляются; отдельные `admin_sessions` сохраняются.
- Добавлены проверки: запрет promotion обычного профиля; HTTP 410 для старых admin-registration routes; SQLite-проверка отзыва shadow-сессий/устройств без удаления исторических данных; PostgreSQL-конвертер тестирует table-qualified `DROP TRIGGER`.
- Исправлена проверка числа D1 миграций: теперь их 27. Устранена двойная обратная косая черта в regex PostgreSQL-конвертера `DROP TRIGGER`; ранее выявленный CI failure был вызван тем, что regex не совпадал и оставлял несовместимый SQLite-синтаксис. Исправление закоммичено в `18dc2e775ad729e7b4a1411c948f9a69a20c7f67`.
- Последние коммиты этого этапа: `52ac30d52148f0209a42e133f70e516f856bc1ad` (миграция 0027), `23a0aaff05305ac49d6910c315ec354cc708436d` (атомарный owner claim), `3d6f55a04acdb2b261d651675e127ee4d43930da` / `f4c4145434ba63675ffe0a32e6a781c14c76c40d` (migration tests), `cb6ed09b49ae6144ebcf93b1b465718cfff0bf5f` (trigger converter tests), `18dc2e775ad729e7b4a1411c948f9a69a20c7f67` (fix converter regex).
- CI run `48742186870` на `cb6ed09` завершился failure из-за regex с двойным экранированием; исправление уже находится в `18dc2e7`. Предшествующие TypeScript ошибки обработчика пустого owner state и вызовов старых параметров были исправлены: `npm run typecheck` прошёл в run `48741977003`.
- VDS schema apply runs до фикса regex завершались failure на PostgreSQL migration `0027`, без сообщения об успешном применении; это исправлено в `18dc2e7`. Запуски CI и schema apply на `18dc2e7` запущены; их финальные результаты ещё не подтверждены.
- Production не переключался на эту версию вручную. Не выполнять merge PR и не менять `main` без явного согласия пользователя.


### Контрольные проверки PostgreSQL после независимой admin-миграции

- VDS deployment run `48742311882` на runtime commit `18dc2e775ad729e7b4a1411c948f9a69a20c7f67` завершился success: применена `0027_admin_identity_isolation.sql`, миграционный runner дважды подтвердил `27` миграций, PostgreSQL показал `SECURITY_TRIGGERS=46`, `ACCOUNTS=3`, `DB_ROLE=postgres`; затем приложение запустилось с `DEPLOYMENT_OK https://msg.cobaltinc.ru/`. Это подтверждает сохранность трёх account rows; дамп D1 не импортировался.
- CI run `48742477546` на `8f565fb3a84163c6559e5a0e60a4b9125b930282` прошёл typecheck, все unit tests, 27 миграций, ручную проверку verified-флага и MLS PostgreSQL polling. Последний guard остановился только на устаревшем ожидании 49 триггеров; в новой схеме корректное значение 46, поскольку migration 0027 удаляет три retired role-sync triggers.
- В workflow исправлены ожидание на 46 активных триггеров и сообщение о 21 критической таблице. Commit: `4ef8992c1e8784f071b4dfbcab210a7fa4970f95`. Новый CI run на этом коммите ещё не подтверждён как completed.
- Следующий контроль: дождаться полного CI для commit `4ef8992`, убедиться в успешном migration guard, auth rate-limit upsert, безопасном D1 preflight/import test, idempotency и PWA build; затем проверить живые `/admin` и обычный пользовательский вход отдельно, не сливая PR.


### Полный CI подтверждён и финальная фильтрация жалоб

- CI run `48742685344` на `4ef8992c1e8784f071b4dfbcab210a7fa4970f95` завершился `success`. Подтверждены: TypeScript, тесты, 27 D1 миграций, PostgreSQL-only schema, обновление regular-user verification с rollback тестовой строки, authenticated MLS polling, 27 migrations / 46 triggers / 21 критическая таблица, auth rate-limit upsert, D1 dry-run, guarded import с binary preservation, idempotent повторный импорт/миграции и PWA build.
- После этого повторно проверены оставшиеся API для legacy admin-shadow: список пользователей и устройства уже исключали admin principal, однако отправка пользовательской жалобы могла найти старый shadow SKY ID, а список жалоб мог отобразить его как обычного пользователя.
- В `src/admin-console.ts` lookup цели жалобы теперь исключает `admin_principals` как по текущему public ID, так и по прежним alias ID. В выдаче модераторам исключаются исторические жалобы, чья reporter/target запись является административным shadow. Старые записи в БД не удаляются.
- Добавлен регрессионный тест: обычный пользователь не может отправить жалобу на старый SKY ID admin-shadow; сервер отвечает `target_not_found`, никаких записей жалобы не создаётся.
- Коммиты текущего мини-этапа: `9811bf799b1875e9b56b679185bcab88060668e6` (server filter) и `115b75a9f28a563a50d5cdaa6bb4d28f6a6a5196` (test). VDS deploy и новый CI для этих коммитов ожидаются/выполняются на момент записи.
- PR #2 остаётся Draft/open/unmerged, base `feature/account-registration`; основная ветка `main` не менялась.


### Проверка последнего изменения жалоб

- CI run `48742907061` на test commit `115b75a9f28a563a50d5cdaa6bb4d28f6a6a5196` завершился `success`; все 20 шагов workflow успешно выполнены.
- Новый тест `user reports cannot target a legacy admin shadow by its former SKY ID` прошёл. Весь пакет проверок повторно подтвердил typecheck, unit tests, 27 миграций, 46 security triggers, 21 критическую таблицу, MLS polling, rate-limit, guarded D1 import, binary preservation, idempotency и PWA build.
- VDS deployment run `48742901901` на runtime commit `9811bf799b1875e9b56b679185bcab88060668e6` успешно применил/повторно проверил схему; заключительный шаг сборки и запуска приложения ещё выполняется на момент этой записи.
- Последний подтверждённый PR head на момент записи: `3b89896c4ed6330c44f708a076fbe07e90de3ba2` (включает журналирование). PR #2 открыт, Draft, не слит; `main` не менялся.


### Завершение последнего VDS-развёртывания

- VDS deployment run `48742901901` завершился `success` на runtime commit `9811bf799b1875e9b56b679185bcab88060668e6`. Логи подтвердили `MIGRATIONS=27`, `SECURITY_TRIGGERS=46`, `ACCOUNTS=3`, `DB_ROLE=postgres`, два успешных прохода migration runner и `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.
- Последняя версия приложения содержит фильтр жалоб на legacy admin-shadow из commit `9811bf7`; соответствующий тест прошёл в CI run `48742907061` на test commit `115b75a`.
- Документационный commit этого статуса: `ac8d6a1683d4b943c6af055eaab0974bb2229e48`. Он обновляет только журнал проекта и не меняет runtime.
- Актуальное состояние PR #2: head `ac8d6a1683d4b943c6af055eaab0974bb2229e48`, base `feature/account-registration`, Draft/open/unmerged. `main` остался неизменным.
- Невозможность отдельной проверки через браузер из CI-среды остаётся отмеченной: VDS workflow подтвердил deploy/health marker, но самостоятельный внешний GET к домену из текущей среды не удался из-за недоступного DNS. Следующий пользовательский шаг — проверить визуально /admin и отдельный обычный вход в браузере; не считать это уже подтверждённым.


### Управление отдельными admin-ролями — реализация и проверки

- Сервер API: GET/POST/DELETE `/api/v1/admin/console/admin-invitations`. Только owner может создавать приглашения ролей `admin`, `moderator`, `support`; ссылка `/admin/register#token=...&login=...`, токен одноразовый, срок действия 24 часа. Логин хранится только как keyed digest. Владелец и user/messenger account через этот endpoint не создаются.
- Сервер API: PATCH `/api/v1/admin/console/admin-principals/:id`. Только owner может сменить роль между admin/moderator/support или отключить/восстановить отдельную admin-личность. Нельзя менять/отключать owner и нельзя изменять самого себя. Отключение отзывает все admin_sessions.
- Клиент: роли-панель теперь содержит список отдельных admin identities, активных приглашений, форму создания ссылки, копирование ссылки, смену роли, включение/отключение и отмену приглашения. Роли проверяются сервером, а сама вкладка доступна только owner.
- Приглашённая регистрация использует отдельный OPAQUE registration flow на `/admin/register`; имя/логин читаются из приглашения; token убирается из URL до сетевых запросов. Она создаёт только `admin_principals` и `admin_sessions`, не создаёт account/SKY ID/device/master key/recovery phrase/MLS.
- Исправлен revoke-path regex в `src/admin-console.ts`, а PostgreSQL BIGINT timestamps нормализуются в number перед JSON-ответами (иначе Node `pg` мог вернуть строки и клиент отвергал бы приглашение).
- Добавлены тесты для API flow check/start/finish, недопустимой owner-role в приглашении, создания/списка/отзыва приглашений, запрета non-owner создавать invitations, запрета second owner, изменения роли, отзыва admin sessions при отключении, защиты self/owner и проверки отсутствия inserts в messenger tables.
- CI run `48744380169` на test commit `05888d16155c0c8dcd2e3d1bc3efb82f4b8c5f0b` завершился success: typecheck, все unit/PostgreSQL проверки, миграции, guarded import, idempotency и PWA build прошли; новые тесты admin-invitation API и server role management прошли.
- Предыдущий runtime deployment run `48744932168` завершился success и подтвердил `MIGRATIONS=27`, `SECURITY_TRIGGERS=46`, `ACCOUNTS=3`, `DB_ROLE=postgres`, `DEPLOYMENT_OK`, но он был закреплён за SHA `28771a073f49cdaf02c01f42ceb06fef640e79cf` и потому ещё не содержит финальную нормализацию timestamps в `src/admin-console.ts`.
- Для текущего commit `4d9490ff23f9f3f8f986eb301f1f231bd74f42e2` полный CI run `48744937786` завершился success (все 21 шага); VDS deploy run `48744937793` был в очереди на момент записи. Нельзя считать timestamp fix развёрнутым, пока deploy log не подтвердит pinned SHA `4d9490f` и `DEPLOYMENT_OK`.
- На последнем этапе PR #2 остаётся Draft/open/unmerged, base `feature/account-registration`; `main` не менялся. Не merge без явного согласия пользователя.


### Подтверждение точного VDS deploy для timestamp normalization

- VDS deployment run `48744937793`, job `149846612884`, завершился `success`; лог подтвердил точный checkout SHA `4d9490ff23f9f3f8f986eb301f1f231bd74f42e2` (нормализация PostgreSQL BIGINT timestamp в admin API), а не более ранний commit.
- На сервере проверены `MIGRATIONS=27`, `SECURITY_TRIGGERS=46`, `ACCOUNTS=3`, `DB_ROLE=postgres`; после build/restart получен `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.
- Полный CI `48744937786` на том же SHA завершился success; все шаги, включая TypeScript, unit tests, PostgreSQL, 27 migrations, guarded import, idempotency и PWA build, зелёные.
- Последний коммит ветки/PR — `e15ff3ddeedc29ea2326aecb3bb18f85ed1f35d7` (только Work Log после runtime SHA). PR #2 открыт, Draft, не слит; `main` остаётся `16ac1d585d3ec10473827c672263cfa67d96c4c7`.

### Профиль собеседника из шапки чата и загрузка аватара — 2026-12-11

- В обычной личной переписке нажатие на аватар или имя в верхней шапке открывает существующую публичную карточку собеседника. Групповой чат не меняет поведение: имя группы по-прежнему раскрывает участников и сведения о группе, аватар группы не открывает пользовательский профиль.
- Добавлена загрузка и удаление собственного фото в разделе «Настройки» → «Фото профиля». Поддерживаются входные JPEG, PNG и WebP; браузер кадрирует фото в квадрат 512×512 и перекодирует в JPEG. Исходный файл до 10 МБ, результат до 256 КиБ.
- Фото хранится в PostgreSQL отдельно от сообщений и приватных ключей, привязано к account_uuid; API загрузки и удаления действует только для текущей авторизованной учётной записи. Публичная карточка, список чатов и шапка показывают аватар по версии updated_at; при отсутствии фото остаются инициалы.
- Добавлена миграция 0028_user_profile_avatars.sql, а также проверки JPEG upload/read/delete, запрета SVG и oversized payload, изоляции admin identity, привязки данных к существующему аккаунту и PostgreSQL-конвертации. Серверный endpoint выдачи изображения требует активную сессию и отвечает image/jpeg с nosniff.
- Основные коммиты реализации: 0038c301 (схема), 2f18a514 (серверное хранение и выдача), ada55a1b (клиентский профиль и загрузка), 9835270f (API-тесты), 210da8ce (ограничения схемы). Последующие коммиты исправили проверки/типы и обновили VDS workflow до 28 миграций.
- VDS deployment run 48747738159 завершился success на runtime commit e2e0185c8f12583ee7ca6b5e3ef78d26f811cefd: PostgreSQL повторно подтвердил 28 миграций, SECURITY_TRIGGERS=46, ACCOUNTS=3, DB_ROLE=postgres; PWA собрана, сервис запущен, лог содержит DEPLOYMENT_OK https://msg.cobaltinc.ru/. Существующие account rows не импортировались заново и не удалялись.
- Первичный CI run 48747738244 прошёл typecheck, unit tests и PostgreSQL/MLS migration steps, но остановился на устаревшем guard, ожидавшем 27 миграций. Guard обновлён в d53083e2 (28 миграций и 22 критические таблицы). Полный повторный VDS Node validation run 48748122663 на d53083e2 завершился success: typecheck, все unit tests, 28 D1→PostgreSQL миграций, 46 security triggers, проверка 22 таблиц, auth rate-limit, безопасный D1 preflight/import, idempotency и PWA build прошли.
- Изображение и карточка проверены автоматическими API/unit/type/build проверками; ручной визуальный click-through в браузере отдельно не выполнялся. PR #2 остаётся Draft/open/unmerged; main не менялся.

### Повторная проверка и точный VDS deploy профилей/аватаров

- Дополнительный UI guard в commit 915976bc73645dee993d9ad205fbc04a28071f72 явно скрывает загрузку пользовательского аватара в отдельной административной сессии; функция доступна только роли обычного messenger user.
- CI run 48748522121 завершился SUCCESS на точном code SHA 915976bc73645dee993d9ad205fbc04a28071f72. Успешны TypeScript, unit/API tests, все 28 миграций, PostgreSQL conversion/schema invariants, 46 active security triggers, 22 критические таблицы, MLS transport, auth rate-limit, guarded D1 preflight/import, idempotency и PWA build.
- VDS deployment run 48748522280 завершился SUCCESS. В логе подтверждён pinned checkout SHA 915976bc73645dee993d9ad205fbc04a28071f72, повторное применение миграций 28, MIGRATIONS=28, SECURITY_TRIGGERS=46, ACCOUNTS=3, DB_ROLE=postgres и DEPLOYMENT_OK https://msg.cobaltinc.ru/. Существующие account rows не сбрасывались и не импортировались заново.
- Ветка feature/vds-node-migration после runtime deploy имеет code HEAD 915976b; этот документационный commit добавляет только журнал. PR #2 остаётся Draft/open/unmerged, target feature/account-registration; main не менялся.
- Ограничение проверки: CI/API/unit/type/build и живой deploy подтверждены; ручное визуальное прохождение интерфейса в браузере отдельно не выполнялось.

## 2026-12-11 — изолированный UI-выпуск на базе VDS

- Создана release-ветка от текущей VDS-версии feature/vds-node-migration (база d3ffd1671557ff8338b3882b45bfaa87a23f2329), чтобы не использовать устаревший main без клиентского приложения.
- Перенесены только мобильные UI-правки и настройки: скрытие общего аватара в мобильных заголовках, скрытие аватаров в списке чатов с сохранением аватаров открытой переписки, растягивание экрана настроек и мобильная прокрутка, карточки аккаунта/SKY ID/приватности/сеанса, копирование SKY ID.
- На VDS-базе сохранены существующий блок загрузки фото профиля, управление устройствами, резервная копия истории, проверенная галочка аккаунта и расширенная VDS-админка. В showAccount() галочка не удалялась и продолжает добавляться отдельно.
- Изменены только src/client/main.ts, src/client/styles.css и этот журнал. Серверный API, OPAQUE, MLS, миграции PostgreSQL, секреты и Android APK не менялись.
- Исходный PR от рабочей ветки напрямую конфликтовал с более новой VDS-версией, поэтому UI портирован вручную поверх VDS-кода, без замены всей клиентской реализации.
- Коммиты release-ветки: 4173e5dfb7d8beed66f167ee80f4a83e5324bed5 (экран настроек), 7b45b2ea66cb0af0b363c36db0361a7185187af2 (мобильные стили). Требуется проверка сборки и браузерного сценария перед выпуском.
- Это подготовительная ветка; main, feature/vds-node-migration и живой VDS не изменялись.

## 2026-12-11 — изолированная проверка кандидата UI-релиза

- Кандидат на базе VDS проверен в отдельном GitHub runner и временной PostgreSQL 18 (не production).
- Успешный запуск: 48754091652, проверяемый исходный HEAD: 160ecd0fd3ff391a19b4853fb5724cf796be19c0; workflow: Isolated mobile settings release validation.
- Успешно завершились: bash syntax check, npm run typecheck, npm test, применение и повторный запуск PostgreSQL миграций, тесты ручной верификации аккаунта, MLS history polling, проверка migration/trigger invariants, PostgreSQL auth rate-limit, безопасные проверки D1 fixture import и идемпотентности, npm run build (PWA assets).
- Проверка запускалась только на release/mobile-settings-2026-12-11 и не обращалась к живому VDS. Временный workflow удаляется после успешного запуска; в PR останутся только docs/WORK_LOG.md, src/client/main.ts и src/client/styles.css.
- Результат подтверждает сборку и тесты кандидата, но не является проверкой установленной на телефоне PWA и не означает production-развёртывание.


## 2026-12-11 — мобильная ширина и горизонтальное переполнение на VDS

- По фактическому журналу деплоя подтверждено, что рабочий адрес msg.cobaltinc.ru уже обслуживался кодом VDS-ветки d055819; причина жалобы не в GoDaddy и не в том, что обновление не попало на VDS.
- Создана изолированная fix-ветка fix/mobile-layout-overflow-2026-12-11 от feature/vds-node-migration. Рабочий VDS и основная ветка main на этапе подготовки не менялись.
- Добавлена единая финальная нормализация мобильной ширины для оболочки приложения, активного раздела, контактов, звонков, настроек, списка чатов и полноэкранной переписки. Для fixed chat overlay устранено сочетание фиксированных left/right inset с width:100%, приводившее к риску переполнения.
- Создан scripts/test-mobile-layout.mjs: Playwright проверяет чаты, открытую переписку, контакты, звонки и настройки при ширинах 320, 360, 375, 390, 412, 430 и 760 px; тест падает при горизонтальном скролле документа, неполной ширине экрана или выходе контента за границы.
- Добавлено выполнение визуальной геометрической проверки в VDS CI на pull request к feature/vds-node-migration и при push в эту ветку; workflow устанавливает Chromium и запускает тест после PWA build.
- Версия static cache PWA обновлена с sky-static-v9 до sky-static-v10, чтобы после активации service worker удалить старые CSS/JS кэши.
- Подтверждённые commits fix-ветки: 6c791942e8ab979605b32fa657f89a88ab22ff07 (Playwright regression fixture), c933bd194130245e5219b9a748146826bf32851c (мобильная нормализация CSS), 14b2b24b3989cc62b8bc69d5551a7dcbe3c7ddbe (PWA cache), 8c9bc8d58e8c78d595332b9aa3806aadae84140b (VDS CI mobile regression).
- На момент этой записи исправление находится в отдельной ветке; оно ещё не слито в VDS и не опубликовано на msg.cobaltinc.ru. Следующий шаг: открыть PR к feature/vds-node-migration, дождаться успешного Playwright viewport test и только затем выпустить на VDS. main, Cloudflare и Android APK не затрагиваются.


## 2026-12-11 — мобильная раскладка исправлена и опубликована на VDS

- PR #5: https://github.com/cobaltdaniil-byte/sky-messenger/pull/5 — MERGED в feature/vds-node-migration, squash commit `99c5e34b1900c2f0dc716ced742e608464b6db4a`. main не затрагивалась.
- Воспроизведён точный источник правой полосы: мобильное правило `#main-view-profile { display: flex !important; }` перебивало скрытие панели атрибутом `hidden`. Неактивная вкладка настроек продолжала участвовать в flex-раскладке и делила ширину с активной вкладкой; на 320px ширина чатов становилась 151.5px.
- Исправлено явным скрытием `#main-view-profile[hidden]` и всех скрытых прямых панелей в `.messenger-main-area`. Дополнительно нормализована ширина корневой оболочки, контента и полноэкранного чата на мобильных экранах.
- Версия PWA static cache поднята с `sky-static-v9` до `sky-static-v10`, старые статические кэши удаляются при активации service worker.
- Добавлен `scripts/test-mobile-layout.mjs`: Playwright проверяет разделы чаты, открытую переписку, контакты, звонки и настройки на ширинах 320, 360, 375, 390, 412, 430 и 760px. Тест отдельно запрещает скрытым вкладкам занимать место и проверяет горизонтальное переполнение.
- Ветка PR до исправления поймала и зафиксировала баг (151.5px из 320px). После исправления успешный CI: run 48756885146, SHA `f92e59d6e30a8e07e01859cc1d0f66f7d96862c4`; все 35 сочетаний раздела/ширины прошли. Повторный CI на опубликованном VDS-коммите: run 48757157990 — SUCCESS, включая typecheck, unit/PG, PWA build и mobile viewport test.
- Реальный деплой на собственный VDS: run 48757158014 — SUCCESS. Журнал деплоя подтвердил `DEPLOYMENT_OK https://msg.cobaltinc.ru/`, build commit `99c5e34`, PostgreSQL data preserved, OPAQUE identity validated, 28 migrations already applied; nginx configuration test successful.
- Попытка внешнего независимого curl из среды инструментов не смогла разрешить DNS msg.cobaltinc.ru; это ограничение текущей среды, не ошибка deploy job. Подтверждение фактического запуска — успешный SSH deploy job и DEPLOYMENT_OK от самого VDS workflow.
- Изменялись только мобильный CSS, PWA service worker, тест мобильной раскладки, VDS CI и журнал. Схема/данные PostgreSQL не сбрасывались, D1 snapshot не импортировался. GoDaddy не используется. Cloudflare production, ветка main и Android APK не затрагивались.
- Пользователю: после публикации полностью закрыть установленную PWA на телефоне и открыть её заново, чтобы браузер активировал service worker v10 и обновил статические файлы. Если в открытой вкладке осталась старая копия, один раз обновить страницу.


## 2026-12-11 — две темы чата и фирменная кнопка SKY

- Создана отдельная ветка `feature/chat-themes-dove-2026-12-11` от актуальной VDS-ветки `feature/vds-node-migration`; production/main не затрагиваются до проверки.
- Добавлены светлая тема по умолчанию (мягкий небесный фон) и тёмная тема со звёздными созвездиями, по двум референсам пользователя.
- В Настройки добавлен переключатель «Оформление»: «Светлая / Небесная» и «Тёмная / Звёздная». Выбор сохраняется в localStorage устройства; первый запуск всегда светлый. Обновляется цвет браузерной панели и iOS status bar.
- Для темы используются отдельные локальные SVG-фоны `/chat-bg-light.svg` и `/chat-bg-dark.svg`; никаких внешних хостингов и запросов не требуется.
- Кнопка отправки остаётся круглой фирменной синей кнопкой с белым голубем (не стандартная стрелка); для тёмной темы добавлен стеклянный светящийся вариант. SVG-файл `/sky-send-dove.svg` локальный.
- Service Worker обновлён до `sky-static-v11`, все три новых SVG включены в precache.
- Playwright mobile regression дополнен проверками обеих тем и фирменной кнопки на семи ширинах 320–760 px для каждого из пяти основных экранов. Проверяет наличие двух локальных тем, градиент кнопки, голубя и touch-размер.
- Коммиты ветки: `26ce17b` (тёмный фон), `bfc2036` (светлый фон), `34b83fa` (иконка), `ee9ce11` (переключатель/сохранение и разметка кнопки), `4a9e6bc` (стили двух тем), `a680cc5` (PWA cache v11), `b6c9764` (регрессионные тесты).
- Не менялись серверная логика, PostgreSQL, пользовательские данные, GoDaddy, Cloudflare production, main и Android APK. Публиковать на VDS только после успешного CI и PR review.


## 2026-12-11 — исправление фирменной кнопки и системной панели тем

- По замечанию пользователя исправлен прежний вариант: старый SVG голубя был слишком простым силуэтом и не соответствовал птице с референса. Перерисован локальный SVG с отдельными перьями крыла/хвоста; кнопка получила более близкую к референсу объёмную синюю поверхность в светлой теме и стеклянное свечение в тёмной.
- Размер кнопки на телефоне установлен 60×60 CSS px, иконка 46×46; сохранена круглая кнопка и существующая отправка формы.
- Исправлено переключение системных цветов: динамически обновляются `meta theme-color`, `meta color-scheme`, CSS `color-scheme`, фон корневого документа и body; iOS PWA status-bar style переключается между светлым и `black-translucent`.
- Стартовый HTML и PWA manifest согласованы со светлой темой по умолчанию (`#f4faff`); тёмная тема задаёт глубокий navy цвет при переключении.
- Service Worker обновлён до `sky-static-v12`, чтобы телефон получил свежие SVG/CSS/JS/manifest.
- Добавлены статические регрессионные проверки наличия детализированного голубя и управления Android/browser/iOS системной панелью.
- Коммиты: `83456df` (голубь), `c8fccde` (объёмная кнопка и поверхности), `6eadf4c` (динамическая цветовая схема), `886cdf9` (HTML), `414012e` (PWA manifest), `4859082` (PWA cache v12), `d4cef1b` (тесты).
- Всё направлено в VDS-ветку `feature/vds-node-migration`; никаких изменений main, пользовательских данных, PostgreSQL schema, GoDaddy или APK.


## 2026-12-11 — повторная точная настройка кнопки отправки

- Пользователь сообщил, что опубликованная кнопка визуально не изменилась и не соответствует присланному образцу. Предыдущий вариант был слишком крупным (60 CSS px) и силуэт голубя не был достаточно узнаваемым; это признано и исправлено.
- Кнопка теперь принудительно фиксирована селектором по ID, чтобы общие стили `.install-button` не растягивали и не переопределяли её: 42×42 CSS px, круглая форма, яркий синий объёмный градиент, белый детализированный голубь.
- В тёмной теме добавлена отдельная стеклянная голубая поверхность и ореол, как на Android-референсе. Фирменная иконка SVG перерисована с отдельными перьями крыльев и хвоста.
- Service Worker обновлён до `sky-static-v13`, чтобы очистить старую версию статических файлов на телефоне.
- Добавлены регрессионные проверки точного размера и отдельного оформления тёмной темы.
- Коммиты: `bbd8eb8` (голубь), `24438cf` (точный размер и вид кнопки), последующие коммиты cache/test/log будут указаны после сохранения.
- Изменения только в `feature/vds-node-migration`; данные PostgreSQL не затрагиваются, GoDaddy не используется, main и APK не трогаются.


## 2026-12-11 — исходный голубь из скриншота и удаление ручки изменения размера

- Пользователь уточнил: размер кнопки уже ближе, но изображение голубя не является изначальным знаком, а у поля сообщения видны две полоски для ручного изменения размера.
- Проверен исходный приложенный скриншот Android `1000039868.jpg`: голубь извлечён непосредственно из центра фирменной стеклянной кнопки (с сохранением ледяного бело-голубого градиента и формы пера), без ободка/фона кнопки. Обновлён локальный `public/sky-send-dove.svg` контейнером с этим точным изображением из пользовательского референса. CSS размера и отправки не менялся.
- Для `#mls-message-form #mls-message-input` установлено `resize: none !important`, отключён нативный WebKit resize grip; правило ограничено только composer-полем сообщений, не описаниями групп и другими textarea.
- Добавлена Playwright-проверка computed `resize === "none"` при открытой переписке на всех 7 размерах viewport.
- Service Worker обновлён с `sky-static-v13` до `sky-static-v14`, чтобы мобильный PWA не использовал прежнюю иконку и старую таблицу стилей.
- Коммиты текущего шага: `73be407` (точный голубь из скриншота), `93ede3a` (удаление ручки), `4c55b83` (проверка), `00a9520` (кэш), текущая запись в журнале будет добавлена отдельно.
- Изменения только в VDS-ветке `feature/vds-node-migration`; серверная логика, база PostgreSQL и пользовательские данные не затрагиваются. GoDaddy, Cloudflare production, main и Android APK не затрагиваются.


- Дополнительная проверка: `scripts/test-mobile-layout.mjs` добавлен в push-фильтр VDS CI (`586b041`), чтобы тест удаления ручки textarea запускался и после обычных коммитов в VDS-ветку, а не только на PR.


- Итоговая проверка исправления: CI run `48764261954` — SUCCESS на SHA `27c0894`. Пройдены typecheck, unit/PG, миграционные проверки, PWA build и мобильные проверки обоих режимов для чатов, открытого чата, контактов, звонков и настроек на 320/360/375/390/412/430/760 px; отдельная проверка composer подтверждает `resize=none`.
- Публикация UI-исправлений на VDS: run `48763796166` — SUCCESS, deployed build `00a9520`, `DEPLOYMENT_OK https://msg.cobaltinc.ru/`. Build включает SVG-обёртку с оригинальным голубем из приложенного скриншота, CSS с отключённой ручкой textarea и PWA cache v14.
- Финальные статусы проверены: CI `completed/success`; VDS deploy `completed/success`. База сохранена, миграций данных не было; число аккаунтов до и после — 4.


## 2026-12-11 — корневая причина старой кнопки: HTTP immutable cache

- По фактическому серверному коду найден источник того, что телефон после перезапуска продолжал показывать прежнюю кнопку: `server/index.ts` выставлял `Cache-Control: public, max-age=31536000, immutable` для КАЖДОГО не-HTML ресурса. Это включало `/sky-send-dove.svg`, `/sw.js`, manifest и фоны. Поэтому смена номера Cache Storage не гарантировала обновление: браузер мог отдавать годовую копию из своего HTTP cache.
- Исправлена политика: годовой immutable-кэш теперь получают только content-hashed файлы внутри `/assets/` (Vite JS/CSS); `index.html`, `sw.js`, manifest, SVG/PNG и прочие стабильные публичные пути получают `Cache-Control: no-cache, must-revalidate`.
- Голубю назначен новый адрес `/sky-send-dove-v15.svg` — это гарантированно другой HTTP URL, старый годовой кэш не подходит.
- Service Worker обновлён до `sky-static-v15`, новая иконка включена в precache, сетевой запрос выполняется с `cache: no-cache`.
- Регистрация Service Worker теперь использует `updateViaCache: "none"` и явно вызывает `registration.update()` при запуске PWA.
- Deploy script теперь проверяет реальные HTTP Cache-Control заголовки для `/`, `/sw.js`, manifest и новой иконки; выпуск не объявляет успешным, пока заголовки не соответствуют `no-cache, must-revalidate`.
- Playwright/VDS regression тест дополнен проверками новой версии иконки, обновления service worker и политики кеширования.
- В этом выпуске исправлена именно причина обновления старых ресурсов; существующий размер кнопки 42×42 px, логика отправки и база PostgreSQL не меняются.


## 2026-12-11 — immutable HTTP cache fixed; fresh PWA release verified

- Final deployed release commit: `60919960c64a87807a1e9cffe20f7485e68fb81d`. VDS workflow run `48767013917` completed SUCCESS; deployed build `6091996`; server emitted both `STATIC_CACHE_POLICY_OK` and `DEPLOYMENT_OK https://msg.cobaltinc.ru/`.
- Root cause was confirmed from the actual Node static-file handler: every non-HTML asset, including stable public SVGs and `sw.js`, had received `Cache-Control: public, max-age=31536000, immutable`. The PWA's Cache Storage version bump alone could not invalidate the browser's one-year HTTP cache.
- New policy: immutable one-year caching is limited to fingerprinted files in `/assets/`; all stable public files and the HTML shell must revalidate with `Cache-Control: no-cache, must-revalidate`.
- The original screenshot-derived dove now uses a fresh, never-before-cached URL: `/sky-send-dove-v15.svg`. The service worker precaches it in `sky-static-v15` and uses `fetch(..., { cache: "no-cache" })`. Registration sets `updateViaCache: "none"` and calls `registration.update()` at app startup.
- Deployment script performs live HTTPS header checks for `/`, `/sw.js`, `/manifest.webmanifest`, and `/sky-send-dove-v15.svg`; run `48767013917` passed them.
- Full VDS validation run `48766294261` completed SUCCESS on the same application code: typecheck, existing/PG tests, migration checks, PWA build and all 35 combinations of 5 screens × 7 viewport widths passed, with both themes and the no-resize composer assertion.
- PostgreSQL remained intact: 28 migrations recorded, 4 accounts before and after the deployment. No import, truncate or account reset happened.
- Branch `feature/vds-node-migration` only. Main, Cloudflare production and Android APK not changed.


## 2026-12-11 — quality fix: original SKY dove rebuilt as real vector

- Пользователь сообщил, что прежняя птица отображается не полностью и выглядит некачественно. Проверен фактический текущий файл: он был SVG-контейнером, внутри которого лежала PNG всего 61×62 px; при масштабировании терялись чёткость и мелкие детали. Значит, это была не настоящая векторная иконка.
- По приложенному исходному Android-скриншоту `1000039868.jpg` сделана трассировка формы голубя: отдельный передний распахнутый wing contour, поднятое заднее крыло, раздельные перья хвоста и мягкие фирменные бело-голубые градиенты. Новый `public/sky-send-dove-v16.svg` содержит только vector `<path>` и градиенты, без вложенного PNG/JPEG, base64 и внешних зависимостей.
- Кнопка сохраняет согласованный размер 42×42 px; меняется только её знак. Существующая отправка сообщения не меняется.
- Main button uses a new stable URL `/sky-send-dove-v16.svg`; service worker cache bumped to `sky-static-v16`.
- CI now loads the SVG through Playwright as `image/svg+xml` and awaits `HTMLImageElement.decode()`; it asserts naturalWidth/naturalHeight are positive, vector paths exist, no embedded bitmap is present, and Vite copies the entire SVG to `dist`.
- VDS deployment verifies the live HTTPS response MIME type, vector path payload and stable-asset Cache-Control. This catches incomplete/incorrectly served icon files before declaring deployment success.
- New release is isolated to `feature/vds-node-migration`; no database changes, no account resets, no main merge, no Cloudflare production or APK changes.


- Final CI confirmation: run `48769594768` — SUCCESS on test commit `2c321684abc0b825d89b0d71c0446281815e1121`. Chromium awaited `HTMLImageElement.decode()` for `/sky-send-dove-v16.svg` and verified positive natural dimensions. All 35 mobile screen/width combinations passed (5 screens × 7 sizes), including light/dark theme rendering and no textarea resize handle.
- VDS deployment confirmation: run `48768840976` — SUCCESS on application commit `01d5e5ba8514f24c7affb0b5425c303a0ed3bf3d`. The deploy workflow validates live HTTPS icon MIME `image/svg+xml`, checks that the response contains vector paths and no embedded bitmap, and verifies stable cache headers.
- Final client asset is `public/sky-send-dove-v16.svg`: vector path and gradients only (no base64 image, no network dependencies). Service worker is `sky-static-v16`.
- PostgreSQL preserved: 28 migrations; 4 accounts unchanged. No account reset, no main merge, no Cloudflare production change, no APK work.


## 2026-12-11 — обновлена раскладка шапки чатов и возвращены аватары

- В шапке открытой переписки аватар собеседника остаётся слева; имя занимает всю доступную ширину; строка `SKY ID <номер>` размещается отдельной строкой и выравнивается вправо. Для группы справа показывается число участников.
- В мобильном списке чатов снова отображаются аватары контактов слева; используется существующая реальная загрузка фото по `other_avatar_updated_at` через `renderAvatarImage`, с буквенным fallback и отдельной групповой иконкой. Размер мобильных аватаров — 42px.
- Короткая строка ID больше не содержит длинное дополнение «защищённая переписка», поэтому не сжимает заголовок и остаётся выровненной вправо.
- Обновлены проверки: Playwright на 320, 360, 375, 390, 412, 430 и 760px проверяет видимость аватара в списке чатов, видимость аватара в открытой переписке, полную ширину имени и правое выравнивание SKY ID.
- Service Worker обновлён до `sky-static-v17`.
- Коммиты текущего шага: `e6d2b69` (подпись ID и числа участников), `6378acc` (аватары слева и правая сторона ID), `a3e0610` (тесты), `ea1a0a0` (кэш), `481f423` (ожидание v17).
- Только ветка `feature/vds-node-migration`; серверная логика, PostgreSQL, аккаунты, main, Cloudflare production и APK не изменялись.


- Final CI confirmation: `48770721527` — `success`; all 35 viewport/mode combinations passed, including chat-list avatar visibility, header avatar visibility, full-width contact title and right-aligned SKY ID.
- VDS deployment confirmation: `48770714270` — `success`; build `ea1a0a0` is live at `https://msg.cobaltinc.ru/`. PostgreSQL remained at 28 applied migrations and 4 accounts; no account or history data was reset.


## 2026-12-11 — список чатов и возврат SKY ID в личной переписке

- В боковом списке переписок имя контакта сделано крупнее, а SKY ID перенесён вправо в ту же строку.
- В открытой личной переписке SKY ID снова выравнивается слева непосредственно под именем собеседника.
- Обновлены мобильные проверки: строка списка, размер имени, выравнивание ID в списке и исходное положение ID в шапке личного чата.
- Service Worker обновлён до `sky-static-v18`, чтобы PWA запросила новую сборку и не оставила старые стили в кеше.
- Правка подготовлена непосредственно в ветке `feature/vds-node-migration`; без переноса чужой ветки, без изменения API, базы данных и пользовательских данных.


### Итог выкладки SKY на VDS — 11 декабря 2026

- Коммит приложения: `f1fb5e21317962d30f0d2702556fb7edbc0af4e2` — `fix(ui): restore personal chat ID position and align chat list`.
- GitHub Actions VDS deployment: run `48775085687` — SUCCESS. Серверный checkout закреплён на указанном коммите; `scripts/deploy-vds-app.sh` завершился строкой `DEPLOYMENT_OK https://msg.cobaltinc.ru/`; `STATIC_CACHE_POLICY_OK`.
- GitHub Actions VDS CI: run `48775085688` — SUCCESS. TypeScript, тесты, PostgreSQL проверки/идемпотентность, сборка PWA и мобильные проверки прошли; все 35 сочетаний ширины экрана и режима проверены.
- На VDS подтверждено: PostgreSQL migrations = 28, security triggers = 46, accounts = 4. Существующие данные сохранены; D1 snapshot не импортировался.
- OPAQUE-регистрация и вход остались включены. Service Worker обновлён до `sky-static-v18`.

## 2026-12-11 — polish навигации и списка непрочитанных

- Значок «Настройки» заменён на крупную полноразмерную шестерёнку без изменения размеров самой кнопки.
- Красный счётчик непрочитанных сообщений перенесён на нижний правый край аватара; он больше не занимает место после SKY ID.
- Панель «Общие / Группы / Боты» уменьшена примерно вдвое по высоте. Размер шрифта вкладок сохранён.
- Глобальный поиск по чатам и контактам скрывается в разделах «Звонки», «Настройки» и «Контакты»; в разделе «Чаты» остаётся доступен.
- Service Worker обновлён до `sky-static-v19`; мобильные проверки расширены для этих изменений.
- База данных, серверная авторизация, учётные записи и история переписок не менялись.



## 2026-12-11 — сворачиваемый поиск и диагностика доступности групп

- В шапке чатов поисковое поле визуально скрыто по умолчанию; справа от фирменного логотипа SKY добавлена отдельная кнопка-лупа.
- Нажатие на лупу показывает поле «Поиск по чатам и контактам»; повторное нажатие или Escape закрывает его, очищает запрос и возвращает все строки списка. При переходе из чатов в другие разделы поиск закрывается.
- Лупа и поле поиска доступны только на экране списка чатов, не показываются в открытом диалоге, контактах, звонках и настройках.
- Service Worker обновлён до `sky-static-v20`; Playwright-проверка дополнена проверкой свёрнутого/открытого состояния поиска на мобильной ширине.
- По группам найдено условие блокировки: API возвращает `groupFeaturesAvailable=true` только если доступны таблицы `conversation_groups`, `conversation_group_devices` и `conversation_group_pending_invites`. В клиенте вкладка «Группы» и кнопка создания группы выключаются при `false`; принудительное включение без схемы не выполняется.
- В `scripts/deploy-vds-app.sh` добавлена только read-only проверка этих трёх таблиц после применения миграций. Следующая VDS-выкладка покажет схему и точное количество найденных таблиц; данных, таблиц и настроек БД этот запрос не меняет.
- Пока причина на удалённом VDS не объявляется установленной: сначала требуется фактический вывод `GROUP_SCHEMA=...; required tables present=.../3`.


### Дополнительная проверка групп от имени runtime DB role — 2026-12-11

- Первая read-only проверка через системную роль PostgreSQL нашла все три групповые таблицы в схеме `public`.
- Это ещё не доказывает, что запрос приложения видит их: приложение подключается через `DATABASE_URL` и использует свой `current_schema()` / `search_path`.
- Диагностический запрос в deploy script уточнён: теперь он подключается тем же `DATABASE_URL`, что и Node-приложение, и выводит текущую схему, `search_path`, число видимых таблиц и их имена. Запрос только читает `information_schema.tables`.
- Следующий VDS run должен отличить отсутствие таблиц от несовпадения схемы/прав приложения. До получения этого результата вкладку «Группы» не включать принудительно.


### SQL-запрос группового списка — read-only probe

- Таблицы групп подтверждены как видимые роли приложения (3/3), поэтому проверяю следующий этап, который блокирует вкладку: сам SQL списка переписок с группами.
- Добавлен `scripts/diagnose-vds-group-list.mjs`: он импортирует тот же `translateD1Query`, что использует `PostgresD1Database`, проверяет тот же feature-gate и выполняет тот же expanded group-list SELECT с фиксированным sentinel UUID `00000000-0000-4000-8000-000000000000`.
- Sentinel UUID не соответствует реальному аккаунту; запрос возвращает только число строк (ожидается 0) и число столбцов, не читает и не выводит переписки, участников, сообщения или идентификаторы пользователей.
- Диагностика не меняет БД и не блокирует штатную выкладку; при SQL-ошибке логирует только SQLSTATE и безопасное сообщение.


### SQL-запрос контактов и групп — отдельные read-only пробы

- Поскольку `refreshMessenger()` ждёт одновременно `messagingApi.contacts()` и `messagingApi.conversations()`, отказ любой из них приводит к `groupConversationsAvailable=false`.
- Диагностический скрипт расширен точным SQL запроса контактов, с тем же фиксированным sentinel UUID и тем же PostgreSQL-переводчиком. Он проверяет наличие всех используемых таблиц/столбцов и корректность четырёх параметров, не читая реальные строки.
- Лог теперь отдельно показывает `CONTACT_LIST_QUERY=OK/FAILED` и `GROUP_LIST_QUERY=OK/FAILED`. Это отделит ошибку контактов от ошибки списка групп.
- Для обеих проверок используется только UUID `00000000-0000-4000-8000-000000000000`; ожидается 0 строк. Запросы read-only, не выводят личные переписки и не блокируют deployment.


### Проверка реального SQL списка переписок — 2026-12-11

- В VDS run `48779544076` от имени runtime DB role подтверждено: `GROUP_LIST_SCHEMA_FLAG=true; tables_visible=3/3`.
- Тем же `translateD1Query` и PostgreSQL adapter выполнен точный SELECT списка групп с sentinel UUID `00000000-0000-4000-8000-000000000000`: `GROUP_LIST_QUERY=OK; rows_for_sentinel=0; selected_columns=13`.
- Это доказывает, что схема видна и SQL списка групп корректно выполняется на PostgreSQL без чтения пользовательских переписок. Клиент всё ещё может выключать вкладку, если соседний запрос `/api/v1/contacts` из общего `Promise.all` завершается ошибкой.
- Добавлена отдельная read-only проверка точного SQL контактов, чтобы определить, какой из двух одновременных запросов ломает `refreshMessenger()`. Её результат ожидается в следующей VDS-выкладке.
- UI поиска с лупой остаётся опубликованным; мобильный CI run `48778626410` завершился `success`; все 35 экранов/ширин прошли. Данные PostgreSQL: 28 миграций, 4 аккаунта; без изменений пользовательских данных.


## 2026-12-11 — checkpoint: отправка сообщений в группах и профиль контакта

- Работа ведётся в ветке `fix/group-message-send-2026-12-11`, PR №16 остаётся Draft и направлен в `feature/vds-node-migration`. `main` не изменялся; выкладка на VDS не выполнялась.
- Причина блокировки отправки создателем новой группы: на исходном устройстве создателя отсутствовало локальное MLS-состояние группы, пока приглашённый участник не публиковал KeyPackage. Исправление PR №16 создаёт MLS group state после проверки серверного roster только на исходном устройстве создателя; адресованный Commit/Welcome для участника остаётся отдельной операцией.
- Unit-тесты PR №16 на предыдущем CI head прошли, включая проверки создания sendable MLS-группы до публикации KeyPackage приглашённым участником и отправки зашифрованного группового сообщения.
- Предыдущий трёхпользовательский Chromium E2E завершался до создания группы: сценарий ожидал «Запрос отправлен» прямо после поиска SKY ID, однако действующий интерфейс лишь открывал профиль, и в профиле отсутствовала кнопка добавления контакта. Это было несовпадение реального интерфейса и E2E, а также недостающая функция профиля.
- Добавлена кнопка «Добавить в контакты» в профиль. Она создаёт исходящий запрос, принимает входящий запрос и отображает состояния «Запрос отправлен» / «Принять запрос» / «В контактах»; кнопка блокируется для самого себя и при блокировке контакта. Список отношений контактов синхронизируется с состоянием профиля.
- Браузерный E2E обновлён: все три запроса на контакт создаются через реальный поиск и профиль, затем проверяются отмена, отклонение и принятие. После этого сценарий продолжает тестирование прямого MLS и группового чата, включая отправку сообщения после Welcome.
- Коммиты в этой ветке: `b248fbd6b21dc88fba80f4e34d1754b2d5ff9958` (действие в профиле), `ce2a1f28b6116fdb813ea347205eed3a2329ba8a` (стили), `74c438fa087dc1dbfd763a02c73990c12571ffae` (E2E). Новый CI run `48830593418` запущен на последнем SHA; итоговый статус ещё ожидается.
- Не считать отправку в продакшене подтверждённой до успешного browser E2E и отдельной проверки на опубликованной версии VDS.


## 2026-12-11 — checkpoint: group messaging fix deployed to VDS

- PR #16 was merged into `feature/vds-node-migration` only. Merge commit: `1551287f128111a28127140e3e2e82876aa9d187`. `main` was not changed.
- GitHub Actions VDS deployment run `48832809231` completed **SUCCESS** for that exact merge commit.
- SSH host-key fingerprint matched the provider-confirmed value before deployment. The isolated VDS checkout was pinned to the merge commit.
- PostgreSQL migration state verified on VDS: `MIGRATIONS=29`, `SECURITY_TRIGGERS=46`, `ACCOUNTS=4`. Deployment log confirms existing PostgreSQL data was preserved and no Cloudflare D1 snapshot was imported.
- Build and public HTTPS checks completed: OPAQUE authentication/registration configured, Node API health passed, `https://msg.cobaltinc.ru/` and `/health` returned successfully, static PWA cache policy verified. Deploy log: `DEPLOYMENT_OK https://msg.cobaltinc.ru/`; deployed build commit `1551287`.
- Browser E2E is **not yet green**. The latest three-user Chromium run `48832517491` reached the direct-chat pre-Welcome draft check and failed because the test expected the Send button to be disabled. The current client deliberately permits a direct-chat Send intent to be queued locally while Welcome is pending; the form handler does not queue or transmit the message until MLS is joined. The test assertion is stale and must be updated to validate this queued-intent behavior, then continue through the group-create / group-message scenario.
- No claim is made that group message delivery has been verified end-to-end on VDS. Continue from the current deployed commit, fix the stale browser assertion, rerun E2E, and deploy any subsequent code changes through the same VDS workflow.

## 2026-12-11 — checkpoint: E2E Welcome ACK retry gate

- Validation run `48833539932` on commit `a69b186` passed typecheck, unit/migration checks, PostgreSQL integration, the 29-migration / 46-trigger invariant check, and PWA build. The three-user Chromium E2E then reached the group invitation flow and failed while checking the third invitee's `waiting_for_welcome_ack` state.
- Root cause was in the E2E network barrier, not the group API: the Playwright route held only the first Welcome ACK POST. Its `groupWelcomeAckIntercepted` condition allowed subsequent ACK retries to pass, so a retry could complete the invitation and clear `pendingInvite` before the creator-side assertion. The observed roster then correctly showed the third member as `joined`, with no pending slot.
- Commit `7fbd3c7edc93a9ba09b3fd0be23b20d7ffd4f5e9` changes only `scripts/test-local-worker-auth-e2e.mjs`: all matching Welcome ACK POST retries now wait on one shared promise gate, which is released only after the creator checks the non-cancellable intermediate state.
- New validation run `48834460426` is running for that exact commit. Do not mark the E2E milestone green until this run completes and the later group send/remove/re-invite assertions pass.
- The VDS runtime is still the previously deployed application commit `1551287f128111a28127140e3e2e82876aa9d187`. This follow-up is test-only and does not change server/PWA runtime code; no additional VDS deployment was triggered by it.

## 2026-12-11 — checkpoint: Welcome ACK interception race

- Validation run `48834460426` on commit `7fbd3c7` confirmed the third invitee stayed in the correct server state `waiting_for_welcome_ack`; the roster contained all three members and the third member remained pending. The run failed because the test immediately asserted the Playwright route-handler flag after `page.waitForRequest()`.
- Network trace showed the third invitee's targeted `/mls/deliveries/{id}/ack` request had started and remained held, while `groupWelcomeAckIntercepted` was still false at the assertion. This is a Playwright event-order race: the page request event can resolve before the asynchronous route callback sets its flag.
- Commit `422df48ff8ed570023fef12408f4265ecb632cc1` adds a separate promise resolved by the route callback and awaits it after `page.waitForRequest()`. It also advances the diagnostic E2E stage label before this barrier. No application/server runtime files are changed.
- Validation run `48835199809` is running for commit `422df48`. Typecheck, PostgreSQL, migration, PWA build and mobile layout results must be checked on this exact run; the full E2E must reach group send/remove/re-invite before calling the milestone green.
- VDS remains deployed at application commit `1551287f128111a28127140e3e2e82876aa9d187`; this follow-up modifies test code only and does not trigger a VDS deployment.

## 2026-12-11 — checkpoint: release held Welcome ACK without removing route

- Validation run `48835199809` on commit `422df48` fixed the earlier request-event/route-callback race, but then failed with an unhandled Playwright error: `route.continue: Route is already handled!` at the held Welcome ACK route. The creator-side roster had reached `waiting_for_welcome_ack`, so the invitation itself remained correct.
- The next small test-only change is commit `c4b643aa6caa61fe5416e394d54fa494c61d8e0e`: after the creator verifies the pending state and receives the expected 409 for late cancellation, the ACK gate is released but the route is no longer immediately removed. This avoids an `unroute()` race with ACK requests already in flight.
- New VDS Node validation run `48835947879` is running for exact commit `c4b643a`. Its three-user E2E and subsequent mobile-layout step must both be checked before declaring this validation milestone complete.
- The application runtime remains on deployed commit `1551287f128111a28127140e3e2e82876aa9d187`. The current series of follow-ups changes only the browser E2E harness and this log; it has not changed application runtime code or triggered another VDS deployment.

## 2026-12-11 — checkpoint: install ACK barrier before reconnect

- Validation run `48835947879` on commit `c4b643a` confirmed the invitation flow and group MLS exchange progressed far enough for the third invitee to become `joined`, but the test timed out waiting for the intercepted Welcome ACK request. The server snapshot showed all three members joined and `pendingInvite: null`; no API failures or browser errors were recorded.
- Root cause: the ACK route was installed only after the third browser was brought back online, logged in again and shown its group row. The client's startup/background sync can process the targeted Welcome and ACK it during that login window, before the test installs the route. The test therefore missed the request rather than exposing an application failure.
- Commit `c3c44e32d721395dc7527d9e5fdfae029cde4d1e` moves the exact-group ACK route and request observer before `contextC.setOffline(false)` and the third account's login. The route is now in place before automatic invitation sync can start. This is a test-only change.
- New validation run `48836684832` is running for exact commit `c3c44e3`. Verify its three-user E2E and mobile layout step before closing this checkpoint.
- VDS remains deployed at application commit `1551287f128111a28127140e3e2e82876aa9d187`; no runtime code, database or production data changed in this follow-up.

## 2026-12-11 — checkpoint: context-level Welcome ACK interception

- Validation run `48836684832` on commit `c3c44e3` confirmed that third-member group creation, MLS invitation finalization and ACK all completed successfully; server roster showed three joined members, no pending invitation, and browser/API error lists were empty. The E2E nevertheless timed out waiting for the intermediate `waiting_for_welcome_ack` state.
- The trace showed the third browser's Welcome ACK POST reached HTTP 200 without being held by the page-level route matcher. This isolated the remaining problem to the Playwright interception layer rather than MLS acceptance or delivery.
- Commit `a4dd67be21f869b368c4f247336dc8a82def6eee` changes the E2E harness only: the Welcome ACK matcher is now a precise path regular expression and is registered on `contextC` before reconnection/login. This covers the full browser context and avoids relying on the page-level glob matcher.
- New validation run `48837569272` is running for exact commit `a4dd67b`. Check the three-user E2E and mobile layout step before closing this milestone.
- Deployed application remains `1551287f128111a28127140e3e2e82876aa9d187` on VDS. No application/runtime files, PostgreSQL schema or user data were modified; no new VDS deployment was triggered.

## 2026-12-11 — checkpoint: validation run 277

- Run `48837569272` is validating exact test-harness commit `a4dd67be21f869b368c4f247336dc8a82def6eee`.
- At the latest checkpoint, all preparation, TypeScript, unit/integration, D1/PostgreSQL migration, verification, idempotency and PWA build steps passed. The run is on step 20/24: three-user browser E2E for group invitations and encrypted messages. The mobile phone-width regression is the next step and has not run yet.
- This build changes only `scripts/test-local-worker-auth-e2e.mjs` plus this journal; VDS application code remains deployed at `1551287f128111a28127140e3e2e82876aa9d187`. No production database changes or `main` merge have been made.

## 2026-12-11 — checkpoint: regular expression now matches the complete URL

- Run `48836684832` on `c3c44e3` exposed that the page-level route missed an ACK. Moving it to the context and using a RegExp was the right direction, but the next run showed the request still passed because Playwright applies a RegExp matcher to the full URL, including `http://127.0.0.1:...`, while the pattern started at `/api/v1`.
- Commit `d559fa75b72bf28c3104e1b013cc95bce32e9af4` corrects the matcher to include `https?://[^/]+` before the exact conversation ACK path. This remains a test-harness-only correction.
- Validation run `48838041496` has been queued for commit `d559fa7`. The previous run `48837569272` for `a4dd67b` was still active at the time of this checkpoint; its result should be inspected separately, but it does not include this newest matcher fix.
- VDS remains at deployed application commit `1551287f128111a28127140e3e2e82876aa9d187`. No application/runtime code, production database or `main` changes are part of these test-only commits.


## 2026-12-12 — checkpoint: refresh group roster before MLS invitation setup

- Live VDS diagnostics on 2026-12-11 confirmed the service healthy, 5 accounts, 6 active devices, 2 existing groups, and 2 invitations still at `waiting_for_key_package`. The two invitation targets had active devices and visible, unclaimed KeyPackages; the creator-side query could see the packages. No application deliveries had been recorded. The diagnostic was read-only; it did not alter groups, memberships, or user data.
- Root cause in `src/client/main.ts`: after `addGroupMember()`, the client called `refreshMessenger()` and immediately ran MLS setup while `activeGroupMembersResult` still held the old roster with `pendingInvite = null`. The setup therefore skipped KeyPackage discovery. Only the `finally` block refreshed the group roster, but did not rerun setup. The background invitation queue intentionally skips the currently open group, so it could not recover this active-chat case.
- Commit `1d69ff3892fa495f69209ba7039a35b05dfbb336` refreshes the authoritative group roster before automatic MLS setup and verifies the active group state before continuing. This is a client-only code fix; no migration or data reset is included.
- GitHub Actions runs `48857360331` (VDS deploy) and `48857360332` (VDS backend/E2E validation) were triggered by this commit and were in progress when this checkpoint was written. Verify both results, especially the three-user group invite and encrypted message E2E, before calling the issue resolved.
- Change is isolated to `feature/vds-node-migration`; `main` is unchanged. The two existing VDS groups and all PostgreSQL records must remain untouched.


## 2026-12-12 — checkpoint: VDS groups still have only creator-device MLS membership

- User verified that the group Send button remains disabled both on desktop and on the phone after deployment of `1d69ff3`.
- Re-ran the existing read-only VDS diagnostics (job `150241748315`, workflow run `48856238256`). Service health is `active`; PostgreSQL schema is ready. Aggregate state: 5 accounts, 6 active devices, 2 groups, exactly 2 `conversation_group_devices` rows, 1 distinct joined account, and the original creator device is joined in both groups.
- Both pending group invitations remain at `waiting_for_key_package`; the two invite rows target the same account. That account has an active device and 40 visible, unclaimed KeyPackages. No Commit/Welcome is pending and there are zero group application deliveries. Diagnostics read only aggregate counts; no user rows, group records, or delivery records were changed.
- The previous code change `1d69ff3` fixed a stale-roster ordering issue in the add-member submit handler, but it does not add a different browser/device to an already-created MLS group. A device without a targeted MLS Welcome must not be allowed to send by merely enabling the button or generating an independent group epoch.
- VDS validation run `48857360332` failed after the group invitation/removal stages, at the later direct-chat-after-group-removal assertion (`openConversation(pageC, "SKY Local User")`). It is not a successful full end-to-end pass and must not be reported as one. The mobile layout step was skipped as a result.
- Next application milestone: add a safe, explicit same-account device rejoin path for existing group members, using a targeted KeyPackage/Commit/Welcome from a device already joined to that MLS group. Keep the two existing group UUIDs, pending invitations, encrypted state and PostgreSQL data untouched; do not unlock Send before the receiving device accepts its own Welcome.
- Branch remains `feature/vds-node-migration`; `main` is unchanged.

## 2026-12-11 — new group reproduction and PostgreSQL rate-limit migration check

- User created a separate new group; read-only VDS snapshot shows `GROUP_CONVERSATIONS=3` (previously 2). Existing groups were not deleted or recreated.
- Snapshot: `GROUP_MEMBER_DEVICE_ROWS=3`, `GROUP_INVITES_WAITING_FOR_KEY_PACKAGE=3`, `GROUP_INVITES_WAITING_FOR_WELCOME_ACK=0`, and `GROUP_APPLICATION_DELIVERIES_ALL_TIME=0`. The new group persisted, but the invitation handshake had not advanced at snapshot time.
- VDS deployment for commit `0accd290d161ca4b85f73b69d3909eb050b237a1` succeeded (workflow `48860563775`): PostgreSQL schema verification and build/launch completed.
- Active PostgreSQL catalog under both `postgres` and app role `sky_messenger` shows only the expanded migration-0030 action constraint `mls_rate_limits_new_action_check` on `public.mls_rate_limits`, allowing key-package publish/claim, delivery send/poll/ack, conversation-read, message-receipts and unread-counts.
- The `23514` log records collected by the diagnostic workflow are historical entries from the prior application state. Their text names the old `mls_rate_limits_action_check` constraint; do not treat them as post-migration failures. Diagnostic now prints error messages and schema/search-path details to make future results unambiguous.
- Diagnostic-only commits: `4cb3779` (structured multi-line logs), `4d7966a` (schema constraints), `e39e7e5` (constraint fields in filter), `35f941b` (include sanitized error message), `9ed7810` (compare postgres and app schema paths).
- Server error metadata logging commit `0accd29` was deployed to VDS; no group, account, message, or database rows were modified by diagnostics.
- Next: require a fresh browser reload and one open/revisit of the new group after deployment; then inspect only the post-deploy request window. Do not unlock group send manually or create another MLS epoch without accepted Welcome.

## 2026-12-11 — post-reload group diagnosis and visible composer reason

- User performed a hard refresh and reports group Send remains disabled.
- Re-ran read-only VDS diagnostics after the refresh (run `48862185634`, job `150255798536`). VDS health is healthy, `sky-messenger` is active, and PostgreSQL has all 30 migrations including `0030_mls_rate_limit_buckets.sql`.
- Fresh aggregate state remains `GROUP_CONVERSATIONS=3`, `GROUP_MEMBER_DEVICE_ROWS=3`, `GROUP_INVITES_WAITING_FOR_KEY_PACKAGE=3`, `GROUP_INVITES_WAITING_FOR_WELCOME_ACK=0`, `GROUP_APPLICATION_DELIVERIES_ALL_TIME=0`, with 60 unclaimed active KeyPackages. All three creator devices remain active and joined.
- The diagnostic now checks only API failures from the last 10 minutes; none were present. The old PostgreSQL 23514 messages were historical entries from before migration 0030 and are not recurring after restart.
- Code review confirms group membership is device-scoped: a group can be initialized/invited only by the exact original creator device. A sibling device of the same creator account has no self-device Welcome/rejoin path; it fails closed rather than creating a competing MLS epoch.
- UI commit `e182d02388c7d0efe3def77cd69b1421d7de87e8` adds a Russian explanation directly below the group composer after opening an unjoined group. It distinguishes the original creator device, a sibling device of the creator account, and a pending invitee. This is diagnostic UX only; it does not unlock unsafe sending.
- Validation/deployment workflows for `e182d023` were started: CI run `48862391412`; VDS schema/build deployment run `48862391408`. Await their final results before claiming deployed.
- Next: use the visible composer reason to determine whether this session is the original creator device. If it is a sibling device, implement a targeted same-account MLS Welcome/rejoin flow; never bypass Welcome or create a fresh epoch on the sibling device.

## 2026-12-11 — visible group composer diagnostic deployed

- Commit `36c7f2626025745187678a4d459926ccfb9b2afd` moved `#mls-message-status` outside the hidden composer form. The message remains visible even when the input and Send button are hidden.
- The commit includes the TypeScript narrowing fix from `61fb076`; CI run `48862892499` has passed TypeScript, PostgreSQL conversion/migration tests, MLS rate-limit checks, D1 import/idempotency checks and PWA build. The three-user Chromium E2E step is still running; mobile layout step remains pending.
- A follow-up deployment workflow initially failed only because the GitHub-hosted runner's optional Microsoft apt feed returned HTTP 403. Commit `53c83f53365bb9e0668fdc126a63b0f43bc18561` disables that optional feed on the ephemeral runner only.
- VDS deployment run `48863064317` completed successfully for `53c83f53`: SSH host identity verified, all 30 PostgreSQL migrations verified, and latest app build/launch succeeded. No user database rows, conversations or messages were reset.
- Next: user hard-refreshes and reads the visible status below the conversation composer. Use that result to distinguish original creator device from sibling creator device or pending invitee. Sending remains locked until the exact device has safe MLS membership.


## 2026-12-12 — checkpoint: Telegram group model vs SKY end-to-end MLS

- Reference checked: Telegram documents server-client/server-server encryption for ordinary Cloud Chats, including groups. Its end-to-end encrypted Secret Chats are separate and device-specific. Copying that group model literally would let the SKY server process plaintext after decryption; this is not being silently substituted for SKY's MLS protection.
- Current branch head before this checkpoint: `0ba73fa20f4adc122bb077bcc9af37cbbec7f3a9`. Latest validation run `48935888515` failed in the later direct-chat-after-group-removal check. Earlier in the same run, a normal three-account group invitation completed the targeted Welcome/ACK flow and clients exchanged encrypted group messages in both directions. The failure is not proof that the ordinary cross-account group MLS handshake failed.
- Confirmed architectural blocker for same-account multi-device groups:
  - `migrations/0015_group_mls_device_membership.sql` defines `conversation_group_devices` with `PRIMARY KEY (conversation_uuid, account_uuid)`, so one account cannot hold two separate MLS device leaves in one group.
  - The same migration rejects a pending group invite for an account already represented in `conversation_group_devices`.
  - `migrations/0004_mls_transport.sql` has `CHECK (recipient_uuid IS NULL OR recipient_uuid <> sender_uuid)`, which prevents a creator device from issuing a targeted Welcome to a sibling device under the same account. The claim path and package listing also exclude the requester's own account.
- This must be solved as a device-scoped MLS membership flow: distinct active device KeyPackage, one-time claim bound to the sender device, Commit to the existing epoch, Welcome addressed to the exact sibling device, ACK, and a separate joined device record. Send must remain locked until that device accepts its Welcome.
- A safe implementation requires coordinated schema + transport + roster/client changes and regression coverage. Merely enabling the composer, sharing one MLS leaf/ratchet across devices, or switching to Telegram's server-readable group model would either bypass MLS membership or change SKY's security promise.
- Runtime/VDS status is unchanged by this investigation: VDS remains on application commit `c2008a2f7ba5bd141833b4487582648037a3d976`; the last confirmed deployment run was `48869161065` (success). No production data was modified, no group was reset, and `main` was not changed.
- Next implementation milestone: design and add a backward-compatible PostgreSQL/SQLite migration for per-device group membership and self-device Welcome delivery, then adapt invitation claiming/finalization and E2E tests before deploying.

## 2026-12-12 — active delivery: per-device MLS group membership and VDS test loop

- Owner instruction for this work session: stop repeating broad diagnostics; make one concrete fix, save it to GitHub, deploy the exact code to the test VDS, and let the owner verify the browser result. The durable rule is recorded in `docs/DELIVERY_STANDARD.md` §5.1; the active 23-stage checkpoint is recorded in `docs/ROADMAP.md`.
- Active user-visible defect: a second active device of an account that already belongs to a group has no separate MLS leaf and must not send until it accepts its own Welcome. The fix must preserve E2E and the existing groups/history.
- Active implementation PR: [#17 — device-scoped MLS group membership](https://github.com/cobaltdaniil-byte/sky-messenger/pull/17), source branch `feature/mls-device-membership`, target/deployment branch `feature/vds-node-migration`. `main` remains untouched.
- Implemented in this PR: migration `0031_mls_device_scoped_group_membership.sql`; separate per-device membership rows; signed same-account device-join request; targeted sibling-device Welcome delivery; server-side membership only after the exact target device ACK; client automatic KeyPackage publication/Welcome acceptance and send lock until joined state; deterministic removal target device selection.
- Legacy preservation: migration copies pre-existing group membership and pending-invite rows, then backfills legacy sender-device and claimed-KeyPackage device attribution from the old group membership and Commit exclusion. No group, history, account or PostgreSQL row was manually reset or deleted by this work.
- Concrete defects fixed during the migration work:
  - `266221b4826089aa032e142356c5a5bb193d55b5`: align the in-memory Commit-exclusion test with the real device inequality in SQL.
  - `4bbf8f33d9f32fd9c174cbe449fadc0f6f17d757`: preserve the legacy excluded target device in the pre-0031 migration fixture.
  - `c0ed2b9c2c14083ece5db54e3ca9ef6c85795923`: drop/recreate the group-device accepted-Welcome trigger around the pending-invite table rebuild.
  - CI #322 then exposed the next old cross-table references: `mls_group_member_removal_coordinators_require_valid_claim`, its one-Commit guard, and the device-revocation epoch-conflict guard. `d618a0a9b2f08bb2ecc055a21248afbf0e1ff855` now drops these before the two table rebuilds and restores their original SQL after both tables are rebuilt.
  - `70c6b5cd4d6666415fceab391d8700cdcee7ed43` adds a migration assertion that all seven group-epoch guards are present again after migration 0031.
  - `921c7eb576ee50b9c695d2f22d4319ebcf73870b` aligns the client's deterministic removal anchor with the server coordinator.
- Validation facts, not a release claim: CI #322 on the earlier migration-trigger ordering passed TypeScript and 313/313 Node tests, then failed only in the SQLite migration script because the removal-coordinator trigger still referenced the table being rebuilt. The follow-up fix is on the newer head; CI #326 was started for `70c6b5c` and must be checked once for the migration result. Do not call the branch/VDS ready based on #322.
- VDS deployment path is confirmed in `.github/workflows/vps-apply-postgres-schema.yml`: it verifies the saved SSH host fingerprint, uses repository SSH secrets without printing them, applies idempotent PostgreSQL migrations, and calls `scripts/deploy-vds-app.sh` for the HTTPS app. This workflow deploys a push to `feature/vds-node-migration`; PR #17 is the isolated source for that target.
- **Deployment status at this checkpoint:** the new MLS device-membership code has not yet been confirmed on VDS. No claim is made that the browser behavior is fixed. Before the schema apply, the deployment path must create/verify a protected PostgreSQL backup; after deployment, record the exact deploy run, application SHA, migration count, `/health`, `/api/v1/status`, and HTTPS browser URL.
- Next action: check the latest focused migration CI once; if the migration step passes, add/verify the pre-migration backup in the VDS deployment workflow, then merge PR #17 into `feature/vds-node-migration` only. Let that push deploy to `https://msg.cobaltinc.ru/`, verify the deployed SHA/HTTPS health, and hand the owner the browser test. Do not merge `main`, change Cloudflare production, reset any accounts/groups/history, or build an APK.

## 2026-12-12 — PostgreSQL migration converter fix for device-scoped MLS membership

- CI run `48945438214` (#336) passed TypeScript, all 313 Node/PostgreSQL tests, SQLite/D1 migration checks, and Chromium setup. PostgreSQL then applied migrations 0001–0030 and stopped on migration 0031. The exact error was PostgreSQL syntax error at the first unqualified SQLite statement `DROP TRIGGER IF EXISTS <name>;`.
- Root cause: `server/postgres-sql.ts` translated only the three legacy admin-sync trigger drops. SQLite accepts an unqualified trigger drop; PostgreSQL requires `DROP TRIGGER IF EXISTS <name> ON <table>`. Migration 0031 now rebuilds multiple cross-table protections, so the narrow converter special case was insufficient.
- Fix `6501ef667146fc25a763f0828609c0913d48e0f3`: converter now pre-collects trigger-name → table mappings from the complete migration before processing statements, then emits table-qualified PostgreSQL DROP TRIGGER for every mapped trigger. The three legacy admin-sync trigger mappings remain as explicit fallback for drops whose creation is in an earlier migration. Unknown mappings fail closed with a clear error instead of sending invalid SQL to PostgreSQL.
- Fix `92d5defd45f91d134315ee7f29accb32bcd9070a`: removed the duplicated group-admin trigger drop and duplicate trailing `conversation_group_admins_require_joined_non_owner` recreation from migration 0031. Exactly one restoration remains after the device-membership table is rebuilt.
- Regression tests `94780241f2a55fe69d598493cd77663760977eb9`: added a drop-before-create test proving the converter finds the table later in the same migration; all-migration conversion now rejects any unqualified PostgreSQL trigger drop.
- The previous CI result is a real PostgreSQL integration test result, not a generic failure: 0001–0030 applied in the isolated CI database and 0031 failed before commit. The live VDS has not been changed by that CI run. The SSH deployment workflow now takes and verifies a protected PostgreSQL backup before DDL.
- Next: deliver PR #17 only to `feature/vds-node-migration`; let the VDS deployment create the backup and apply 0031; then verify the exact deployed application SHA and open `https://msg.cobaltinc.ru/` for the owner to test the second-device group send/receive path. Do not merge to `main`, reset groups, or build APK.

## 12 декабря 2026 — изолированная проверка TURN UDP/TCP

- Получен повторный пользовательский отчёт по звонку: TURN/TCP ICE 701, текст Chromium `Address not associated with the desired network interface`, ICE connection перешёл в `disconnected`. Это подтверждает локальный отказ TCP-маршрута браузера, но само по себе не доказывает, что UDP также не работает.
- Ранее внешний тест с GitHub runner на VDS подтвердил аутентифицированные TURN Allocate/Relay по UDP и TCP. Это подтверждает доступность сервера извне VDS, но не конкретной сети Samsung/браузера.
- В `src/client/calls.ts` отдельная TURN-диагностика переделана на две последовательные проверки с изолированными URL: сначала только `transport=udp`, затем только `transport=tcp`. Отчёт теперь показывает независимые статусы `UDP: ...; TCP: ...`; ICE 701 подписывается на конкретный транспорт. E2EE/DTLS-SRTP и ICE-настройки основного звонка не ослаблялись.
- Коммиты: `a5a11770d8383b2213c958d2b6d9671071bf326e` (раздельные проверки), `88ca616c6f8bb3f7d209e64b6490b4b2d8c26807` (TypeScript guard; опубликованная сборка), `5cba4ef635aa6911015997df733c71ffe85565e4` (обновление текстовой проверки), `93c99da52519c140a79a5b283aed055541709e3c` (проверка обоих transport URL).
- VDS run `48974490982` завершился успешно: приложение собрано и запущено на `https://msg.cobaltinc.ru/`, build commit `88ca616`; PostgreSQL данные сохранены, импорт D1 не выполнялся. Внешний аутентифицированный TURN relay test прошёл для UDP и TCP.
- VDS Node CI run `48974954909`: TypeScript прошёл; `npm test` завершился успешно (340/340); проверки D1/миграций, Chromium и PWA build прошли. На момент записи трёхпользовательский браузерный E2E ещё выполнялся.
- Реальный звонок Samsung ↔ ПК не подтверждён как рабочий. Следующий шаг — после обновления клиента получить новый отчёт, в котором отдельно видны итог UDP и итог TCP; после этого решать, какой транспорт оставить основным/резервным. Не менять `main` и не собирать APK на этом этапе.

### Дополнение к CI run 436 — отдельная ошибка PWA/MLS E2E

- Run `48974954909`: TypeScript, `npm test` (340/340), SQLite/D1 migration checks, PostgreSQL migration/invariant checks и PWA build прошли.
- Шаг `Run three-user browser E2E for group invites and encrypted messages` завершился ошибкой в `scripts/test-local-worker-auth-e2e.mjs`: сообщение, поставленное в очередь до открытия чата, не появилось за 30 секунд после тестового Commit/Welcome.
- Диагностика этого прогона: UI продолжал показывать «Ожидаем защищённое подключение собеседника…», поле сообщения оставалось заблокированным, `currentConversationId=null`; HTTP запросы MLS deliveries вернули 200, KeyPackage запросы — 200/201; ошибок JavaScript на странице не было.
- Это отдельная PWA/MLS очередь/handshake проблема, не связанная с изменённым файлом звонков `src/client/calls.ts`. Не считать полный CI зелёным и не прятать этот E2E failure. Вернуться к нему в рамках отдельной работы по MLS/PWA messaging.

## 12 декабря 2026 — TURN-диагностика больше не обрывается вместе со звонком

- Пользователь сообщил, что после предыдущего обновления по-прежнему видит только запуск отдельной проверки («сначала UDP, затем TCP»), после чего ICE остаётся `disconnected` и звонок завершается; отдельные итоговые строки UDP/TCP не успевает получить.
- В `src/client/calls.ts` исправлен жизненный цикл диагностической проверки: если медиазвонок завершается, пока отдельный TURN probe активен, probe отсоединяется от завершившегося звонка и продолжает работу. Окно диагностики остаётся открытым, итоговые результаты UDP и TCP добавляются в тот же отчёт. При старте следующего звонка незавершённый старый probe отменяется, чтобы исключить смешение диагностических сессий.
- Добавлено событие в диагностику: «Медиазвонок завершён; диагностическая проверка UDP/TCP продолжает работу и сохранит оба результата в этом отчёте».
- Коммиты: `0a6864a84669610aa6f99ba6236201310b692d8d` (сохранение probe после завершения звонка), `96750bbe29398178181c08df33b1dd36a5172872` (сообщение пользователю в журнале диагностики), `004bdaa76c9b86ca928c36910e9c3c72affac8cb` (регрессионные проверки жизненного цикла).
- GitHub Actions VDS deployment run `48976032323` завершился успешно: сборка и запуск на VDS, внешний аутентифицированный TURN relay test UDP/TCP — успешно. Деплой включает build commit `96750bb`; PostgreSQL данные сохранены, импорт D1 не выполнялся.
- VDS Node CI run `48976043413`: TypeScript, unit tests (включая регрессионные assertions) и проверки PostgreSQL/D1/миграций/PWA build прошли; трёхпользовательский браузерный MLS E2E ещё выполнялся на момент записи.
- Звонок Samsung ↔ ПК по-прежнему не подтверждён как рабочий. Не менять `main`, не ослаблять E2EE и не собирать APK до подтверждения реального звонка.

## 12 декабря 2026 — новый TURN fallback UDP/443 для проблемных мобильных сетей

- Получен полный отчёт со второго устройства (ответивший): SDP и удалённый аудиотрек приняты браузером, но ICE завершился disconnected; на телефоне не получен relay ни по UDP, ни по TCP. TCP вызвал Chromium ICE 701 Address not associated with the desired network interface для turn:194.147.114.241:3478?transport=tcp. Это не ошибка пароля TURN; оба транспорта на этом устройстве остались без relay-кандидата.
- Подтверждено, что на сервере UDP/TCP 3478 проходят внешнюю аутентифицированную Allocate/Relay-проверку, но такой тест не гарантирует проходимость из мобильной сети.
- Добавлен отдельный UDP-only coturn listener на UDP/443 с отдельным диапазоном relay-портов 49201–49300. HTTPS сайта продолжает занимать TCP/443; обычные TURN endpoints UDP/TCP 3478 сохранены. Новый адрес turn:194.147.114.241:443?transport=udp по умолчанию не публикуется.
- VDS deployment выполняет локальную аутентифицированную relay/echo-проверку трёх маршрутов (UDP/3478, TCP/3478, UDP/443). Внешний GitHub runner должен независимо проверить те же три маршрута; только после внешнего UDP/443 success workflow устанавливает TURN_UDP443_ENABLED=1 и перезапускает приложение. Ошибка проверки не приводит к публикации непроверенного адреса.
- Диагностика клиента теперь показывает порт отдельно: например UDP (443): ...; TCP (3478): ..., а события конкретного ICE probe подписываются транспортом и портом.
- Основные коммиты: cf155bb (опциональный URL UDP/443), f4c23bc (тест gate), 9fc0f42 (env gate на API), 497a992/4e2105c (второй coturn listener и проверка service readiness), 3e11b21/5bfb10f/df409cc (локальная/внешняя relay-проверки), 6e4e287/766ed68/09f2255 (маркировка портов и regression test), c71de96/e8152e7/133f4c7 (внешний verification workflow и исправления его SSH shell).
- VDS run 48980188616 завершился success на build commit 4e2105c; логи подтвердили TURN_UDP443_LISTENER_READY, TURN_UDP_443_ALLOCATION_AND_RELAY_OK и TURN_AUTHENTICATED_RELAY_TEST=passed. Это локальная проверка на VDS, не внешнее подтверждение; тот деплой оставил feature flag выключенным.
- Новый deploy run 48980263842 на commit 13050fa и внешний verification run 48980306553 на 133f4c7 ожидали завершения/запуска на момент записи. Внешний пробный запуск 48980037336 ранее завершился ошибкой удалённой shell-цитаты до проверки UDP/443; это исправлено экранированием удалённого цикла в коммите 133f4c7. Самый ранний внешний probe 48979696417 прошёл UDP/TCP 3478, но UDP/443 завершился тайм-аутом до исправления проверки готовности listener; пока не считать UDP/443 доступным извне.
- VDS Node CI run 48980116868: TypeScript, unit tests, PostgreSQL/D1 migration checks и PWA build прошли; трёхпользовательский browser E2E для группового MLS и mobile layout tests ещё не завершились на момент записи.
- Реальный звонок Samsung ↔ ПК не подтверждён как исправленный. Не включать UDP/443 до внешней проверки, не менять main, не ослаблять E2EE и не собирать APK.

## 12 декабря 2026 — TURN UDP/443 полностью проверен извне и включён в ICE-настройки

- Устранены две технические ошибки проверочного контура: внешняя relay-проверка имела лишние строки цепочки .split() (Node SyntaxError до реального теста), а deploy readiness проверял UDP-сокет слишком рано/ненадёжно. Скрипт проверки исправлен в adc3bd11c497c309c281a87d90e784b188c93859; служба turnserver теперь явно создаётся как системная учётная запись (коммит 8cbe83fe55653fe71f2eff3c3e0a01c069693712), готовность отдельного UDP/443 listener проверяется через systemd (коммит dc794ecfbd42eef252fa0e17b897f057872bf6b0).
- VDS deployment run 48980818547 завершился success на build commit dc794ec. Лог подтвердил TURN_UDP443_LISTENER_READY, локальный TURN_UDP_443_ALLOCATION_AND_RELAY_OK, TURN_AUTHENTICATED_RELAY_TEST=passed и DEPLOYMENT_OK https://msg.cobaltinc.ru/.
- Ключевой внешний run 48980639639 завершился success. GitHub runner вне VDS подтвердил аутентифицированный Allocate/Relay + echo для TURN_UDP_3478_EXTERNAL_AUTHENTICATED_RELAY_OK, TURN_TCP_3478_EXTERNAL_AUTHENTICATED_RELAY_OK и TURN_UDP_443_EXTERNAL_AUTHENTICATED_RELAY_OK. Затем удалённый enable-step успешно установил TURN_UDP443_ENABLED=1, перезапустил sky-messenger и прочитал /health, проверив turnUdp443Configured === true; лог: TURN_UDP_443_ADVERTISING_ENABLED.
- Следовательно, адрес turn:194.147.114.241:443?transport=udp теперь включён и выдаётся клиентам как первый TURN UDP маршрут. HTTPS веб-сайта остаётся на TCP/443; обычные TURN UDP/TCP 3478 сохранены. Выделенный UDP relay range 49201–49300.
- Диагностический клиент формирует раздельный итог с портами, например UDP (443): ...; TCP (3478): ..., чтобы следующий отчёт показал именно fallback-порт.
- Предыдущий клиентский CI run 48980116868 прошёл TypeScript, unit tests (340/340), PostgreSQL/D1 migration checks и PWA build, но завершился ошибкой отдельного 3-user Chromium PWA E2E при открытии вновь принятого direct conversation на аккаунте A (API failures: none). Это не TURN-тест и не объявляется исправленным.
- Остаётся обязательная реальная проверка владельцем: аудио/видео между Samsung и ПК. Успех серверного Allocate/Relay и выдача TURN URL не доказывают, что ICE в конкретной сети телефона установится. Не менять main, не ослаблять E2EE и не собирать APK.


## 12 декабря 2026 — фоновое подключение нового устройства в личных чатах

- Ветка: `feature/vds-node-migration`; перед этим исправлен контроль PostgreSQL-схемы для миграции 0032 (32 миграции, 54 триггера, 26 обязательных таблиц).
- VDS run `49010582285` подтвердил применение 32 PostgreSQL-миграций, 54 защитных триггеров и сохранение 5 существующих аккаунтов. До изменения схемы создана проверенная резервная копия `pre-migration-20261212T183253Z-09677f5.dump`; импорт D1 и сброс пользовательских данных не выполнялись.
- Найдена причина зависания повторного подключения личного чата: уже подключённый браузер обрабатывал новый same-account KeyPackage только если тот же личный чат был открыт. Фоновая синхронизация не запускала Commit + Welcome для неактивного личного чата.
- Добавлена фоновая обработка прямого MLS-переподключения: старое устройство сначала обязано иметь локальное состояние этой беседы, затем выбирает только KeyPackage другого устройства того же аккаунта и использует существующие сериализацию MLS, ledger и durable outbox. При отсутствии локального состояния новый epoch не создаётся; отправка остаётся закрытой.
- Добавлены проверки выбора только sibling-device KeyPackage и отказа при отсутствии локального MLS-состояния. Полный E2E и Android APK ещё не подтверждены; этот checkpoint не является заявлением о готовой отправке сообщений.

- Уточнение по E2E run `49011848492`: сценарий дошёл до локальной очереди раннего сообщения, но падал из-за устаревшей текстовой проверки статуса (ожидалась старая фраза). В диагностике нет API-ошибок и ошибок браузера; проверка синхронизирована с актуальным текстом интерфейса. Полный сценарий доставки после Welcome ещё должен пройти.

- TypeScript сразу поймал неверный источник типа нового helper; импорт исправлен на экспортирующий `mls-transport-api.ts`. Android APK не считается успешным до повторного typecheck и полной сборки.

- По результату run `49012587723`: сценарий личного чата прошёл начальное создание защищённой переписки и успешный обмен, затем остановился на тесте имитации потери сети. Клиент показывал `ОШИБКА MLS_DELIVERY_RETRY`, а E2E ожидал другую формулировку. Обнаружен также настоящий дефект статуса: после успешного outbox retry код не снимал временную ошибку, потому что искал только статус `Сообщение сохранено`. Добавлен общий проверяемый предикат, который после положительной повторной доставки очищает и `MLS_DELIVERY_RETRY`, но не маскирует постоянный отказ сервера.


## 12 декабря 2026 — APK build verified; isolate the next installable test package

- APK workflow run `49013330899` completed successfully on commit `cf502f9`: client typecheck/tests, VDS OPAQUE public-key pin retrieval, production Vite build, local Capacitor asset packaging, Gradle `assembleDebug`, checksum and artifact upload all passed.
- Built APK SHA-256: `86d3d6cc0534b00a2119c4936de447505e697c5899c974a304f19e99d98a2e42`; artifact ID `16633870723`; this artifact used debug package suffix `.icetest2`.
- Compared signing certificates against previous APK artifact `16628544850`: the two debug certificates differ. Android will not update one `.icetest2` install with the other, so do not ask the owner to overwrite/uninstall the existing test app or clear WebView/Keystore data.
- The next APK test build receives a fresh isolated package suffix `.icetest3` and launcher label `SKY MESSENGER TEST`. It can install side-by-side with the previous test and production app. The separate package has separate app-local IndexedDB/Keystore namespace; user should log in normally as an additional device for MLS device-join testing.

## 15 декабря 2026 — актуализация 23-этапного плана под нативный Android

- По прямому согласованию владельца переработан блок V в `docs/ROADMAP.md`: этапы 18–22 теперь посвящены нативной архитектуре, OPAQUE/защищённому хранению, MLS runtime/доставке, полноценным личным и групповым чатам и полной Android-приёмке.
- Этап 23 теперь единственный этап финальной APK-сборки и контролируемого выпуска. До его начала финальный APK не собирать и не распространять.
- Зафиксирована рабочая Web-версия как неприкосновенная контрольная точка: её код, ПК-версию, сервер, VDS, базы, DNS и production не менять. Cloudflare не использовать.
- Целевая ветка остаётся `native/android-kotlin-foundation-2026-12-14`; никакого merge или переноса кода из ветки со скрытым WebView.
- Критерии этапов требуют реальной interoperability и физической Android-приёмки; зелёная компиляция сама по себе не закрывает функциональность.
- Коммит ROADMAP: `134add6d013773a7a5be4f828b0769df1018aa4c`; файл повторно прочитан, подтверждены новый блок V и правило APK только на этапе 23.
- Следующий рабочий шаг: этап 18 — сверить package/signing/data compatibility установленной рабочей версии с нативным Android foundation и документировать доказательства; не собирать APK и не менять инфраструктуру.

## 15 декабря 2026 — этап 18: проверка native build и границы доказательств

- Проверен GitHub Actions run `49478992558` на native foundation HEAD `5eafd02e02fe70e657bbecb2e93af22dc452ba7b`: итог SUCCESS.
- Успешные шаги: JDK 21, Android SDK 37/NDK, Rust toolchain, Rust OPAQUE core tests, сборка arm64 JNI, read-only получение pinned OPAQUE server public key с VDS, проверка отсутствия Capacitor/WebView, Android envelope compatibility unit tests и Gradle compile.
- Этот workflow подтверждает компиляцию нативного foundation и unit checks, но не подтверждает реальную OPAQUE регистрацию/вход, MLS interoperability, работу чатов или возможность обновить установленное приложение без потери данных.
- Проверены доступные Actions artifacts: release APK артефакты относятся к другим веткам (например, run `49351043275` на `diagnostics/android-deep-logs-2026-12-14`), а native alpha артефакты относятся к старой ветке со скрытым WebView. Они не доказывают package/signing identity текущей установленной пользователем версии для этой нативной ветки.
- Release list пуст; не найден подтверждённый официальный release APK для native foundation. Не скачивать/не устанавливать сторонний по ветке APK и не менять applicationId/signing.
- Этап 18 остаётся В РАБОТЕ: требуется установить точную package identity, versionCode, сертификат подписи и формат/расположение данных фактически установленной версии, чтобы гарантировать in-place update. До этого APK не собирать и не устанавливать.
- Web-версия, сервер, VDS, базы, DNS и production не изменялись. Cloudflare не использовался.


## 15 декабря 2026 — уточнение backend-контракта нативного Android

- По прямому указанию владельца зафиксировано: Android-клиент должен работать с уже существующей базой данных на собственном VDS проекта; отдельную базу не создавать, данные не переносить и не сбрасывать, Cloudflare не использовать.
- Доступ Android-клиента к данным должен идти через существующие серверные API/контракты VDS, а не напрямую из APK к PostgreSQL; DB credentials не вшивать в приложение.
- Разрешена реализация и проверка Android-клиентской интеграции с действующими API и данными. Изменения серверного кода/API, схемы/миграций БД, VDS, DNS и production по-прежнему требуют отдельного прямого поручения.
- Обновлён приоритетный раздел 3 в `AGENTS.md`. Коммит правил: `ba917b35b15e589f8030c2b6fa2943a05ec3aaf2`; после записи повторно прочитаны файл и HEAD выбранной ветки — SHA совпадает.
- Установленный APK не заменять: артефакты из других веток не доказывают совместимость подписи. Package/signing/data compatibility остаётся обязательным gate до любой установки; аккаунт, данные, Keystore и MLS state не трогать.
- Текущий статус: этап 18 из 23. Следующий шаг — инвентаризировать существующие VDS API-контракты и сопоставить их с Kotlin-клиентом, не меняя сервер и базу.


## 15 декабря 2026 — этап 18: нативный read-only доступ к данным VDS

- По действующим исходникам проверены контракты текущего сервера: `GET /api/v1/contacts`, `GET /api/v1/conversations`, `GET /api/v1/conversations/{conversationId}/messages?before={timestamp}&limit={n}`. Все требуют существующую HttpOnly session cookie; список переписок возвращает direct/group метаданные, а история — непрозрачный `envelope_json`. GET истории также выставляет receipt delivered согласно серверному контракту.
- Нативный `SkyNativeAuthRepository` уже выполняет OPAQUE login и сохраняет cookie в зашифрованном Android Keystore-backed `SkySessionStore`; этот механизм повторно используется без изменения auth API и серверной стороны.
- Добавлен `SkyNativeMessagingRepository.kt`: только GET-запросы к действующему VDS API для контактов, списка бесед и страниц зашифрованной истории; ограничены пути, UUID, page size и размер ответа; сессия берётся из существующего защищённого хранилища. Envelope сохраняется как opaque ciphertext JSON, расшифровка/MLS не имитируется. Ни прямого подключения к PostgreSQL, ни DB credentials в APK нет.
- Коммит реализации: `576f1b21f437289d5cd48e7f8c0f6a83e1a91296`. Требуется дождаться native Android CI и проверить compile result. UI и отправка сообщений пока не подключены; production/VDS/server/database не менялись.

- Дополнительно подтверждён серверный слой VDS по `server/index.ts` и `server/postgres-d1-adapter.ts`: обязательный `DATABASE_URL`, PostgreSQL Pool и `PostgresD1Database`; status маркирует `vds-postgresql`. В `docs/NATIVE_ANDROID_MIGRATION.md` добавлена карта существующих HTTP-контрактов и чёткое различие legacy envelope history и отдельного MLS binary transport с Ed25519 device proof. Коммит документа: `7f6406bd5dbb644e91928b87fadbd6c231d6d76f`.
- Native Android CI для Kotlin messaging adapter: run `49511484751` был запущен на кодовом коммите `576f1b21f437289d5cd48e7f8c0f6a83e1a91296`; на момент этой записи job ещё устанавливал Android SDK, итог компиляции не подтверждён. Не объявлять код прошедшим compile до завершения run.


## 15 декабря 2026 — этап 19: нативная регистрация устройства и MLS transport foundation

- Добавлено зашифрованное локальное хранилище device UUID + opaque AndroidKeyStore handle: `a468a02e9b4424b523afdad287b294a6b71f58fa`. Потерянная запись при оставшемся Keystore alias обрабатывается fail-closed; новая личность автоматически не создаётся (`8fcd87a0f7a47b2e5ddd78d138cd3cbe6e201a34`, `2fc74c2a13536496616a57d07f655e5029471fce`).
- Добавлена нативная регистрация устройства через действующие VDS endpoints `POST /api/v1/devices/challenge` и `POST /api/v1/devices/register`, с Ed25519 подписью AndroidKeyStore и привязкой существующей session cookie: `be0ee65e67a6e3520619361f2c946f55e7c30bc5`. Канонические proof payloads вынесены и покрыты unit tests (`c51119871fc510f27df1d8b11fbc273ae42aae7c`, `39eaf22d93aa58713bd05eecb421db130d22915d`, `ae7b21b42ac7426d32472f9d8d2abea662c728d4`).
- Добавлен device-signed native MLS transport: отправка бинарных delivery packets, polling очереди и acknowledgement; SHA-256 payload verification, идемпотентность и routing metadata: `f821721d9ac89ae91939260092aab8138af0a207`. Исправлены multiline request binding, key-package binding для commit exclusion и лимит ответа: `c7f5a3272fb1824ff55b35b64b1ea4dc077ea02d`, `3a1f9a872031a7d8061b197a61b764a71d9237a7`, `3f6310905bfbc1511b58ff8dd63c6ba48ac8a61e`.
- Уточнено, что существующий GET history endpoint отмечает доставку как side effect; это не чисто read-only запрос: `122db7bad53791a12833f72d9210fe7b867ebb90`.
- В соответствии с запретом владельца удалена автоматическая очистка/удаление device signing key при ошибке генерации; публичный delete API из AndroidKeyStore adapter убран. Ключи не удалять автоматически и не ротировать при ошибке: `5974f0f0682b7e1a03a5a02c0728cead942e4005`.
- Создан `docs/NATIVE_MLS_ENGINE_DESIGN.md` с планом OpenMLS 0.9.0, текущего SKY ciphersuite 0x0001, AndroidKeyStore signer callback, SQLCipher-backed durable storage и обязательных ts-mls interoperability gates: `91c758988e2c254b3f7787a2a55a9921810c225f`. Это design only; native RFC 9420 engine ещё не подключён.
- CI run `49513000241` успешно прошёл Rust OPAQUE/JNI build, VDS OPAQUE pin read-only, Gradle setup и no-WebView/Capacitor checks, но был отменён во время Gradle unit tests/assembleDebug новым коммитом. Повторный run `49513404622` запущен на коде с запретом удаления ключей; итог Kotlin compile/unit tests пока не подтверждён.
- Никакой APK не устанавливался и не распространялся. Release signing/package compatibility по-прежнему не доказаны. Сервер, PostgreSQL, VDS, DNS, production и Web/PWA не менялись.
- Текущий статус: этап 18 из 23 остаётся открытым из-за package/signing compatibility gate; этап 19 частично реализован. Следующий шаг — дождаться CI и завершить KeyPackage publish/claim transport, затем начать OpenMLS engine/interoperability.


## 15 декабря 2026 — исправление native Android unit test

- Проверены логи GitHub Actions run `49513404622` (job `152433909261`, commit сборки `5974f0f0682b7e1a03a5a02c0728cead942e4005`). Rust OPAQUE/JNI build, чтение pinned OPAQUE public key с VDS в read-only режиме, настройка Gradle и проверка отсутствия WebView/Capacitor прошли успешно.
- Gradle Kotlin unit tests упали ровно на `SkyNativeDeviceProofTest.requestProofPayloadPreservesEmptyBindingForNonDeliveryRoutes`, строка 65: тест ожидал 14 символов LF, хотя канонический payload содержит 9 полей и при пустом последнем поле — 8 разделителей LF. Реализация `requestPayload` оставляет завершающий LF корректно; ошибка была в счётчике теста, не в proof-коде.
- Исправлено только ожидание теста: 14 → 8. Commit: `3a106a0603a33d1a0efda602e2d797de624c60d0`. Повторное чтение файла подтвердило строку `assert(text.count { it.code == 10 } == 8)`, а GitHub branch API подтвердил этот commit как HEAD.
- Следующее: дождаться CI, запущенного этим commit; при успехе продолжить нативный KeyPackage publish/claim по существующим VDS контрактам. Не менять сервер, Web/PWA, БД или production. APK не устанавливать.


## 15 декабря 2026 — этап 19: нативный KeyPackage transport

- По действующему `src/mls/transport.ts` сверены точные контракты: публикация `POST /api/v1/mls/key-packages` с raw octet-stream, заголовками `X-SKY-Device-ID`, `X-SKY-Package-ID`, `X-SKY-Attestation`; подпись Ed25519 над `SKY-MLS-KEYPACKAGE-ATTESTATION-v1\\n{accountPublicId}\\n{deviceId}\\n{packageId}\\n{digest}`. Список — session-authenticated GET с limit 1..20; claim — POST с device request proof и пустым телом; ответ содержит base64url payload, digest и signing-key metadata.
- В `SkyNativeDeviceRegistrationRepository.kt` добавлены canonical attestation payload builder и безопасный метод подписи payload существующим device-scoped AndroidKeyStore key; private key не экспортируется. Commit: `235b0c31b81718462b982ff6c068ed2ff577620a`.
- Добавлен unit test канонической сериализации attestation и проверки malformed digest: `94b26df60c11abc1ddc6f21bab8d6d355138a840`.
- Добавлен `SkyNativeMlsKeyPackageRepository.kt`: publish/list/claim по действующим VDS routes, без изменения backend. Реализованы session cookie, device signature attestation, device-signed claim, base64url canonical checks, payload SHA-256 verification и проверка соответствия signing public key fingerprint. Коммит реализации: `7ee1825022162516edd7465382cca14f19bc5a44`; сразу исправлено лишнее временное digest-копирование/неочищаемый буфер и удалён unused import: `206a0623678414b6f63edc0465aa16de81ac50a0`.
- CI для последнего кода запущен: run `49514699904`, на момент записи queued. Kotlin compile/unit test результата пока нет. Следующий шаг — дождаться CI, исправить только подтверждённые ошибки, затем покрыть transport parsing/validation tests. MLS RFC 9420 engine ещё не подключён; APK не устанавливался и не выдавался.
- Изменялись только native Android Kotlin/test и docs в выбранной ветке. Web/PWA, VDS, backend routes/schema, PostgreSQL, DNS, production и Cloudflare не затрагивались.


## 15 декабря 2026 — исправление канонического MLS KeyPackage attestation

- Повторная сверка Kotlin-кода с `verifyKeyPackageAttestation` в существующем `src/mls/transport.ts` выявила важную ошибку сериализации: вместо LF байта код формировал два символа backslash+n. Ранее добавленный unit test повторял ту же ошибку, поэтому не обнаруживал несовместимость.
- Исправлены production helper и unit test: payload теперь использует реальные LF-разделители, в точности как серверная строка `SKY-MLS-KEYPACKAGE-ATTESTATION-v1\\n...`. Реализация commit `ded0a7e3980cee402e74bf4e5f312dc0ede0fa2e`; исправленный тест commit `2e76f2d272b2508bd6999018edc8ee3d7f23d862`.
- CI run `49514699904` запущен на более раннем commit до этой правки, поэтому даже его успех не будет принят как доказательство корректности attestation. Обязателен новый run на текущем HEAD.
- Никаких запросов к VDS для публикации/claim не выполнялось; данные и production не затрагивались. Следующий шаг — дождаться Gradle результата текущего run, затем проверить новый CI на исправленном HEAD и добавить независимые transport validation tests.


- Повторный CI после newline-исправления: run `49515069469`, head commit `2e76f2d272b2508bd6999018edc8ee3d7f23d862`. На момент обновления успешно завершены checkout, JDK 21, Android SDK 37 и alias; Rust toolchain устанавливается. Rust/Gradle шаги ещё не завершились. Следить за run; его Gradle success будет подтверждением только compile/unit tests, не live MLS interop.


## 15 декабря 2026 — исправление Gradle compile failure

- CI run `49515069469` завершился failure на Kotlin compile: `SkyNativeDeviceRegistrationRepository.kt:148`, unresolved reference `MAX_SIGNED_PAYLOAD_BYTES`. Все предыдущие этапы этого run прошли: Rust OPAQUE core (3/3 tests), Android arm64 JNI build, read-only проверка VDS OPAQUE pin, отсутствие WebView/Capacitor.
- Причина: метод `signDevicePayload` использовал лимит размера, но companion object не содержал константу. Добавлена константа `MAX_SIGNED_PAYLOAD_BYTES = 16 * 1024`. Исправление commit `c47c053fbb6f384d3e300697d35fadac22c66764`.
- APK не устанавливался и не распространялся. Следующий шаг — CI на HEAD `c47c053fbb6f384d3e300697d35fadac22c66764`; только после успешной компиляции продолжать transport tests/OpenMLS.


- Дополнительная проверка сохранности сессии выявила небезопасное поведение в `SkySessionStore`: при ошибке расшифровки `read()` автоматически вызывал `clear()`, а тот удалял AndroidKeyStore AES alias. Это могло уничтожить ключ и мешало безопасному восстановлению сессии. Исправлено: read failure теперь возвращает null, сохраняя зашифрованную запись и ключ; явный clear удаляет только файл session token, AndroidKeyStore alias не удаляется. Commit `e9d8fc748de8575035cb09ab6900758574a5c6c2`; повторно прочитанный файл подтверждает отсутствие `deleteEntry` и автоматического `clear()`.


## 15 декабря 2026 — защита AndroidKeyStore от автоматической потери ключей

- Дополнительный аудит выявил аналогичный риск в session/master-key storage: если encrypted file существовал, но AndroidKeyStore alias отсутствовал, `getOrCreateKey` мог создать новый ключ; затем неудачная расшифровка автоматически удаляла файл и alias. Это недопустимо для сохранности аккаунта.
- `SkySessionStore`: при существующем session record шифрование больше не создаёт новый alias; чтение использует только существующий ключ и fail-closed при его отсутствии. Ни read failure, ни явный clear не удаляют alias. Commit `4b4b89acdee8793e3c9f2c41f93c2755f837021f` (вместе с предшествующим non-destructive clear commit `e9d8fc748de8575035cb09ab6900758574a5c6c2`).
- `SkyAccountMasterKeyStore`: restore использует только существующий ключ; restore failure сохраняет ciphertext; save не создаёт новый ключ поверх существующего ciphertext; clear удаляет только encrypted file и не удаляет AndroidKeyStore alias. Commit `9c62cba84a8f0cbf634f64cdc9df437fe54e0cab`.
- Повторная проверка обоих файлов: `deleteEntry` отсутствует; оба missing-key guard присутствуют. Никаких ключей или файлов на устройстве пользователя не трогали — это только кодовые изменения.
- CI run `49515635735` для промежуточного commit `c47c053f...` был отменён новым commit; следующий run запущен на текущих изменениях. Обязательна компиляция после этих последних правок.

- Завершён аудит третьего AndroidKeyStore-backed хранилища: `SkyNativeDeviceIdentityStore` ранее мог создать новый AES alias при существующей зашифрованной записи и отсутствующем alias. Исправлено: read требует существующий ключ (`allowCreate=false`), save разрешает генерацию только если файла ещё нет; существующая запись не перезаписывается новым ключом. Удаление alias отсутствует. Commit `640318213b50fa0eb778f9809508820903237e4d`.


## 15 декабря 2026 — разбор CI Kotlin compile failure и повторная проверка

- Прочитаны `AGENTS.md`, `README.md`, `docs/ROADMAP.md`, `docs/NATIVE_ANDROID_MIGRATION.md` и этот журнал. Приоритет имеют актуальные обязательные правила владельца в `AGENTS.md`: только нативный Kotlin Android, ветка `native/android-kotlin-foundation-2026-12-14`; Web/PWA, ПК, VDS/backend, PostgreSQL, DNS, production и Cloudflare не менять; APK — этап 23.
- GitHub Actions run `49515069469` (job `152439488911`, head `2e76f2d272b2508bd6999018edc8ee3d7f23d862`) завершился failure на `:app:testDebugUnitTest` / Kotlin compile. Точная ошибка: `SkyNativeDeviceRegistrationRepository.kt:148:94 Unresolved reference MAX_SIGNED_PAYLOAD_BYTES`. Rust OPAQUE tests + arm64 JNI build, read-only VDS public-key pin check и no-WebView/Capacitor check прошли.
- После этого branch history уже содержал исправление константы в `SkyNativeDeviceRegistrationRepository` (позднейший HEAD до текущего шага — `4c803b1c293978c6d0e80f3291ed0874a35ae638`). Чтобы ограничение было явно локализовано также в helper `SkyNativeMlsKeyPackageProof`, в нём объявлена собственная private-константа 16 KiB. Commit `65d610264cfec582877551ed72cc19b093b70656`; branch API подтвердил этот SHA как HEAD.
- Запустить CI на новом HEAD и принять результат только после завершения всех Gradle unit tests и assembleDebug. До зелёного CI не начинать подключение MLS engine к UI. Не выполнять live publish/claim на VDS.
- Текущий статус плана: этап 18/23 остаётся открытым из-за package/signing/data identity gate; этап 19 частично реализован (OPAQUE/device identity/KeyPackage transport groundwork). OpenMLS engine и cross-engine RFC 9420 interoperability ещё не реализованы.
- Никаких APK для установки не собиралось/не распространялось; приложение, Keystore, аккаунт и пользовательские данные не трогались.


## 15 декабря 2026 — ужесточение проверки входящих MLS deliveries

- При ревью `SkyNativeMlsTransportRepository.pollDeliveries` выявлено, что `senderPublicId` принимался без проверки формата account public ID, а `keyPackageId` проверялся только на наличие для Welcome, но не на UUID формат.
- Добавлена проверка sender public ID по тому же формату, что использует VDS (`1` или 9 цифр), и проверка Welcome KeyPackage ID как UUID. Разбор metadata обёрнут в `try/catch`: при malformed delivery decoded payload buffer очищается до возврата ошибки, включая ошибки deliveryId/clientMessageId/timestamps. Commit `e4bc2fd5ed513e94bff982bea37bd70a8f35084e`.
- Это только Kotlin Android transport hardening; серверные контракты и Web/PWA не менялись. Проверка CI run `49516647746` ещё выполнялась на предыдущем code commit; новый commit должен получить отдельный workflow run. Проверить оба статуса и не считать build успешным до завершения Gradle.


## 15 декабря 2026 — начало нативного OpenMLS engine

- Добавлен отдельный Rust crate `android-app/native-mls` с точно закреплёнными версиями `openmls 0.9.0`, `openmls_traits 0.6.0`, `openmls_rust_crypto 0.6.0`, `openmls_sqlite_storage 0.3.0`, `rusqlite 0.37.0` и feature `bundled-sqlcipher-vendored-openssl`. Пока это foundation зависимости, не готовый MLS runtime и не заявление о wire interop.
- `src/lib.rs` фиксирует существующий SKY ciphersuite RFC 9420 `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` / `0x0001` и добавляет тест на выбор набора.
- Android CI расширен отдельным `cargo test` для native MLS crate до OPAQUE build. Коммиты: manifest `837858642856b32c55b5777af4f48cb9885028bd`, crate source `37638559e857e76307f8e1f8d131e648ef149170`, workflow `8e9b6abc4b0db6b819a2cdffd3ea3acbdcdd0c9c`.
- Следующий gate — получить фактический CI результат по OpenMLS + SQLCipher dependency build. После этого реализовать persistent encrypted storage/provider и AndroidKeyStore-backed Signer callback; не подключать UI до двусторонних ts-mls interop tests.
- Этап 18/23 остаётся открытым (package/signing/data identity); этап 19 частично реализован. APK не устанавливался и не выдавался; Web/PWA, VDS/backend, PostgreSQL и production не изменялись.


- Дополнительная сверка официальной документации OpenMLS 0.9.0 подтвердила, что `Ciphersuite` — `#[repr(u16)]` enum с кодом `0x0001`. Тест crate использует явное enum cast `as u16`, а не несуществующее предположение о `From<Ciphersuite>`. Исправление commit `b54e4d66f844c22b092624f583e00cf1884a5b55`. OpenMLS 0.9.0 также требует Rust 1.91; workflow использует текущий stable toolchain, это будет проверено CI.


## 15 декабря 2026 — зелёный CI и проверка API OpenMLS 0.9.0

- Исправлен тест canonical attestation payload: тест теперь ожидает реальные LF-разделители, совпадающие с контрактом VDS и реализацией Kotlin. Commit: `947acb154f4e58882c74cee33d6435d13f15a475`.
- GitHub Actions run `49519119874`, job `152453626225`, HEAD `947acb154f4e58882c74cee33d6435d13f15a475`: SUCCESS. Успешны все шаги: Android SDK/NDK, Rust toolchain, OpenMLS ciphersuite + SQLCipher dependency foundation, OPAQUE Rust + ARM64 JNI build, read-only VDS public-key pin fetch, no-WebView/Capacitor check, Gradle Kotlin unit tests и Android module compile.
- Повторно прочитан `AGENTS.md`: действуют приоритетные ограничения владельца — только Kotlin Android на выделенной ветке; Web/PWA/desktop, VDS/backend, PostgreSQL, DNS и production не менять; APK строго этап 23; не удалять и не сбрасывать ключи/данные.
- Проверены официальные исходники тега OpenMLS `openmls-v0.9.0` (tag commit `3a3e35de3feeca8f6605143c464d5452ae584d43`): `openmls_traits::OpenMlsProvider` в этой версии требует отдельные `CryptoProvider`, `RandProvider`, `StorageProvider`; `SqliteStorageProvider<C, ConnectionRef>` принимает rusqlite Connection и требует `run_migrations()`; Codec реализует `Default`, `to_vec` и `from_slice`; Signer имеет `sign(&[u8])` и `signature_scheme()`. Это уточняет API и не позволяет использовать интерфейсы более новых версий OpenMLS.
- Следующий небольшой шаг: добавить компилируемый custom provider с JSON codec и SQLite migrations поверх SQLCipher Connection. На этом шаге не открывать пользовательскую базу, не подключать JNI/аккаунтный ключ, не менять UI или VDS. Отдельно проверить шифрование, reopen и wrong-key fail-closed до подключения к реальным MLS данным.
- Текущий статус: этап 19/23 в работе; этап 18/23 не закрыт из-за проверки package/applicationId/signing certificate/versionCode/in-place update identity. APK не собирался для установки и не устанавливался.


## 15 декабря 2026 — первый persistent OpenMLS SQLCipher provider

- На основании точных API OpenMLS `openmls-v0.9.0` добавлен `android-app/native-mls/src/storage.rs`: JSON Codec и custom `OpenMlsProvider`, который использует OpenMLS `RustCrypto` для crypto/randomness и `SqliteStorageProvider` для долговременного состояния.
- Provider принимает только уже keyed SQLCipher `Connection`, проверяет `PRAGMA cipher_version`, включает `cipher_memory_security` и применяет официальные OpenMLS migrations. Он не создаёт, не ротирует и не сохраняет ключ; подключение Android master-key flow/JNI пока не выполнялось.
- Экспорт модуля добавлен в `android-app/native-mls/src/lib.rs`. Тесты: provider initialization на in-memory SQLCipher и fail-closed для обычного SQLite connection. Коммиты: `523d9905fdd56d2d8492fcf291f2e65bff1d9a33`, `e6ad03364691922a40ba57f946b1d8d396364171`, `866d68640a4211b2f27a5efd9f22ac226666c33e`, `06697acc1b576095ba7107ac1cda886e9e3bab82`.
- Новый CI run `49520044806` на HEAD `06697acc1b576095ba7107ac1cda886e9e3bab82` создан и ожидает выполнения; код не объявлять проверенным до завершения Rust tests и Android compile.
- Следующий шаг после CI: исправить только выявленные compile/test ошибки; затем добавить тесты зашифрованного файла, reopen с тем же ключом и отказа при неправильном ключе. Не подключать реальные пользовательские данные до прохождения этих тестов и review миграций/журналов/WAL.
- Никаких APK для установки, изменений Web/PWA/desktop, VDS/backend, PostgreSQL, production или пользовательских данных не было.


## 15 декабря 2026 — исправление Rust lint в SQLCipher provider

- Восстановление сессии: повторно прочитан `AGENTS.md`; подтверждены рабочая ветка `native/android-kotlin-foundation-2026-12-14`, только нативный Kotlin Android, запрет изменений Web/PWA/desktop/VDS/backend/production и APK только на последнем этапе. Также прочитаны `docs/ROADMAP.md` и этот журнал. В ROADMAP и старых частях журнала остались исторические указания на прежнюю веб-работу; они противоречат приоритетному разделу владельца в `AGENTS.md` и текущей задаче, поэтому не используются как инструкция к действию.
- CI run `49520044806`, job `152456864480`, проверял HEAD `06697acc1b576095ba7107ac1cda886e9e3bab82` и завершился FAILURE. Точная причина из job log: `android-app/native-mls/src/storage.rs:33` — `variable does not need to be mutable`; Rust lint `-D unused-mut` трактует предупреждение как ошибку. OpenMLS/SQLCipher dependencies дошли до компиляции; дальнейшие workflow steps были пропущены.
- Удалён только лишний `mut` у аргумента `from_keyed_connection` в `android-app/native-mls/src/storage.rs`. Коммит: `bb0c1be46d09b2fc8569a258239e34f30c24ca01`. Commit API повторно прочитан; diff подтверждает ровно один файл и ровно это изменение.
- CI для нового commit пока не появился в запросе workflow runs; нельзя считать исправление проверенным до нового зелёного run. Следующий шаг — проверить появление CI на `bb0c1be46d09b2fc8569a258239e34f30c24ca01`, затем перейти к безопасному разделению явной инициализации новой SQLCipher БД и открытия существующей с marker/version validation и тестами same-key reopen / wrong-key fail-closed.
- Никакие пользовательские данные, Android Keystore ключи, APK, Web/PWA/desktop, VDS/backend, PostgreSQL, DNS, production или Cloudflare не затрагивались.
- Этап: 19/23, в работе. Release APK не собирался и не устанавливался.


## 15 декабря 2026 — SQLCipher storage open/create safety

- Продолжена работа только в `native/android-kotlin-foundation-2026-12-14`; повторно сверены `AGENTS.md` и текущий native Android scope.
- У SQLCipher provider разделены явное создание новой базы и открытие существующей. Создание использует `SQLITE_OPEN_CREATE | SQLITE_OPEN_EXCLUSIVE`, существующая база открывается только с `SQLITE_OPEN_READ_WRITE` без CREATE.
- Ключ передаётся как 32-байтовый массив; helper формирует временное hex-представление только для SQLCipher PRAGMA и очищает временные строки через `zeroize`. Сам provider ключ не сохраняет.
- Добавлен зашифрованный marker `sky_mls_storage_meta` с версией формата. При открытии существующей базы marker проверяется до OpenMLS migrations; отсутствие/нечитаемость marker и неверный ключ завершаются ошибкой без миграции пустой базы.
- Инициализация новой базы запрещает уже существующий файл (exclusive create) и любую БД с пользовательскими таблицами. Добавлены тесты same-key reopen, wrong-key rejection, отсутствующего файла без CREATE, отказа перезаписывать существующий файл и проверки отсутствия обычного SQLite header.
- Кодовые коммиты: `e967deae84cf21de800d4a62936576d10b902518` (разделение init/open и marker), `e80f469c06dd6d9a590bb33ba9c7c6f76bc08655` (создание marker на принадлежащем provider соединении), `c74fe7f7cb7ba0ed236c794dbed1a605536ac825` (тест отказа для непустой БД), `a8a786bcc34846e3adfe70d01b274daec7ab069c` (ключевой API, exclusive create/no-CREATE reopen), `3bde3fc692e3dc2248f7d8dd30fe486f1cde0e6f` (корректная проверка 16-байтового SQLite header).
- CI: ранние запуски на промежуточных коммитах отменялись новым push (не считать их проверкой). Последний run `49522047066` на HEAD `3bde3fc692e3dc2248f7d8dd30fe486f1cde0e6f` запущен и ещё выполняется; проверку считать незавершённой до Rust tests и полного Android CI.
- Реальные аккаунты и MLS-группы к хранилищу не подключались. Web/PWA/desktop, backend, VDS, PostgreSQL, DNS, production, Cloudflare, пользовательские данные и Android Keystore ключи не затрагивались. APK не собирался для установки и не устанавливался.
- Этап: 19/23, в работе. Следующий шаг — дождаться CI, исправить только фактические compile/test ошибки, затем расширить тест с реальной сериализацией/сохранением MLS storage state, а не только проверкой marker.

## 15 декабря 2026 — исправление SQLCipher PRAGMA и атомарного создания БД

- Повторно проверен AGENTS.md: работа только в native/android-kotlin-foundation-2026-12-14, только нативный Android-клиент; Web/PWA/desktop, VDS/backend, PostgreSQL, production и пользовательские данные не менять.
- CI run 49522047066 на 3bde3fc692e3dc2248f7d8dd30fe486f1cde0e6f завершился FAILURE. Выявлены две ошибки в android-app/native-mls/src/storage.rs: некорректное quoting SQLCipher PRAGMA key и отсутствие SQLITE_OPEN_EXCLUSIVE в используемом rusqlite 0.37.
- Исправлен PRAGMA на PRAGMA key = "x'<hex>'";. Для защиты от перезаписи вместо неподдерживаемого флага используется атомарное OpenOptions::create_new(true), после чего SQLite открывает уже созданный файл только с SQLITE_OPEN_READ_WRITE без CREATE. При ошибке инициализации удаляется только файл, эксклюзивно созданный текущим вызовом.
- Коммит исправления: 5c122cac78596cebed0e279180afdecda8612d57; blob storage.rs: 0ba30db6410330e62923219c19903450e40dd3d4. Файл повторно прочитан из GitHub: правильная PRAGMA строка присутствует, SQLITE_OPEN_EXCLUSIVE больше не используется.
- Новый CI run 49523549669, job 152469078715, проверяет ровно этот commit. На момент записи setup JDK/Android SDK/Rust завершён успешно; шаг 7 «Test native OpenMLS ciphersuite and SQLCipher dependency foundation» ещё выполняется. Job logs пока недоступны, так как run не завершён. Не считать тесты успешными до полного результата.
- Следующий шаг: получить итог CI; при ошибке прочитать полный job log и исправить только фактическую причину. При успехе расширить storage test реальной записью/чтением OpenMLS storage object после reopen. Не подключать аккаунтный ключ или реальные MLS данные до доказанной persistence roundtrip.
- APK не собирался для установки и не устанавливался. Пользовательские данные, Android Keystore ключи, Web/PWA/desktop, backend/VDS, PostgreSQL, DNS, production и Cloudflare не затрагивались.
- Этап: 19/23, в работе.


## 15 декабря 2026 — промежуточный результат Android CI

- Повторно проверен run `49523549669` на кодовом commit `5c122cac78596cebed0e279180afdecda8612d57`; branch HEAD включает только последующий документационный commit `21b3db50fbce4d43d0d71346c1b901da941941c6` (parent — проверяемый code commit), исходники во время CI не менялись.
- В job `152469078715` успешно завершены шаги 7–11: OpenMLS/SQLCipher Rust tests, OPAQUE Rust tests + ARM64 JNI build, read-only проверка VDS OPAQUE pin, Gradle setup и no-WebView/Capacitor check.
- Шаг 12 `Run native envelope compatibility unit tests and compile APK` ещё выполняется. Это внутренний CI assembleDebug, не релиз и не установка на устройство. Полный CI пока НЕ считать успешным.
- Следующее действие: дождаться результата шага 12; при ошибке получить job log и исправить только доказанную причину. При успехе добавить реальный OpenMLS storage persistence roundtrip test (не только marker/reopen) до подключения пользовательского MLS состояния.
- Не менялись Web/PWA/desktop, VDS/backend, PostgreSQL, production, пользовательские данные и Android Keystore ключи. Release APK не выпускался и не устанавливался. Этап 19/23, в работе.


## 15 декабря 2026 — зелёный Android CI и OpenMLS storage roundtrip

- CI run `49523549669`, job `152469078715`, code HEAD `5c122cac78596cebed0e279180afdecda8612d57`: завершился SUCCESS. Все шаги прошли, включая Rust OpenMLS/SQLCipher tests, OPAQUE Rust tests + ARM64 JNI build, read-only VDS OPAQUE public-key pin check, no-WebView/Capacitor check, Gradle unit tests и `:app:assembleDebug`. Debug assemble был только CI compile validation, не release APK, не распространение и не установка.
- Изучен официальный исходник OpenMLS tag `openmls-v0.9.0`: `SqliteStorageProvider` реализует `StorageProvider`, а `openmls_basic_credential::SignatureKeyPair` предоставляет штатные `store` и `read` методы для персистентного signing keypair. Для теста закреплён dev dependency `openmls_basic_credential = 0.6.0` (commit `890189aa85008798b03eed9850e5c4143bb89a85`).
- Добавлен тест `openmls_signature_key_persists_across_sqlcipher_reopen`: генерирует тестовую OpenMLS Ed25519 signature keypair, записывает её штатным OpenMLS storage API в новую SQLCipher БД, закрывает provider, открывает файл тем же ключом, читает keypair через OpenMLS API и проверяет совпадение public key и детерминированной подписи. Commit `e09e35fc62355f40ad3957d19c659b9c527063ce`; проверенный diff затрагивает только `android-app/native-mls/src/storage.rs`.
- Новый CI run `49524810410` создан на code HEAD `e09e35fc62355f40ad3957d19c659b9c527063ce`; на момент записи выполняется. Run `49524781856` для промежуточного dependency-only commit был отменён следующим push и не считается проверкой.
- Ограничение теста: проверяется реальный OpenMLS persistent storage object (signing keypair), но ещё не полная сериализация и восстановление `MlsGroup` с epoch secrets/tree/ratchets. До отдельного group-state roundtrip теста нельзя подключать пользовательские MLS группы и аккаунтные ключи.
- Не менялись Web/PWA/desktop, VDS/backend, PostgreSQL, DNS, production, Cloudflare, Android Keystore и пользовательские данные. APK не устанавливался и не выдавался. Этап 19/23, в работе.


## 15 декабря 2026 — OpenMLS key persistence test прошёл CI

- CI run `49524810410` проверяет code HEAD `e09e35fc62355f40ad3957d19c659b9c527063ce`.
- Шаг 7 `Test native OpenMLS ciphersuite and SQLCipher dependency foundation` завершился SUCCESS. Включённый тест `openmls_signature_key_persists_across_sqlcipher_reopen` успешно сохраняет signing keypair штатным OpenMLS storage API в SQLCipher и восстанавливает его после закрытия/повторного открытия базы; совпадают public key и подпись.
- На момент записи шаг 8 `Test OPAQUE Rust core and compile Android arm64 JNI library` ещё выполняется; остальные шаги ожидают. Весь run пока НЕ считать успешным.
- Изучен официальный OpenMLS 0.9.0 API для следующего теста: `MlsGroupBuilder::build` сохраняет группу через штатный storage API; `MlsGroup::load` предназначен для восстановления. Следующий кодовый шаг после завершения CI — тест полной persistence roundtrip группы с проверкой epoch exporter secret и ratchet tree, без подключения пользовательских данных.
- Не менялись Web/PWA/desktop, VDS/backend, PostgreSQL, DNS, production, Cloudflare, Android Keystore и пользовательские данные. APK не устанавливался и не выдавался. Этап 19/23, в работе.


## 15 декабря 2026 — OPAQUE JNI и проверки VDS/Android прошли CI

- Продолжение CI run `49524810410` на code HEAD `e09e35fc62355f40ad3957d19c659b9c527063ce`: шаги 8–11 завершились SUCCESS.
- Подтверждены OPAQUE Rust tests и release-компиляция ARM64 JNI-библиотеки; read-only получение pinned OPAQUE public key с VDS прошло после сверки SSH host fingerprint; проверка Android-модуля подтвердила отсутствие WebView/Capacitor и web assets.
- Шаг 12 `Run native envelope compatibility unit tests and compile APK` ещё выполняется. Полный CI пока не считать успешным. Это CI-only debug compile validation, не release APK, не артефакт для установки/распространения.
- Следующее изменение кода — отдельный тест полного OpenMLS `MlsGroup` persistence roundtrip после завершения этого CI: create → persist → drop provider → reopen SQLCipher → `MlsGroup::load` → сравнить ratchet tree и exporter secret. До успеха теста не подключать аккаунтный MLS state.
- Не менялись Web/PWA/desktop, VDS/backend, PostgreSQL, DNS, production, Cloudflare, Android Keystore и пользовательские данные. APK не устанавливался и не выдавался. Этап 19/23, в работе.

## 15 декабря 2026 — полный Android CI прошёл

- CI run `49524810410` на code HEAD `e09e35fc62355f40ad3957d19c659b9c527063ce` завершился `SUCCESS`; все основные и post-job шаги завершены успешно.
- Шаг 12 прошёл: native envelope compatibility Kotlin unit tests и контрольная `:app:assembleDebug` компиляция. Это CI validation; APK не устанавливался и не распространялся.
- Подтверждены OpenMLS/SQLCipher persistence test, OPAQUE Rust tests, ARM64 JNI compilation, read-only проверка pinned OPAQUE public key на VDS и отсутствие WebView/Capacitor/web assets.
- Перед следующим кодовым изменением повторно прочитаны `AGENTS.md`, `README.md` и текущий журнал. Следующий ограниченный шаг — тест полного восстановления OpenMLS `MlsGroup` после закрытия SQLCipher provider и повторного открытия той же базы.
- Тест будет использовать только временную тестовую БД и тестовые ключи. Реальные аккаунты, пользовательские группы, Android Keystore, VDS/backend, PostgreSQL, Web/PWA/desktop и production не затрагиваются.
- Этап 19/23, в работе. APK остаётся этапом 23/23.

## 15 декабря 2026 — добавлен полный OpenMLS group-state persistence test

- После успешного CI run `49524810410` добавлен отдельный тест `openmls_group_state_persists_across_sqlcipher_reopen` в `android-app/native-mls/src/storage.rs`.
- Тест создаёт только временную SQLCipher БД и тестовую OpenMLS-группу с текущим SKY ciphersuite; сохраняет group ID, epoch, ratchet tree и тестовый exporter secret; закрывает группу/provider; повторно открывает ту же БД и восстанавливает группу штатным `MlsGroup::load`.
- Проверяются group ID, epoch, полное равенство ratchet tree и совпадение exporter secret до/после восстановления. Это тест настоящего сериализованного состояния OpenMLS, а не только отдельного signing key.
- Кодовый commit: `646e4d8bb614b6039773cac9b29cf3787df60aba`; проверенный diff затрагивает только `android-app/native-mls/src/storage.rs`. Branch HEAD проверен и совпадает с этим SHA.
- CI run `49532598309` создан на этом commit и пока ожидает запуска. Не считать тест успешным до полного результата CI.
- Тест не использует аккаунтные ключи, реальные MLS-группы или пользовательскую базу. Web/PWA/desktop, VDS/backend, PostgreSQL, DNS, production, Cloudflare и Android Keystore не менялись. APK не устанавливался.
- Этап 19/23, в работе; APK строго этап 23/23.


---

## 2026-12-15 — возобновление нативной Android-разработки по прямому поручению владельца

- Обязательное актуальное ограничение: работаем только над нативным Android-приложением в ветке `native/android-kotlin-foundation-2026-12-14`. Не изменять Web/PWA, desktop, сервер, API, БД, VDS, Cloudflare и production. Более ранние пункты этого журнала, которые говорят о работе над Web/PWA или Cloudflare, считать историческими и не применять к текущей задаче.
- Подтверждён существующий API base URL из Android-кода: `https://msg.cobaltinc.ru`. Найдены нативные клиенты сессии, авторизации, контактов/переписок, регистрации устройства и MLS-транспорта. Никаких запросов на изменение production-данных не выполнялось.
- Изучены `android-app/app/build.gradle.kts`, AndroidManifest и текущий `MainActivity.kt`. Приложение нативное, без WebView/Capacitor. Application ID: `com.sky.messenger.app`; текущий versionCode 204, versionName 2.0.4. Debug build использует отдельный applicationIdSuffix `.icetest4`; релизная подпись зависит от имеющихся GitHub Actions secrets. Не менять идентичность/подпись/данные.
- Изменён только `android-app/app/src/main/kotlin/com/sky/messenger/android/MainActivity.kt`: вместо диагностического экрана создана нативная оболочка с нижней навигацией «Чаты / Контакты / Звонки / Настройки», премиальной голубой палитрой, светлой/тёмной/фирменной темами и сохранением выбора темы, категоризированными настройками и чтением уже существующих контактов/списка переписок при наличии локальной сессии. Вызовы и профильные действия не имитируются: экраны явно обозначают отсутствующие серверные интеграции.
- Изменение сохранено отдельным GitHub commit: `a0222ac455c35652c4914955b69a0198928a252e` — `feat(android): add native SKY navigation and premium settings shell`. Файл повторно прочитан из рабочей ветки; blob SHA `4f0de981cdd269002a74e0bf4a3898b5724e0824`.
- GitHub Actions push run `49541431231` — `SKY native Android compile check`, на момент записи `in_progress`. До завершения CI компиляция не считается подтверждённой.
- Следующий шаг: получить результат run `49541431231`, исправить только доказанные ошибки Android-сборки, затем продолжить подключение реальной нативной авторизации/переписок и проверить доступные серверные контракты без изменения VDS.


### 2026-12-15 — нативный экран входа и восстановления

- Добавлен нативный экран входа, использующий существующий `SkyNativeAuthRepository.login()` (OPAQUE) и существующий защищённый `SkySessionStore`. При старте приложение проверяет сохранённую сессию через `currentAccount()`; при наличии аккаунта загружает список переписок существующим read-only адаптером.
- Добавлен экран восстановления по 12 английским словам через существующий `SkyNativeAuthRepository.recover()`. Фраза не отправляется как пароль: существующий репозиторий выполняет локальную проверку/подпись challenge и восстанавливает ключ.
- Нативная регистрация пока не заявлена как реализованная: в текущем Android-коде не найден законченный registration repository/flow. Экран прямо сообщает об этом, вместо ложной кнопки регистрации.
- Изменён только `android-app/app/src/main/kotlin/com/sky/messenger/android/MainActivity.kt`; изменение сохранено коммитом `4e3594373ba6eb9405ba7df1dcfe2b84efb58ef1` — `feat(android): add native OPAQUE login and recovery screens`. Файл повторно прочитан из рабочей ветки; blob SHA `6f07f490bab577f963cebcd1f6bf01c8d25c3c5b`.
- Для этого SHA GitHub Actions run `49541701721` (`SKY native Android compile check`) создан и на момент записи находится в состоянии `pending`. Предыдущий run `49541431231` ещё выполнял подготовку/проверки Rust; окончательный результат не подтверждён.
- Никаких изменений Web/PWA, desktop, VDS, API, БД, production или секретов не выполнялось.
- Следующий шаг: получить результат CI для актуального SHA; затем реализовать и протестировать нативную регистрацию только после проверки серверного OPAQUE registration contract и существующих native OPAQUE методов.


### 2026-12-15 — реализация нативной регистрации OPAQUE

- Прочитан контракт регистрации из существующего `src/auth/handlers.ts` и `src/client/auth-api.ts` (только чтение): `POST /api/v1/auth/registration/start`, затем `POST /api/v1/auth/registration/finish`; сервер ожидает OPAQUE registration record, три зашифрованных envelope, recovery public key и `phoneSource`. Успешный finish выдаёт защищённую HttpOnly session cookie.
- В `SkyEnvelopeCrypto.kt` добавлено создание совместимых с существующим Web-клиентом AES-GCM/HKDF envelopes для password-key, recovery-key и private-profile. Существующий формат чтения не менялся.
- Создан `SkyNativeRegistrationRepository.kt`: проверка feature flag регистрации, нативный OPAQUE start/finish, генерация 12-словной BIP-39 фразы, локальное получение recovery public key, шифрование приватного профиля (номер телефона передаётся только внутри encrypted envelope), сохранение master key через AndroidKeyStore-backed store и сохранение session cookie.
- Изменены только Android-файлы `SkyEnvelopeCrypto.kt` и добавлен `SkyNativeRegistrationRepository.kt`. Коммиты: `8e73410245b37d95f1b4a2d3c532bd651ba02459` и `85e1768e543d7151afc5c46aacde47fe67420011`.
- Новый CI run `49542266464` для SHA `85e1768e543d7151afc5c46aacde47fe67420011` создан, на момент записи `pending`; код пока не считается собранным или проверенным.
- Регистрационный метод пока не подключён к экрану. Перед пользовательским включением нужно добавить экран регистрации с показом фразы и обязательной проверкой слов 3/5/11; не показывать аккаунт как готовый до завершения этой проверки.
- VDS не вызывался для регистрации; серверный код только читался. Web/PWA, desktop, сервер, API, БД, VDS, production и secrets не менялись.


### 2026-12-15 — тест совместимости создания ключевых конвертов

- В существующий `SkyEnvelopeCryptoTest.kt` добавлен round-trip тест: вновь создаваемые password-key и recovery-key envelopes открываются существующими native restore-методами и возвращают один и тот же 32-байтовый master key. Существующие browser-fixture тесты сохранены.
- Изменён только Android unit-test файл. Коммиты: `256b4409e4dad01e851799ceb4b4ffc5f08c5b0b` (тест) и `ce04503d696b6eeb3b64c32c69c3bcc5f7f454f2` (импорт assertEquals).
- Проверка теста ожидает текущий GitHub Actions Android workflow; до CI PASS результат не считается подтверждённым.


### 2026-12-15 — завершение нативного registration flow с проверкой recovery phrase

- Переработан `SkyNativeRegistrationRepository`: теперь регистрация разделена на `begin()` и `complete()`. Серверный аккаунт не создаётся, пока пользователь не увидит 12 слов и не подтвердит 3-е, 5-е и 11-е слова. Pending challenge и key material хранятся только в памяти; при отмене/закрытии activity временные key bytes очищаются.
- В `MainActivity.kt` добавлены экраны регистрации, приватного номера (в encrypted profile envelope), показа 12 слов и их проверки; после подтверждения создаётся аккаунт и сохраняется защищённая сессия. Добавлены защита от повторного нажатия во время завершения и очистка pending secrets в `onDestroy`.
- Коммиты: `18e4fb6e5cf5faeb840bf03c1a5a162095096733` — двухфазная регистрация; `b393cf4bd5f619a2f6ec6bb5917b31474245d74a` — UI регистрации/проверки фразы; `6fae80cc237d21a9f0d0602b96422fb541cb6236` — защита от повторного завершения и очистка секретов.
- GitHub Actions run `49542951030` на SHA `6fae80cc237d21a9f0d0602b96422fb541cb6236` создан и выполняется. Пока CI не завершён, компиляция и тесты не подтверждены.
- Реальные регистрационные POST-запросы к VDS не выполнялись; проверен только контракт существующего исходного кода. Web/PWA, desktop, сервер, API, БД, VDS, production и secrets не менялись.


### Технический аудит перед подключением чатов и звонков (2026-12-15)

- Подтверждено: `SkyNativeMlsTransportRepository` уже умеет отправлять/получать только opaque MLS wire payloads и подписывает запросы зарегистрированным Android-устройством. Но `SkyNativeMlsNative.kt` пока экспортирует только `inspectExistingStore()`; Rust JNI bridge также только открывает существующую SQLCipher-базу и проверяет ciphersuite. В нативном Android-клиенте ещё нет JNI-операций для создания KeyPackage, создания/вступления в MLS-группу, шифрования и расшифрования сообщений. Поэтому реальные тексты переписок пока нельзя безопасно отправлять/показывать из нативного UI; нельзя подменять это фиктивными сообщениями или отображением ciphertext.
- Проверен серверный live-event код в текущей рабочей ветке: `src/live-events.ts` принимает только `message.created`, `conversation.changed`, `receipt.updated`; call-сигналы в этом файле не маршрутизируются. `src/index.ts` в этой ветке также помечает feature `calls: false`. Это чтение исходников, не проверка фактического состояния VDS. Для настоящих native audio/video calls нужно подтвердить реальный production signaling/ICE contract; VDS и сервер не менять.
- Следующий технический блок: дождаться CI, затем расширять OpenMLS JNI и привязать нативный экран чата к существующему MLS transport. Звонки включать только после подтверждения существующего серверного signaling/ICE протокола.
- В текущем CI run `49542951030` успешен шаг OpenMLS ciphersuite/SQLCipher dependency foundation; шаг компиляции OPAQUE Rust/JNI ещё выполняется. Это не означает, что APK уже собран.


### 2026-12-15 — безопасность формы входа/регистрации и проверка компиляции

- Убран постоянный state для пароля и введённой recovery-фразы в `MainActivity`: поля очищаются сразу после нажатия, секреты остаются только в локальных переменных на время операции. Ошибки требуют повторного ввода, а не сохранения секрета в UI-state.
- Добавлена защита от повторного нажатия на подтверждение recovery-фразы; pending key material очищается при уничтожении Activity.
- Коммиты: `f07d81d90a78ba776aca8fd66bb9ddcf227f2cf6`, `2441a44eeb577b796f488dbe3ac8f89d8e25d819`, `42f1741a2023da9cdca1db674a897d36cda32416`.
- Актуальный CI run `49543587934` на SHA `42f1741a2023da9cdca1db674a897d36cda32416` выполняется. Предыдущие push-run были отменены последующими коммитами до завершения, поэтому сейчас не создаём новых изменений Android-кода, пока не получим один полный результат CI.


### Дополнительная проверка формы авторизации (2026-12-15)

- Исправлены nullable view references в нативных формах: `addView` теперь получает локальные non-null EditText, а поля сохраняются отдельно для обработки нажатий.
- Исправлен тест создания envelope: существующий restore API принимает export key как ByteArray; round-trip тест теперь передаёт исходные bytes.
- Убран race при уничтожении Activity во время завершения регистрации: pending master-key bytes не обнуляются из `onDestroy`, пока фоновая операция использует их; если Activity уже закрыта и операция завершилась ошибкой, pending данные очищаются в callback.
- Коммиты: `5d46794c6bb0b3598da16f3e74362d146495fb2a`, `bb10171f57f9cf8664ff583818c244d2df71d26d`, `72ff234fcf263efed427743dbfc39dfcc9c7d781`.
- Следующий CI должен выполняться на SHA `72ff234fcf263efed427743dbfc39dfcc9c7d781`; предыдущие запуски отменялись новыми push до завершения. Не объявлять тесты пройденными до полного результата.


### Native-only 23-stage roadmap (2026-12-15)

- Создан `docs/ANDROID_NATIVE_ROADMAP.md`: отдельный план из 23 этапов только для Android APK; release APK зафиксирован строго на этапе 23. План явно запрещает Web/PWA, desktop, VDS, API, БД и production изменения.
- Документ фиксирует текущие статусы: native shell/themes, OPAQUE login, registration and recovery phrase verification implemented but pending CI; MLS JNI runtime, chat send/decrypt, device management and call protocol still pending.
- Commit: `5b184f06eb2248aed3f081b6cb7ece6f4925190f`.


### Соблюдение ограничения «APK только на этапе 23» (2026-12-15)

- В Android CI убран ранний `:app:assembleDebug`. Вместо упаковки APK workflow теперь запускает unit tests и `:app:compileDebugSources` — проверяет Kotlin/Android source compilation без создания APK.
- Финальный подписанный APK остаётся строго на этапе 23. Изменён только native Android CI workflow, не приложение и не сервер.
- Commit: `3d40e6e2715eea1968147a94926bf84c05237445`. Новый CI run должен проверить эту безопасную схему без APK packaging.


### Исправление Kotlin unit-test среды для envelope crypto (2026-12-15)

- CI run `49545135379`: OpenMLS/SQLCipher Rust checks, OPAQUE Rust + ARM64 JNI build, read-only загрузка pinned OPAQUE public key с VDS, Gradle setup и native-only dependency guard прошли.
- Единственный провал: `SkyEnvelopeCryptoTest.createsPasswordAndRecoveryEnvelopesThatRestoreTheSameMasterKey` — Android SDK stub `org.json.JSONObject.put()` недоступен в локальном JVM unit test.
- Исправлено: сериализация новых envelope теперь использует уже подключённый Gson `JsonObject`, а не Android `JSONObject`. Изменён только native Android crypto-файл.
- Commit: `90bb8693e5c3a7f726a72a2dc7fe7fac04b31a42`. CI ожидается; тесты пока не объявлять прошедшими.
- VDS был использован workflow только для read-only получения закреплённого публичного OPAQUE ключа. Никаких изменений сервера, БД или production не выполнялось.


### Нативное управление устройствами (2026-12-15)

- Добавлен API-клиент для чтения `GET /api/v1/devices` и отзыва другого устройства через `POST /api/v1/devices/{deviceId}/revoke`; запросы используют существующую защищённую сессию.
- В настройках Android добавлен реальный экран «Устройства»: список, отпечатки ключей, текущее устройство, обновление списка, регистрация телефона через существующие challenge/register endpoints и отзыв другого устройства с подтверждением.
- Защита: локальный device ID из зашифрованного Android Keystore identity record также считается текущим устройством, даже до привязки login session; нельзя отозвать локальный телефон. Ключи и идентификаторы не логируются. Вызовы сети выполняются в background worker.
- Используются только существующие маршруты из `src/devices.ts`; сервер, схема БД и production не изменялись. Сетевой POST регистрации/отзыва не выполнялся из этой разработки — действие запускается только пользователем в приложении.
- Коммиты: `f34849f1eaa2aade9efb600c7dada20926f62817` (API list/revoke), `ca05a55108d57235c676d35057e9ab461c6d2f40` (UI), `a993b3d6fce43a82758aaf1ac527d069bc95dacd` (защита локального устройства до session binding).
- CI run `49552222105` на SHA `a993b3d6fce43a82758aaf1ac527d069bc95dacd` ожидает/выполняет native compile checks. Статус этапа 6 — реализация внесена, компиляция и тесты ожидают CI; реальная проверка на Samsung Galaxy S24 FE остаётся отдельной.


### Контакты и поиск по SKY ID — нативный Android (2026-12-15)

- Добавлены методы нативного API-клиента для получения профиля по публичному SKY ID, отправки/принятия/отмены/отклонения запросов, блокировки/разблокировки, удаления контакта и открытия личного диалога.
- В Android UI добавлены поиск по SKY ID, карточка профиля, действия по состоянию отношений и подтверждения для блокировки/удаления. После принятия запроса или открытия диалога обновляются контакты и список бесед.
- Все сетевые операции выполняются в фоновом worker через текущую защищённую сессию. Никаких живых POST-запросов в аккаунт не отправлялось во время разработки.
- Используются существующие API-маршруты из `src/messaging.ts`; сервер и БД не менялись.
- Коммиты: `27e0015ec71fc9d997e7b57d20045b3c57dd314a` (API), `b1073b0aa2703c6b3a4a08c0d78a7daa16c1149b` (UI).
- CI run `49558460664` на `b1073b0aa2703c6b3a4a08c0d78a7daa16c1149b` завершился успешно: OpenMLS/SQLCipher, OPAQUE Rust + ARM64 JNI, read-only проверка публичного ключа VDS, native-only dependency guard, unit tests и Android source compilation. APK не упаковывался.


### Нативный экран переписки и загрузка зашифрованной истории (2026-12-15)

- Добавлен переход из списка диалогов в нативный экран переписки; работает возврат системной кнопкой и через верхнюю навигацию, нижние вкладки закрывают открытый диалог.
- Экран запрашивает последние 50 сообщений через существующий `GET /api/v1/conversations/{id}/messages` и показывает только метаданные/состояние конвертов. Содержимое шифротекста не выводится как обычный текст.
- Отправка намеренно не включена: до завершения и проверки MLS encryption/decryption нельзя отправлять plaintext или подменять MLS фиктивным шифрованием.
- Изменения только в `android-app`; VDS, API, БД, Web/PWA и desktop не менялись.
- Коммиты: `091baf098d0d7e077c929e29edb45a8e2728b3fd` (экран/история), `806c6350b83f0922e4409473844175b09943bc85` (навигация и состояние загрузки).
- CI на последнем коммите ожидает проверки; APK не упаковывается.


### Защищённое локальное MLS-хранилище — create-once (2026-12-15)

- Добавлен JNI-вызов создания нового OpenMLS/SQLCipher store. Он использует Rust `create_new` и отказывает, если файл уже существует; существующий файл не открывается через create и не перезаписывается.
- Добавлен Android `SkyNativeMlsStoreManager`: путь внутри `noBackupFilesDir` разделён по account public ID и зарегистрированному device UUID. Ключ получается HKDF из уже сохранённого account master key и device ID; временные массивы обнуляются.
- Если файл уже есть, вызывается только `inspectExistingStore`; ошибка проверки не приводит к удалению/сбросу базы. Если локальной device identity или master key нет, операция закрывается с ошибкой и не создаёт базу.
- В настройках безопасности добавлена ручная подготовка/проверка MLS-хранилища и понятные статусы.
- Изменены только `android-app` Kotlin/Rust файлы. Никаких изменений сервера, VDS, БД, Web/PWA или desktop.
- Коммиты: `4d98264da607e24c79fd365a5792511c35f47743` (Rust JNI + preservation test), `2fbe700c751bb571218018ba9bf3f4adba2dee9b` (JNI declaration), `ea61883e92f0f9d983fbf886433e825c65ab5ea0` (store manager), `23ad4286b070940f923855d20382c5dcd76415d4` (settings UI).
- CI run `49563216056` для нового кода завершился успешно: все 12 шагов прошли. Проверка на физическом Samsung ещё не выполнена.


### 2026-12-15 — Stage 9 CI verification and Stage 10 handoff

- Branch: `native/android-kotlin-foundation-2026-12-14`; native MLS implementation checkpoint: `23ad4286b070940f923855d20382c5dcd76415d4`.
- Checked GitHub Actions run `49563216056`, job `152608391432`: **success**. All 12 substantive steps completed successfully: Android SDK/NDK and Rust setup; OpenMLS ciphersuite + SQLCipher dependency tests; OPAQUE Rust core + Android ARM64 JNI build; read-only retrieval of the pinned OPAQUE public key from the verified VDS; Gradle setup; native-only dependency guard; Kotlin unit tests and Android source compilation. No APK packaging step was run.
- Confirmed stage 9 implementation remains fail-closed: create-only SQLCipher initialization; existing database path uses inspection only; wrong key or invalid store does not trigger deletion/reset. Physical Samsung device validation is still pending.
- Updated `docs/ANDROID_NATIVE_ROADMAP.md` to record the exact successful run. Documentation commit: `c391e0f492a7c5adac9f9c1e4ba1c3cf058c34cf`.
- Stage 10 begins with persistent OpenMLS signing identity. Existing Rust storage tests already demonstrate SignatureKeyPair persistence and MLS group-state reopen, but there is not yet a production JNI/Kotlin identity lifecycle. Next work must connect stable key lookup to the account/device-scoped SQLCipher store, fail closed on missing/corrupt identity metadata, and test that restart never silently regenerates an identity. Do not start KeyPackage publication until this identity lifecycle is complete.
- Scope unchanged: only native Android branch; no Web/PWA/desktop changes, no VDS/server/database mutations, no production deployment, no APK packaging, no merge.

### 2026-12-15 — Stage 10: persistent OpenMLS signing identity

- Branch: `native/android-kotlin-foundation-2026-12-14`. Stage 9 CI remains green (`49563216056`).
- Added SQLCipher-backed `sky_mls_signing_identity` metadata and persistent OpenMLS `SignatureKeyPair` load/create logic in `android-app/native-mls/src/storage.rs`. Creation is gated by the caller; an existing store with missing metadata fails closed instead of silently generating a replacement.
- Promoted pinned `openmls_basic_credential = 0.6.0` to a runtime dependency; added JNI `ensureSigningIdentity`; Kotlin now invokes it only when the SQLCipher store was created in the same first-initialization flow, validates the Ed25519 public-key response, and reports create vs restore status in native settings.
- Added Rust tests for stable signing identity across SQLCipher reopen and for refusal to regenerate when identity metadata is absent.
- Code commits, in order: `bf3a3fd9d3ef943dba7d4494fa22168f956f03c2` (SQLCipher identity persistence), `ff8d0e0b17a9f1287ae151f270ca1bc8a9b27c98` (runtime dependency), `e7205aad04b8de377c88c6e8851aa6732c26e9db` (JNI), `be4ddc5361f11d067a2f403733ad90e1fbc81908` (Kotlin JNI declaration), `bd233f77a93edbdb6d2af3bc7c423b6b73e49061` (store manager), `9447c93ecf7fe07f41a5105f1d4804ac6cacbb62` (settings feedback + fail-closed error text), `881f26786ecd3e947e201e062b47bf56086955f0` (Rust tests), `5ebc1bc229e4eb246d8fb11329ab01dfe6818aaf` (accurate create/restore status).
- CI run `49579328061` was triggered for code HEAD `5ebc1bc229e4eb246d8fb11329ab01dfe6818aaf`; at log time it was still in progress at the native OpenMLS/SQLCipher test step. Do not mark stage 10 complete until the whole Rust/JNI/Kotlin workflow passes.
- Safety note: a SQLCipher database created by an earlier stage-9-only build, without the new identity metadata, intentionally fails closed when opened by stage 10; it is not silently assigned a new signing identity. No physical device testing or KeyPackage publication has been performed.
- No Web/PWA/desktop files, server/VDS/database/production, DNS, secrets, or APK package/release were changed. No merge to main.

### 2026-12-15 — Stage 10 CI failure and immediate correction

- CI run `49579328061` failed in the first Rust test/compile step. The compiler identified one concrete type mismatch: `SignatureKeyPair::read(...)` returns `Option`, while the implementation initially treated it as `Result` and called `.map_err(...)`.
- Corrected the missing-key conversion to `.ok_or_else(...)` in `android-app/native-mls/src/storage.rs`; no behavior change beyond correctly mapping absent signer material to the existing fail-closed error.
- Fix commit: `58edd6ee866df0284715b966dd84a1de338350b3`. New CI run `49580061345` was queued for this exact commit. Do not mark stage 10 complete until this run and all later checks pass.
- The prior failed run was not hidden or treated as success. No VDS/server/database/production, Web/PWA/desktop, APK, or main-branch changes.


### 2026-12-15 — Stage 10 CI verification and Stage 11 audit

- Branch: `native/android-kotlin-foundation-2026-12-14`.
- Checked GitHub Actions run `49580061345`, job `152668667138`: **success**. All substantive steps passed, including OpenMLS/SQLCipher tests, OPAQUE Rust + Android ARM64 JNI compilation, read-only pinned public-key retrieval from the VDS, native-only dependency guard, Kotlin unit tests and Android source compilation. No APK was packaged.
- Stage 10 persistent OpenMLS Ed25519 signer implementation on code commit `58edd6ee866df0284715b966dd84a1de338350b3` is CI-validated. Physical Samsung device validation remains pending.
- Stage 11 source audit found the native Kotlin VDS KeyPackage repository already implements authenticated publish/list/claim, digest checks and device attestation. What is missing is actual OpenMLS KeyPackage generation and a safe lifecycle binding that generated wire bytes to the persistent signer and the existing publish/claim contract. No KeyPackage was generated or published during this audit.
- The next implementation must use OpenMLS 0.9 APIs pinned in `android-app/native-mls/Cargo.toml`, persist the generated KeyPackage private state in the existing SQLCipher store, validate the public package before publication, and never publish a placeholder or fake package. It must not issue live network requests during CI.
- Scope unchanged: only native Android branch; no Web/PWA/desktop changes, no VDS/server/database mutations, no production deployment, no APK packaging, no merge to main.


### 2026-12-15 — Stage 10/11 compatibility audit: MLS signer must use registered AndroidKeyStore key

- A deeper read-only audit of `src/mls/authentication-service.ts`, `src/mls/handlers.ts`, `src/client/mls-key-package.ts`, and the native device registration code found a critical interoperability requirement: server-side MLS credential validation parses the BasicCredential identity and requires its account ID, device UUID, signing-key fingerprint, and credential signature public key to match the already registered `account_devices` record.
- The current stage-10 Rust persistence implementation generates a separate OpenMLS Ed25519 `SignatureKeyPair`. Although CI run `49580061345` passed, this separate public key cannot satisfy the existing registered-device credential contract. Therefore CI success alone is not sufficient to call stage 10 functionally complete.
- Correct design: implement an OpenMLS `Signer` adapter whose `sign()` delegates to the existing AndroidKeyStore Ed25519 alias through a narrow JNI-to-Kotlin callback. The private key remains non-exportable. Build KeyPackage BasicCredential identity using the exact existing JSON fields `version`, `accountPublicId`, `deviceId`, and `signingKeyFingerprint`; verify the package's public key equals the registered device public key before publishing.
- Existing native `SkyNativeMlsKeyPackageRepository` already implements authenticated publish/list/claim, device attestation, payload digest validation and metadata checks. Do not send live publish/claim requests during development or CI.
- No source-code change to the Web/PWA/desktop or server/VDS was made. No production/database changes, no APK packaging, no device key export/deletion/rotation, and no merge.
- Stage 10 remains open pending the hardware-backed signer adapter. Stage 11 KeyPackage generation is blocked until that compatibility is proven by native tests.


### 2026-12-15 — Stage 10 correction: AndroidKeyStore-backed OpenMLS Signer adapter started

- Reconfirmed the pinned OpenMLS Signer contract: synchronous sign(payload) -> Result<Vec<u8>, SignerError> plus signature_scheme(). The trait is object-safe and supports a custom adapter.
- Added android-app/native-mls/src/keystore_signer.rs: AndroidKeyStoreSigner holds only a JNI global reference to a Kotlin callback and delegates signing to it. It rejects empty/oversized payloads and non-64-byte Ed25519 signatures. No private-key bytes are passed to Rust.
- Registered the module in the native MLS crate.
- Added SkyNativeMlsSigningCallback.kt: resolves the existing account/device-scoped opaque handle on each call, signs through SkyDeviceSigningKeyStore, and checks that the actual AndroidKeyStore public key equals the already-registered device public key before use.
- Commits: f2935e88e20509562f004f13e3bc78081a41c953 (Rust adapter), 32078650e668ea643e616ab1ac329257596202a4 (module registration), e847526fcd653132ee1842d4ad617f4301f094b7 (Kotlin callback).
- CI run 49605658137 is queued/in progress for the native code changes. Do not treat the adapter as compile-verified until the complete workflow succeeds.
- This is the adapter foundation only: JNI invocation from the KeyPackage builder, replacement of the old standalone SQLCipher signer lifecycle, credential identity construction, KeyPackage generation/storage, and signature verification are still pending. No KeyPackage has been generated or published; no live API requests were made.
- Scope unchanged: only native Android branch; no Web/PWA/desktop/server/VDS/database/production changes, no APK packaging, no device key export/deletion/rotation, and no merge to main.


### 2026-12-15 — Stop using the incompatible standalone MLS signer in app bootstrap

- Audit confirmed SkyNativeMlsStoreManager called ensureSigningIdentity(), which generated/restored an independent Rust Ed25519 key. That key cannot satisfy the server's registered-device credential contract.
- Removed that signer creation/read operation from the app's normal MLS SQLCipher bootstrap. The manager now only creates or inspects the encrypted storage and reports its real status.
- Updated the Android settings status text so it no longer claims an MLS signing identity is ready merely because the database exists. It explicitly distinguishes storage readiness from the not-yet-integrated device signer.
- Commits: 0556010cbcadc155e725ba8e99d727246d4505f0 (remove wrong signer from bootstrap), 161840f32e23a7eb96bd17d85aad0ae6e2551dde (correct UI status).
- The legacy native ensureSigningIdentity JNI/Rust implementation remains in source but is no longer called by the app bootstrap; it must be retired or safely replaced as the adapter is wired into KeyPackage generation.
- No KeyPackages generated or published; no live API requests; no existing local identity/key/database modified. Native-only scope remains in force.


### 2026-12-15 — Native device-bound KeyPackage generation wired (not yet CI-verified)

- Added a native OpenMLS KeyPackage builder using the registered AndroidKeyStore-backed `Signer` adapter. OpenMLS creates the HPKE init/leaf private material and persists its bundle in the existing SQLCipher storage provider; only the serialized public TLS KeyPackage is returned to Kotlin.
- The MLS BasicCredential identity is serialized with exactly the server-required fields: version, accountPublicId, deviceId, signingKeyFingerprint. The builder checks the 32-byte public key against SHA-256 fingerprint before opening storage or signing.
- Added JNI entry point and Kotlin manager method. The manager re-checks device registration, local device UUID, public key and fingerprint, re-derives the existing account/device storage key, and wipes transient key buffers. No publish call is made by this method.
- Added Rust unit tests for Base64URL SHA-256 fingerprint encoding and exact credential JSON shape. Hardened the JNI signer adapter to clear Kotlin exceptions before returning OpenMLS SignerError.
- Commits: e35012788e6b7b3792ae73234d6385138047437f, 281225ede7c27636f1aaa93ab9a691c530bd310e, 6747883284784ff837dd14eb242056db73a24ccc, 8835e10f1c705ee775424591b218086158eeb2c1, ec50a86965c4ab0604fcd71eff326f88c7d8c011, 934e96831986284da4a32568282574277c830e68, f91456a320f23482ddcb3a068fc75e20b8500c10, 259aafe7b4e4557d98fb10721c3b36ef1aa5a6f0, 4e3c99cbfa057bbce8f9a3d38871f589b50ff2ed.
- Previous CI attempts were cancelled by newer pushes before compile/test steps completed. A clean run on the latest code commit is required; do not report the implementation as verified until Rust ARM64/JNI compilation and Android Kotlin compilation pass.
- No KeyPackage generation was invoked on a live account/device, no KeyPackage was published or claimed, no live MLS transport request was made, and no existing identity/key/database was modified. Web/PWA/desktop/server/VDS/database/production remain untouched; APK packaging remains stage 23.


### 2026-12-15 — CI checkpoint for KeyPackage builder

- Follow-up hardening: resolved the Android Base64 import collision in the Kotlin MLS manager and preserved fixed internal Rust error identifiers through the JNI exception boundary instead of collapsing them into a generic failure.
- Latest code commit: `a427c24191d74090b6f0f01982bca2cc03fa71d4`.
- Workflow run `49607236212` completed with failure at step 7 (`cargo test --manifest-path android-app/native-mls/Cargo.toml`): `RustCrypto::supports` was available through the `OpenMlsCrypto` trait, but the trait was not imported in `key_package.rs`. Steps 8–12 were skipped; no Android Kotlin compile or ARM64 JNI build occurred in this run.
- Corrected the missing trait import in `android-app/native-mls/src/key_package.rs`; fix commit: `9f7fd7aa7a0ca8bae8fcc75cde8ad75893f07b00`.
- Fresh CI run `49620790710` passed all 12 steps, including OpenMLS/SQLCipher Rust tests, OPAQUE Rust/ARM64 JNI compilation, read-only retrieval of the pinned OPAQUE server public key from VDS, no-Capacitor/WebView check, native envelope compatibility tests, and Kotlin Android source compilation. This workflow did not package an APK.
- Stage 10 is compile-verified but not yet end-to-end verified: KeyPackage generation has not been exercised through the AndroidKeyStore callback on a device, and no generated KeyPackage has been published. No live account/device state was changed.


### 2026-12-15 — Native MLS credential validation parity

- Tightened Rust device UUID validation to match the server's RFC 4122 UUID contract: version nibble 1–8 and RFC variant 8/9/a/b, while retaining case-insensitive hex parsing.
- Added positive and negative unit cases for canonical, uppercase, invalid-version, invalid-variant, and malformed UUIDs. This prevents native generation from accepting identities the server will reject.
- Commit: `c7551d3416603d355911c01f0200dc5bfa3e8f0b`. CI is triggered for this native-only change; no live account/device state was used.


### 2026-12-15 — Native UUID parity CI passed; isolated KeyPackage round-trip test added

- CI run `49622616019` completed successfully (job `152821745005`). All 12 substantive checks passed: OpenMLS/SQLCipher Rust tests, OPAQUE Rust + Android ARM64 JNI compilation, read-only retrieval of the pinned OPAQUE public key from the VDS, native-only dependency guard, envelope compatibility tests, and Kotlin Android source compilation. No APK was packaged.
- Added an isolated Rust test path for KeyPackage generation by generalizing the builder to accept the OpenMLS `Signer` trait object. Production JNI still supplies the existing AndroidKeyStore-backed signer; the test uses only an ephemeral software test key and a temporary SQLCipher database.
- The new test generates a device-shaped credential, deserializes and cryptographically validates the public TLS KeyPackage after reopening the encrypted store, then reads the matching stored `KeyPackageBundle` to assert that OpenMLS's private HPKE material persisted.
- Code commit: `3c03b18bd5dae2a11bcd7ea93fa867673d81655c`. A fresh CI run must pass before this test is considered verified.
- No live account/device key was used, no KeyPackage was generated for the user's account or published, and no VDS/server/database or production mutation occurred. Web/PWA/desktop untouched; APK packaging remains stage 23; no merge.


### 2026-12-15 — KeyPackage round-trip test committed and CI started

- Clarification to the preceding checkpoint: the first generalized-signer commit `3c03b18bd5dae2a11bcd7ea93fa867673d81655c` enabled test injection but did not yet contain the round-trip test body. The complete isolated test was then added in `c02de099655a12c1a36ead5082b0cdcb239a5c90`.
- The test now creates only a temporary SQLCipher database and ephemeral OpenMLS test signer; it generates a device-shaped KeyPackage, deserializes and validates its signature, reopens SQLCipher, and reads the corresponding stored KeyPackageBundle to confirm private HPKE material persisted.
- CI run `49624689511` (run 159) is executing against the complete test commit. The previous run `49624561683` was cancelled when the follow-up test commit arrived before substantive steps began; it is not counted as a pass.
- No live account/device, AndroidKeyStore alias, VDS endpoint, or production data was used or changed. No KeyPackage was published. No APK packaging or main merge.


### 2026-12-15 — KeyPackage round-trip test compile feedback and correction

- CI run `49624689511` / 159 failed in Rust step 7, before ARM64/JNI or Kotlin checks. Compiler identified three test-path issues: OpenMLS 0.9 builder requires a sized generic signer type (not `dyn Signer`), the TLS Deserialize trait must be imported through OpenMLS's re-export, and the test's direct `tls_codec` crate import was not declared.
- Corrected the builder function to be generic over `S: Signer` (production still passes AndroidKeyStoreSigner; tests pass a temporary SignatureKeyPair) and changed the Deserialize import to `openmls::prelude::tls_codec::Deserialize`. Fix commit: `e5bb79a16fc87af7b224424c9f7873e1f0c8bb20`.
- A fresh CI run on the fix commit is required. The failure was exposed by the new isolated test; no user account/device or live VDS action was involved. No APK, no production changes, no merge.


### 2026-12-15 — KeyPackage test API correction

- CI run `49625373069` failed at Rust test compilation on one assertion: OpenMLS 0.9 returns a `SignaturePublicKey` wrapper, not a byte slice. The production implementation was not implicated; the test now compares `.signature_key().as_slice()` to the ephemeral signer's public bytes.
- Fix commit: `5664a144a6f8104c6afc17121c81042396d9fc98`. A fresh CI run is required. Previous test compile corrections remain in place.
- All testing remains isolated to a temporary SQLCipher database and ephemeral test signer. No live account, AndroidKeyStore identity, VDS publishing, server/database mutation, APK packaging, or merge.


### 2026-12-15 — Isolated OpenMLS KeyPackage round-trip CI passed

- Resumed from branch `native/android-kotlin-foundation-2026-12-14`; verified branch HEAD before this documentation update: `a927c880e483854f73a8680b6ae36fbabe959d22`.
- Polled GitHub Actions run `49626388085` (job `152835241119`), whose head code commit is `5664a144a6f8104c6afc17121c81042396d9fc98`. Run completed with conclusion **success**; all 12 substantive workflow steps passed.
- The OpenMLS/SQLCipher test step passed, including `generated_key_package_is_signed_and_private_bundle_survives_sqlcipher_reopen`: a temporary encrypted DB and ephemeral software signer were used; public TLS KeyPackage bytes were deserialized and signature-validated, then the matching private KeyPackageBundle was read after reopening SQLCipher.
- OPAQUE Rust + Android ARM64 JNI compilation, read-only retrieval of the pinned OPAQUE public key from the verified VDS, native-only no-WebView/Capacitor guard, envelope compatibility tests and Kotlin Android source compilation also passed.
- The test did not use the user's account, live AndroidKeyStore alias, production data or live KeyPackage publish/claim endpoint. No KeyPackage was generated or published for the user. No APK was packaged.
- Stage 10 is now CI-verified for source compilation and isolated cryptographic persistence, but remains incomplete until the real AndroidKeyStore callback is exercised on-device. Stage 11 publishing remains gated until that device check and server-contract validation.
- Scope check: only the native Android branch and its documentation were touched. Web/PWA/desktop, VDS/server/database/production, main branch and release artifacts remain untouched.
- Next action: prepare a non-destructive on-device signer verification path using a disposable test account/device identity; never delete, rotate or revoke the user's live Keystore alias. After that, verify KeyPackage claim metadata/credential binding before enabling any publish flow.


## Native Android continuation — 2026-12-15 (OpenMLS KeyPackage validation)

- Active native branch: `native/android-kotlin-foundation-2026-12-14`.
- Inspected failed GitHub Actions run `49629742854`, job `152847287288`. The first Rust MLS test step failed to compile at `android-app/native-mls/src/key_package.rs:119`: `RustCrypto` has no `crypto()` method. All later workflow steps were skipped. This is a source/API mismatch, not a VDS or Android SDK failure.
- Corrected only that call from `validate(crypto.crypto(), ...)` to `validate(&crypto, ...)`, passing the OpenMLS `RustCrypto` implementation directly to `KeyPackageIn::validate`.
- Source fix committed as `eb1908cd23d7e6b29988147ab71b96cf02de8c2e`; changed file: `android-app/native-mls/src/key_package.rs` only.
- The previous CI failure remains a failure; the source fix is not yet CI-verified. A new workflow run has not yet been observed for this commit. Do not mark the validation as passed.
- No APK packaging, live KeyPackage generation/publication, VDS/server/database changes, Web/PWA/desktop changes, production changes, or main merge.
- Next: locate the native verification workflow and run it against `eb1908cd23d7e6b29988147ab71b96cf02de8c2e`; inspect any compile/test errors before proceeding.


## CI trigger investigation — 2026-12-15

- Located the native-only workflow at `.github/workflows/android-native-compile.yml`. It runs on pushes to this branch when `android-app/**` or the workflow file changes, and its final Gradle task is `:app:testDebugUnitTest :app:compileDebugSources` (no APK packaging).
- The workflow file comment was updated to explicitly document that it must never assemble or publish an APK. Commit: `0f92dde0eb09a2239f57a2f21c43352206819390`.
- GitHub Actions still did not return a run for the source-fix commit or the workflow-comment commit through the available run lookup. CI remains unverified; no success is claimed.
- A temporary draft PR #26 was opened to try to trigger checks. The repository's Cloudflare GitHub integration automatically created a **Preview deployment** for commit `59ab98a415b1fd4fd0ef4d7e55f41e24fbafe9c3` (deployment ID `1cc4eb2b-70b2-489d-83a9-0f1021f1931f`, workers.dev preview URL). This was unintended; PR #26 was immediately closed and was never merged. The preview is not production. Its automatic teardown after PR closure has not been verified; do not claim it was removed. No VDS, database, production Worker, or main branch change was made by the workflow itself.
- No further PRs should be opened for CI triggering because this repository's Cloudflare integration deploys PR previews. Use a push-triggered native workflow or a verified manual workflow-dispatch capability instead.



### 2026-12-15 — MLS signer callback revalidation hardening

- Re-inspected the Kotlin MLS signing callback and found that the registered Ed25519 public key was checked only when the callback object was constructed. The signing method reloaded the scoped handle but did not re-check that the current AndroidKeyStore public key still matched the registered credential.
- Hardened `SkyNativeMlsSigningCallback`: it now pins the expected device UUID and public key at construction, then re-reads the encrypted identity record and AndroidKeyStore public key immediately before every signature. A changed device identity or mismatched/missing key fails closed. The private key remains non-exportable and is never passed into Rust.
- Source commit: `07c36678b4d494e0a97120e9aa1807d4e8c0c783`; callback file blob verified as `5bb723441d968d2bc101a2ede828812c426916fe`.
- CI run `49638243903` was observed for workflow-comment commit `0f92dde0eb09a2239f57a2f21c43352206819390`; at last inspection OpenMLS/SQLCipher passed, while OPAQUE Rust + ARM64 JNI compilation was still running. A separate push-triggered run for this callback hardening commit must be checked before claiming validation.
- This is source hardening only. No live user identity was signed with, deleted, rotated, or revoked; no KeyPackage was generated or published; no APK packaging, VDS/server/database/production changes, Web/PWA/desktop changes, or main merge.



### 2026-12-15 — MLS signer callback CI and isolated JVM coverage

- Push-triggered native workflow run `49638963161` completed successfully for signer-hardening commit `07c36678b4d494e0a97120e9aa1807d4e8c0c783`. All 12 substantive steps passed, including OpenMLS/SQLCipher, OPAQUE Rust + ARM64 JNI build, read-only pinned VDS public-key retrieval, no-WebView/Capacitor guard, and Kotlin source/unit-test compilation. No APK was packaged.
- Refactored the MLS callback to inject only three narrow operations (read persisted identity, read scoped public key, sign via KeyStore) so deterministic JVM tests can verify its fail-closed behavior without AndroidKeyStore mocks or live device access. Production wiring still delegates to the existing identity store and AndroidKeyStore adapter.
- Added six JVM tests covering per-signature identity/key revalidation, changed key rejection, changed device rejection, missing identity rejection, empty/oversized payload rejection, and wiping temporary public-key bytes.
- Source commits: `7cdacc26f18388905e54331c7ca6a79af4b13386` and `dd9ce14b159a7c2d468ab30d0e1ce0b7598d8814`; test commit: `8646cb404e08fa37670d9ded5d6d337e6d26a88c`.
- The new test commit has not yet returned a workflow run from GitHub Actions lookup; therefore the six new tests are committed but not yet CI-verified. Trigger/lookup must be resolved without opening a PR (Cloudflare Preview side effects were previously observed).
- No live AndroidKeyStore identity or account was accessed; no KeyPackage was generated or published; no APK packaging, VDS/server/database/production, Web/PWA/desktop or main-branch changes.



- Follow-up CI observation: run `49641770564` was created for the new JVM callback tests (test commit `8646cb404e08fa37670d9ded5d6d337e6d26a88c`). At the latest check, checkout/JDK/Android SDK/Rust setup and step 7 (OpenMLS + SQLCipher foundation tests) had passed; step 8 (OPAQUE Rust core + ARM64 JNI build) was running. VDS read-only, Gradle and Kotlin test/compile steps had not started. Do not treat this run as passed yet. The earlier signer-hardening run `49638963161` is the completed passing run for the preceding code SHA, not the new test SHA.


### 2026-12-16 — callback JVM test correction

- CI run `49641770564` completed with failure at the final Gradle test step. The failure was isolated to `wipesTemporaryPublicKeyBytesAfterComparison`: the test returned the same mutable byte array for constructor validation and the later signing validation. The production callback correctly zeroed the first buffer, so the test accidentally supplied an already-zeroed buffer on the second read.
- Corrected the test to return a fresh public-key byte buffer for each read and assert that each buffer is zeroed after its comparison. Production callback code and AndroidKeyStore behavior were not weakened or changed.
- Test fix commit: `9af16823c691e32e383057c12afaa4d3b1f84554`; updated test blob: `bfe97af1e732ad64725333b8904b93b1017e0f2d`.
- New push-triggered CI run `49730116812` is queued/in progress for exactly this commit. No pass claim until all steps finish. No live identity, KeyPackage publishing, APK packaging, VDS/server/database/production, Web/PWA/desktop or main-branch changes.

## 2026-12-16 — Stage 10 callback test gate passed

- Verified GitHub Actions run `49730116812` on code/test commit `9af16823c691e32e383057c12afaa4d3b1f84554`: job `153193969573` completed with success; all 12 substantive steps passed.
- Passed: OpenMLS/SQLCipher tests; OPAQUE Rust and Android ARM64 JNI build; read-only pinned VDS public-key retrieval; no-WebView/Capacitor guard; six Kotlin/JVM signer-callback tests; Android source compilation. No APK packaging step was run.
- Callback tests cover per-signature identity/key revalidation, rejection of changed/missing identity or key, invalid payload rejection before identity access, and zeroing temporary public-key buffers.
- Documentation checkpoint recorded separately in commit `12c80250750085e0f5df6143fa2871dcf98c72f2`.
- Stage 10 is still open pending a real AndroidKeyStore signing test on a disposable device/emulator. Do not touch the user's live aliases, account identity, or local MLS store.
- Stage 11 publish/list/claim remains gated. No live KeyPackage generated/published. No server/VDS/database/production, Web/PWA/desktop, PR, merge, or APK changes.
- Next safe task: inspect the native test/device harness and available emulator CI capability; if unavailable, record the device-validation blocker and continue with isolated, non-live KeyPackage lifecycle tests. Any live publish requires explicit approval.

## 2026-12-16 — Functional native chat priority and isolated MLS message round-trip

- User clarified the immediate required outcome: a functional Android conversation, at minimum sending and receiving messages. Reprioritized implementation toward stages 12–14 (MLS group lifecycle, application-message encryption/decryption, history/receipts). Stage 10 device-only validation remains necessary but will not block isolated MLS engine work. Stage 11 live KeyPackage publishing remains gated.
- Source commit `645942d8b28140fb20a5a16359450e68ac23b86f` adds a two-member OpenMLS application-message round-trip test to `android-app/native-mls/src/storage.rs`.
- Test design: separate temporary SQLCipher databases for Alice and Bob; ephemeral software signers only; create Alice group; add Bob using an OpenMLS KeyPackage and Welcome; encrypt an application message with Alice; process and decrypt with Bob; compare exact plaintext bytes. Only temporary test DBs are removed.
- Push CI run `49734645625` for source commit `645942d8b28140fb20a5a16359450e68ac23b86f` is in progress at the time of this log. Do not claim pass until complete.
- This test does not yet implement production JNI group creation/join/send/receive or connect the Android composer to transport. It is an isolated engine validation step, not a finished chat.
- No live account or AndroidKeyStore alias touched; no live KeyPackage generated/published; no APK packaged; no PR, merge, deployment, Web/PWA/desktop/server/VDS/database/production changes.
- Next implementation: after CI result, build native OpenMLS group lifecycle and application-message JNI operations using the existing AndroidKeyStore signer callback and SQLCipher provider, then wire those operations into the existing authenticated MLS delivery transport and native conversation screen.

## 2026-12-16 — MLS application-message negative security checks

- Extended the isolated two-member OpenMLS application-message test with two negative checks: the same authenticated application message cannot be processed twice (replay rejection), and a one-bit-modified serialized message cannot be authenticated/decrypted.
- Source commit: `8f0a1e2cd13ddd1c2540be1a4d14bdd2c479a1f8`.
- Parent round-trip CI run `49734645625` was still running when this test extension was committed; the extension itself is awaiting a push-triggered CI result.
- These are isolated engine tests only. No live account, AndroidKeyStore alias, VDS delivery, live KeyPackage publication, APK, production/server/database, Web/PWA/desktop, PR, or main-branch change.

## 2026-12-16 — MLS group persistence across app restart

- Extended the isolated two-member MLS test to capture the common group ID, close both OpenMLS providers, reopen both SQLCipher databases, and reload Alice's and Bob's MlsGroup state using MlsGroup::load before the application-message exchange.
- This validates that the group state needed for future conversation send/receive survives a process/database reopen, not just an in-memory test.
- Source commit: `731e1b255bf16297b5f7a00eaf74890220fd54e0`.
- CI run `49735201564` is running for this exact source commit. The previous run `49735118439` was cancelled by the workflow's cancel-in-progress behavior after a newer source push; it is not a pass/fail result for the later code.
- No live account or AndroidKeyStore alias touched; no live KeyPackage generated/published; no APK, PR, merge, deployment, Web/PWA/desktop/server/VDS/database/production changes.

## 2026-12-16 — Native MLS group engine, JNI, transport and composer wiring

- Added `android-app/native-mls/src/group.rs` with native OpenMLS operations to create a group and add a validated recipient KeyPackage, join from a Welcome, encrypt application messages, and authenticate/decrypt incoming application messages. Signing is delegated to the existing AndroidKeyStore callback; group and HPKE state remains in the existing SQLCipher store.
- Added immutable conversation-ID to MLS GroupId mapping inside the same SQLCipher database. Existing mappings cannot be silently replaced. Added an isolated persistence/conflict test.
- Exposed group lifecycle and application-message operations through JNI and declared the matching Kotlin native methods. `SkyNativeMlsStoreManager` now provides account/device-scoped wrappers and reuses the registered device signer callback. Added a bounded `SKYMLS1` frame parser for group ID, Commit and Welcome.
- Added an isolated Rust integration test for KeyPackage validation, group creation, Welcome join, application-message encryption/decryption, and replay rejection.
- Added `SkyNativeMlsConversationRepository`: it claims an already-published recipient KeyPackage, creates a direct MLS group, routes the Welcome only to that recipient through the existing authenticated delivery API, encrypts outgoing application messages before transport, and processes/acks incoming Welcome/application deliveries. It does not publish this device's KeyPackage.
- Connected the native conversation screen to MLS delivery receive, native encryption and send. The screen now renders plaintext only after successful native MLS decryption; no plaintext fallback or legacy-envelope display was added.
- Source checkpoint containing these changes: `924d7debb6447a4f03ebd24ada5abfb6c081cf28`. The latest push-triggered CI run `49736711470` is in progress; no pass claim until it completes.
- Known remaining work: encrypted local conversation history/restore after app restart; handling incoming MLS proposals/commits and group membership changes; disposable-device AndroidKeyStore end-to-end validation; explicit approval before any live KeyPackage publication. The current conversation path depends on the recipient already having a published KeyPackage. APK packaging remains Stage 23.
- No live account or AndroidKeyStore alias touched; no live KeyPackage generated/published; no server/VDS/database/production, Web/PWA/desktop, PR, merge, deployment, or APK changes.


## 2026-12-16 — OpenMLS group-engine compile correction

- CI run `49736711470` exposed a compile error in `android-app/native-mls/src/group.rs`: the `OpenMlsCrypto` trait was not imported for the ciphersuite capability call, and two test-only imports were unused.
- Corrected the import list and removed the unused imports. No MLS behavior or account/identity state was changed.
- Fix commit: `57dfa14ef04a5027a4e35df3fa532f4b9206af52`.
- Replacement CI run `49743918830` is running for this exact commit. OpenMLS/SQLCipher test step completed successfully; OPAQUE + ARM64 JNI compilation is currently in progress. VDS read-only and Kotlin compile steps have not yet run.
- No live identity/AndroidKeyStore alias touched; no live KeyPackage generated/published; no APK, PR, merge, deployment, Web/PWA/desktop/server/VDS/database/production changes.


## 2026-12-16 — Stage 12–14: encrypted local conversation history

- Added an additive SQLCipher table for native MLS conversation messages, keyed by conversation and client message ID.
- Added idempotent persistence with conflict detection; message bodies are bounded to 64 KiB and history reads are capped at 500 rows in stable chronological order.
- Added isolated Rust tests for encrypted-store persistence, duplicate retry, conflicting ID rejection, invalid payload limits, and wrong-key failure.
- Exposed save/load through JNI using a strict bounded SKYH1 binary frame; temporary plaintext buffers are zeroized after native persistence/serialization.
- Added Kotlin store-manager integration and strict frame decoder.
- Native MLS conversation repository now persists outgoing messages only after transport acceptance, persists incoming plaintext only after MLS authentication and before delivery acknowledgement, and reloads history from SQLCipher when opening the conversation. The delivery cursor remains only a transport optimization.
- Commits: `300ca2974a789517b8d5be8e11d5e7c5928aa148`, `72e1a76b9481fee2705c414b50a3a43988fcecfa`, `f50d4f2f2742477b416371ed02a297b55413a3f8`, `46a2903b90e61363cf4c644f51c10bffd1810c88`, `22cded4a9a46c4e9daa57b0f12cc54f5ea4aa398`, `b453b08278e2c7695fc311f6145785b1d99b67c0`, `e37215cd24d976b029213eaf16b094a382d09e72`.
- Prior CI run `49743918830` passed all 12 checks, including Kotlin source compilation, for its exact earlier head `57dfa14ef04a5027a4e35df3fa532f4b9206af52`. The history changes above were committed afterward; no CI result for these newer commits has been confirmed yet. No APK was built.


## 2026-12-16 — Native history Kotlin compile correction

- Fresh native workflow run `49745242455` tested code commit `e37215cd24d976b029213eaf16b094a382d09e72`. OpenMLS/SQLCipher, OPAQUE Rust + ARM64 JNI compilation, read-only verified VDS OPAQUE pin retrieval, and the no-WebView/Capacitor guard all passed.
- The final Gradle Kotlin compilation failed with one compiler error: `SkyNativeMlsStoreManager.kt:282:13 Unresolved reference 'SkyNativeMlsStoredHistoryMessage'`.
- Inspected the manager and frame decoder: `SkyNativeMlsHistoryFrame.decodeAndErase()` already returns `List<SkyNativeDecryptedMlsMessage>`; the manager's declared return type was a stale/nonexistent symbol.
- Corrected only `android-app/app/src/main/kotlin/com/sky/messenger/android/SkyNativeMlsStoreManager.kt` to return `List<SkyNativeDecryptedMlsMessage>`. Source commit: `e92c40f7220dcaecb819bb0182a71c5ee0c40421`; the commit changes exactly that one Kotlin file.
- Confirmed the fix was read back from GitHub (blob `e1a8a2e6e0122e570aeccb0079d8e56dcfd6a23b`) and no longer contains the stale type.
- New push-triggered native CI run `49746180947` is active for exact fix commit `e92c40f7220dcaecb819bb0182a71c5ee0c40421`. Do not mark the Kotlin compile/history block verified until the run completes successfully.
- No APK packaging, live KeyPackage generation/publication, live AndroidKeyStore alias/account mutation, PR, merge, deployment, Web/PWA/desktop, server/VDS/database/production or `main` changes.
- Next: verify run `49746180947`; if successful, add Kotlin unit tests for the strict SQLCipher history-frame decoder and continue with MLS control-message policy. Incoming Proposal/Commit remain unacknowledged until their authorization and state-transition rules are implemented and tested.


## 2026-12-16 — Native history frame regression tests

- Prior correction commit `e92c40f7220dcaecb819bb0182a71c5ee0c40421` completed native CI run `49746180947`: **success**. The run passed all 20 OpenMLS/SQLCipher tests, all 3 OPAQUE Rust tests, ARM64 JNI compilation for both native libraries, read-only retrieval of the pinned OPAQUE public key from the verified VDS, the no-WebView/Capacitor guard, and Gradle `testDebugUnitTest` + `compileDebugSources` (`BUILD SUCCESSFUL`). No APK was packaged.
- Added five JVM regression tests in `SkyNativeMlsHistoryFrameTest.kt`: valid history decode and input-buffer erasure, malformed UTF-8 rejection, truncated-frame rejection, trailing-byte rejection, and invalid magic / excessive count rejection. Every negative test also verifies the supplied input frame is zeroed.
- Corrected the conversation UI's MLS-control error mapping in `MainActivity.kt`: the repository throws `SkyNativeMlsTransportException`, not `SkyNativeMlsKeyPackageException`, for the deliberately unsupported control-packet path. The UI now shows the specific “group update handler is being connected” state instead of the generic receive failure.
- Code commit: `da9814a0c8100aad125931961301aec73d32861b`; changes exactly `MainActivity.kt` and the new history-frame test file. Both files were read back from GitHub after the branch ref update.
- Push-triggered native CI run `49747159705` is active for exact code commit `da9814a0c8100aad125931961301aec73d32861b`. Do not mark the new Kotlin tests verified until this run completes successfully.
- Proposal / Commit packets remain intentionally unacknowledged. Do not mark MLS control-message handling complete or add a blind acknowledgement path; OpenMLS processing needs application-policy inspection and sender credential validation before state merge/ack.
- No live KeyPackage publish, no live identity/alias/account mutation, no APK packaging, no PR/merge/deployment, and no Web/PWA/desktop/server/VDS/database/production/main changes.
- Next: verify run `49747159705`. If successful, continue the control-message design by checking the exact OpenMLS 0.9 processing APIs and the existing authentication/authorization contract; keep unsupported packets unacknowledged until both cryptographic and application policy checks are implemented.


## 2026-12-16 — Signed native MLS credential-validation client

- Added `SkyNativeMlsCredentialValidationRepository.kt` with the exact native JSON contract for the existing `POST /api/v1/mls/credentials/validate-batch` endpoint. Requests are signed with `SkyNativeDeviceRegistrationRepository.signedRequestHeaders()`, which binds method, exact path and SHA-256 body digest to the registered non-exportable AndroidKeyStore signing key.
- Added bounded/canonical base64url credential payload encoding: batch size 1–32, BasicCredential identity at most 6 KiB, Ed25519 public key exactly 32 bytes. No private MLS key, account secret, or Keystore private material is sent.
- Added four JVM payload tests: exact wire JSON, stable multi-credential ordering, invalid batch sizes, and invalid identity/public-key lengths. Corrected the order assertion in commit `ddeb2a750e8133b3f305c23a6bb2e9aca50e0978`.
- Implementation commit: `b0771855bd197dc4a59cb1543df4a454f00e747b`; test correction commit: `ddeb2a750e8133b3f305c23a6bb2e9aca50e0978`. Both files were read back from GitHub after commit.
- Native CI `49748448767` is active for exact code/test head `ddeb2a750e8133b3f305c23a6bb2e9aca50e0978`; do not mark the new client/tests verified until the run completes successfully.
- The validator is intentionally not invoked against the live VDS yet. A signed request consumes a device nonce; development should validate the payload and build in CI without spending a live nonce from the user's account.
- This is a standalone client, not yet wired into inbound message processing. Do not claim MLS sender validation is active for chat messages until credential material is safely extracted from the native group state and retry/ratchet handling is designed. In particular, a transient registry outage after decrypt must not strand a delivery or advance a ratchet without a durable retry record.
- No server/VDS/API contract changes, no live request, no KeyPackage publication, no live account/device/Keystore mutation, no APK, no PR/merge/deployment, no Web/PWA/desktop/production/main changes.
- Next: verify CI `49748448767`; then implement a tested native sender-credential extraction frame and a durable pending-validation/retry decision before connecting the validator to acknowledgements. For Proposal/Commit, preserve OpenMLS's two-phase rule: inspect/authorize proposals, persist approved pending proposals, inspect staged commits, then merge only after application policy passes.


### Credential validator request-size correction — 2026-12-16

- Matched the native payload serializer to the server handler's `MAX_REQUEST_BYTES = 32 * 1024` limit. The earlier helper enforced the 6 KiB per-identity limit but could still build a multi-credential JSON body larger than the server's request ceiling.
- Added a fifth JVM test proving oversized aggregate JSON payloads are rejected before network submission.
- Fix commit: `370912d434f2750e1cf56784f51449757d6c7268`. Source and test blobs were read back from GitHub after commit; the source now enforces the 32 KiB aggregate limit and the test suite contains five cases.
- New push-triggered CI run `49748950118` is queued for the exact fix commit. Run `49748448767` was for the previous test-only head and must not be used to certify the aggregate-size correction.
- No live VDS call was made; no user device nonce was consumed. The validator remains unconnected to inbound chat processing pending sender-metadata extraction and durable retry/ratchet handling.


## 2026-12-16 — Native authenticated sender credential frame

- Native credential validation client aggregate-size correction passed CI run `49748950118` for exact code head `370912d434f2750e1cf56784f51449757d6c7268`. All native MLS/SQLCipher and OPAQUE checks, both ARM64 JNI builds, read-only verified VDS OPAQUE pin retrieval, native-only dependency guard, and Gradle tests/source compilation completed successfully.
- Added a test-only/standalone native extraction path in `group.rs` to decrypt a current-epoch MLS application message and return an SKYA1 frame containing the exact SKY BasicCredential identity, its 32-byte Ed25519 signature public key, and authenticated plaintext.
- Before returning the frame, the extractor checks current epoch, member sender type, leaf/member index, credential equality with OpenMLS' processed credential, BasicCredential type, identity schema and bounds, device/account/fingerprint shape, and SHA-256 fingerprint equality against the public signing key.
- Added JNI and Kotlin StoreManager declarations plus a strict Kotlin SKYA1 frame decoder that zeroizes its input and temporary/owned buffers. This is intentionally not called from the live receive/ack path.
- Added isolated Rust round-trip assertions to the existing two-member Alice/Bob OpenMLS test and four JVM frame decoder tests (valid decode/zeroization, malformed UTF-8, truncated/trailing data, oversized identity/empty plaintext).
- Code commit: `62700f9912fac3c4968a105eefef422b016da56e`; exact six file blobs were read back from GitHub after branch update. CI run `49750269759` is active for this exact head; do not mark the extractor verified until it completes successfully.
- Current limitation: sender extraction supports only current-epoch Member application messages. Historical epochs and external senders are rejected. The helper is deliberately unintegrated because `process_message` consumes MLS ratchet state; connecting a network validation request directly afterward could strand the message on transient VDS failure. A durable local pending-validation/retry design must precede integration/ack.
- No live VDS credential validation request, no live device nonce consumed, no live KeyPackage publish, no current identity/Keystore mutation, no APK, no PR/merge/deployment, no Web/PWA/desktop/server/VDS/database/production/main changes.
- Next: verify CI `49750269759`; if successful, design a durable SQLCipher validation-pending record keyed to delivery ID/digest and the extracted SKYA1 frame, with idempotent retry/ack rules. Only then connect credential validation to incoming application messages. Proposal/Commit still require a separately authorized two-phase path and remain unacknowledged.
