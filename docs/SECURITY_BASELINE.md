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

Текущая основа авторизации не является независимым аудитом, а клиентская защита и восстановление ещё не реализованы.
