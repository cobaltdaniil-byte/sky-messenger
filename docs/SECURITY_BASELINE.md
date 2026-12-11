# SKY — база безопасности

1. Репозиторий приватный.
2. Реальные секреты, токены, пароли, телефоны и приватные ключи не коммитятся.
3. Не логировать request bodies, логины, пароли, OPAQUE payloads, recovery words, телефоны или содержимое профиля.
4. Не хранить plaintext пароль: OPAQUE registration flow.
5. Не хранить plaintext логин: keyed HMAC index с отдельным Worker Secret.
6. Не хранить plaintext телефон: только внутри клиентского зашифрованного private profile envelope.
7. Не хранить открытую телефонную книгу.
8. OPAQUE server setup, HMAC index secret и owner bootstrap token должны быть независимыми секретами.
9. OPAQUE server public key необходимо закрепить в клиенте; доверие к непроверенному ключу из ответа сервера запрещено.
10. Неизвестный логин использует dummy OPAQUE record, чтобы /login/start не возвращал явный признак существования аккаунта.
11. Регистрация закрыта без D1, OPAQUE secrets и первого owner bootstrap.
12. Сессии: случайный 256-битный токен, в D1 только SHA-256 hash, cookie Secure/HttpOnly/SameSite=Strict.
13. Изменяющие запросы проверяют same-origin Origin; wildcard CORS запрещён.
14. Rate-limit keys — HMAC IP, исходный IP не сохраняется в rate-limit таблице.
15. Никакая криптографическая функция не объявляется production-ready до тестов и независимого review.
16. Любая будущая E2EE должна быть проверена на Android, iPhone, серверных хранилищах и логах.

17. PWA CSP оставляет `script-src 'self'` и разрешает только узкий `'wasm-unsafe-eval'`, необходимый для OPAQUE WebAssembly. Не добавлять общий `'unsafe-eval'` или `'unsafe-inline'` ради криптографической библиотеки.
18. OPAQUE browser runtime, зашифрованные key envelopes и локальная зашифрованная device identity должны проходить Chromium E2E; пароль, телефон и recovery phrase не должны попадать в API request bodies.
19. Запоминание браузера хранит только неэкспортируемый account master CryptoKey в IndexedDB и account-bound proof; пароль, OPAQUE export key и recovery phrase не сохраняются. На старте сначала проверяется серверная HttpOnly cookie, затем локальный proof и device identity.
20. Ручной logout удаляет remembered key текущего аккаунта. Потеря/отзыв/истечение cookie запрещает автоматическое восстановление доступа к серверным API.
21. Неэкспортируемый CryptoKey не является защитой от XSS/same-origin script compromise: код того же origin может вызывать операции с ключом. Доверенное хранение разрешено только как осознанная опция личного браузера.

Текущая защита клиентских ключей и вход проверены частично end-to-end на Chromium, включая автоматическое восстановление cookie-сессии + неэкспортируемого account key после reload, явный logout и device-key restore. Это не заменяет полное восстановление после потери всех устройств, Android/iPhone native testing, threat-model review и независимый security audit.
