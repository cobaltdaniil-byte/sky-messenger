#!/usr/bin/env python3
"""Private API for MAJESTIC GOVERNMENT. Standard-library only."""
from __future__ import annotations

import hashlib
import hmac
import http.cookies
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = os.environ.get("MAJESTIC_BIND", "127.0.0.1")
PORT = int(os.environ.get("MAJESTIC_PORT", "8765"))
DB_PATH = Path(os.environ.get("MAJESTIC_DB_PATH", "/var/lib/majestic-government/app.sqlite3"))
KNOWLEDGE_PATH = Path(os.environ.get("MAJESTIC_KNOWLEDGE_PATH", "/var/lib/majestic-government/legal-corpus.json"))
SESSION_TTL = 7 * 24 * 60 * 60
MAX_BODY = 64 * 1024
CATEGORIES = {"laws", "usss", "criminal", "administrative"}
RATE_LIMITS: dict[str, list[float]] = {}
RATE_LOCK = threading.Lock()


def connect_db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    return conn


def init_db() -> None:
    with connect_db() as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
            CREATE TABLE IF NOT EXISTS legal_articles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL,
                law_title TEXT NOT NULL,
                article TEXT NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL,
                UNIQUE(category, law_title, article)
            );
            CREATE INDEX IF NOT EXISTS legal_category ON legal_articles(category);
            """
        )
    import_knowledge_file()


def import_knowledge_file() -> None:
    """Load an administrator-provided JSON corpus without exposing its file path."""
    if not KNOWLEDGE_PATH.is_file():
        return
    try:
        raw = json.loads(KNOWLEDGE_PATH.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        print("MAJESTIC_KNOWLEDGE_IMPORT=invalid_json", flush=True)
        return
    if not isinstance(raw, list):
        print("MAJESTIC_KNOWLEDGE_IMPORT=expected_array", flush=True)
        return
    now = int(time.time())
    accepted = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        category = str(item.get("category", "")).strip().lower()
        law_title = str(item.get("law_title", "")).strip()[:180]
        article = str(item.get("article", "")).strip()[:80]
        title = str(item.get("title", "")).strip()[:240]
        body = str(item.get("body", "")).strip()[:30000]
        source = str(item.get("source", "")).strip()[:240]
        if category not in CATEGORIES or not law_title or not article or not body:
            continue
        accepted.append((category, law_title, article, title, body, source, now))
    with connect_db() as db:
        db.execute("DELETE FROM legal_articles")
        db.executemany(
            """INSERT INTO legal_articles
               (category, law_title, article, title, body, source, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            accepted,
        )
    print("MAJESTIC_KNOWLEDGE_ARTICLES=" + str(len(accepted)), flush=True)


def password_hash(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=64)
    return "scrypt$16384$8$1$" + salt.hex() + "$" + digest.hex()


def password_matches(password: str, encoded: str) -> bool:
    try:
        kind, n, r, p, salt_hex, digest_hex = encoded.split("$", 5)
        if kind != "scrypt":
            return False
        digest = hashlib.scrypt(
            password.encode("utf-8"),
            salt=bytes.fromhex(salt_hex),
            n=int(n), r=int(r), p=int(p),
            dklen=len(bytes.fromhex(digest_hex)),
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def limited(key: str, limit: int, window: int = 60) -> bool:
    now = time.time()
    with RATE_LOCK:
        bucket = [stamp for stamp in RATE_LIMITS.get(key, []) if now - stamp < window]
        if len(bucket) >= limit:
            RATE_LIMITS[key] = bucket
            return False
        bucket.append(now)
        RATE_LIMITS[key] = bucket
        if len(RATE_LIMITS) > 5000:
            for old_key in list(RATE_LIMITS)[:1000]:
                if not RATE_LIMITS[old_key] or now - RATE_LIMITS[old_key][-1] >= window:
                    RATE_LIMITS.pop(old_key, None)
        return True


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def clean_user(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "displayName": row["display_name"],
    }


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    with connect_db() as db:
        db.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
        db.execute(
            "INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (token_hash(token), user_id, now + SESSION_TTL, now),
        )
    return token


def user_from_session(token: str | None):
    if not token:
        return None
    now = int(time.time())
    with connect_db() as db:
        row = db.execute(
            """SELECT users.id, users.username, users.display_name
               FROM sessions JOIN users ON users.id = sessions.user_id
               WHERE sessions.token_hash = ? AND sessions.expires_at > ?""",
            (token_hash(token), now),
        ).fetchone()
    return row


def legal_matches(situation: str, limit: int = 12) -> list[sqlite3.Row]:
    terms = set(re.findall(r"[a-zа-яё0-9]{3,}", situation.lower()))
    stop = {
        "когда", "если", "который", "которая", "которые", "чтобы", "после",
        "перед", "этого", "этим", "также", "очень", "просто", "сейчас",
        "человек", "люди", "лицо", "лицом", "было", "были", "есть",
        "the", "and", "that", "with", "from",
    }
    terms -= stop
    if not terms:
        return []
    with connect_db() as db:
        rows = db.execute(
            "SELECT category, law_title, article, title, body, source FROM legal_articles"
        ).fetchall()
    scored = []
    for row in rows:
        text = (row["law_title"] + " " + row["article"] + " " + row["title"] + " " + row["body"]).lower()
        score = sum(text.count(term) * (2 if term in row["title"].lower() else 1) for term in terms)
        if score:
            scored.append((score, row))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [row for _, row in scored[:limit]]


class Handler(BaseHTTPRequestHandler):
    server_version = "MajesticGovernmentAPI/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # Never log request bodies, passwords, or spoken situations.
        print("MAJESTIC_API " + (fmt % args), flush=True)

    def send_json(self, status: int, data: dict, headers: dict | None = None):
        payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        if headers:
            for key, value in headers.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def read_json(self) -> dict:
        if self.headers.get("Content-Length") is None:
            raise ValueError("Пустой запрос.")
        try:
            length = int(self.headers["Content-Length"])
        except ValueError as exc:
            raise ValueError("Некорректный размер запроса.") from exc
        if length < 1 or length > MAX_BODY:
            raise ValueError("Слишком большой запрос.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeError, json.JSONDecodeError) as exc:
            raise ValueError("Не удалось прочитать данные запроса.") from exc
        if not isinstance(data, dict):
            raise ValueError("Ожидался объект JSON.")
        return data

    def request_origin_valid(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        try:
            parsed = urllib.parse.urlparse(origin)
            return parsed.scheme == "https" and parsed.netloc.lower() == self.headers.get("Host", "").lower()
        except ValueError:
            return False

    def client_key(self, suffix: str) -> str:
        # X-Real-IP is set by the trusted local Nginx reverse proxy.
        ip = self.headers.get("X-Real-IP") or self.client_address[0]
        return ip + ":" + suffix

    def cookie_token(self) -> str | None:
        raw = self.headers.get("Cookie", "")
        cookie = http.cookies.SimpleCookie()
        try:
            cookie.load(raw)
        except http.cookies.CookieError:
            return None
        morsel = cookie.get("mg_session")
        return morsel.value if morsel else None

    def require_user(self):
        user = user_from_session(self.cookie_token())
        if not user:
            self.send_json(401, {"error": "Для доступа необходимо войти в аккаунт."})
            return None
        return user

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        if path == "/api/auth/me":
            user = self.require_user()
            if user:
                self.send_json(200, {"user": clean_user(user)})
            return
        if path.startswith("/api/library/"):
            user = self.require_user()
            if not user:
                return
            category = path.rsplit("/", 1)[-1]
            if category not in CATEGORIES:
                self.send_json(404, {"error": "Раздел не найден."})
                return
            with connect_db() as db:
                rows = db.execute(
                    """SELECT law_title, article, title, body, source
                       FROM legal_articles WHERE category = ?
                       ORDER BY law_title, article""",
                    (category,),
                ).fetchall()
            self.send_json(200, {"articles": [dict(row) for row in rows]})
            return
        self.send_json(404, {"error": "Маршрут не найден."})

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        if not self.request_origin_valid():
            self.send_json(403, {"error": "Запрос отклонён проверкой источника."})
            return
        if path == "/api/auth/register":
            if not limited(self.client_key("register"), 5):
                self.send_json(429, {"error": "Слишком много попыток регистрации. Повторите позже."})
                return
            self.register()
            return
        if path == "/api/auth/login":
            if not limited(self.client_key("login"), 10):
                self.send_json(429, {"error": "Слишком много попыток входа. Повторите позже."})
                return
            self.login()
            return
        if path == "/api/auth/logout":
            user = self.require_user()
            if not user:
                return
            token = self.cookie_token()
            with connect_db() as db:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))
            self.send_json(200, {"ok": True}, {
                "Set-Cookie": "mg_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict",
            })
            return
        if path == "/api/assistant":
            user = self.require_user()
            if not user:
                return
            if not limited("assistant-user:" + str(user["id"]), 12):
                self.send_json(429, {"error": "Лимит запросов помощнику: 12 обращений в минуту."})
                return
            self.ask_assistant()
            return
        self.send_json(404, {"error": "Маршрут не найден."})

    def register(self):
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        username = str(data.get("username", "")).strip()
        display_name = str(data.get("displayName", "")).strip()
        password = str(data.get("password", ""))
        if not re.fullmatch(r"[A-Za-z0-9._-]{3,32}", username):
            self.send_json(400, {"error": "Логин: от 3 до 32 символов — латинские буквы, цифры, точка, дефис или подчёркивание."})
            return
        if not display_name or len(display_name) > 50:
            self.send_json(400, {"error": "Укажите имя для отображения (до 50 символов)."})
            return
        if len(password) < 10 or len(password) > 128:
            self.send_json(400, {"error": "Пароль должен содержать от 10 до 128 символов."})
            return
        now = int(time.time())
        try:
            with connect_db() as db:
                cursor = db.execute(
                    "INSERT INTO users(username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
                    (username, display_name, password_hash(password), now),
                )
                user_id = cursor.lastrowid
                row = db.execute(
                    "SELECT id, username, display_name FROM users WHERE id = ?", (user_id,)
                ).fetchone()
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "Этот логин уже занят."})
            return
        token = create_session(user_id)
        self.send_json(201, {"user": clean_user(row)}, {
            "Set-Cookie": f"mg_session={token}; Path=/; Max-Age={SESSION_TTL}; HttpOnly; Secure; SameSite=Strict",
        })

    def login(self):
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        with connect_db() as db:
            row = db.execute(
                "SELECT id, username, display_name, password_hash FROM users WHERE username = ? COLLATE NOCASE",
                (username,),
            ).fetchone()
        if not row or not password_matches(password, row["password_hash"]):
            self.send_json(401, {"error": "Неверный логин или пароль."})
            return
        token = create_session(row["id"])
        self.send_json(200, {"user": clean_user(row)}, {
            "Set-Cookie": f"mg_session={token}; Path=/; Max-Age={SESSION_TTL}; HttpOnly; Secure; SameSite=Strict",
        })

    def ask_assistant(self):
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        situation = str(data.get("situation", "")).strip()
        if len(situation) < 8 or len(situation) > 12000:
            self.send_json(400, {"error": "Опишите ситуацию подробнее (от 8 до 12 000 символов)."})
            return
        api_key = os.environ.get("MAJESTIC_AI_API_KEY", "").strip()
        api_url = os.environ.get("MAJESTIC_AI_API_URL", "https://api.openai.com/v1/chat/completions").strip()
        model = os.environ.get("MAJESTIC_AI_MODEL", "").strip()
        if not api_key or not model:
            self.send_json(503, {"error": "ИИ-помощник подготовлен, но пока не подключён языковой AI-сервис. После добавления законов настроим защищённое подключение."})
            return
        matches = legal_matches(situation)
        if not matches:
            self.send_json(200, {
                "answer": "В загруженной базе пока не найдено положений, которые можно уверенно сопоставить с описанием. Уточните действия, участников, обстоятельства и имеющиеся доказательства.",
                "references": [],
            })
            return
        excerpts = []
        refs = []
        for item in matches:
            ref = f'{item["law_title"]}, статья {item["article"]}'
            if item["title"]:
                ref += f' — {item["title"]}'
            refs.append(ref)
            excerpts.append(
                f'[{item["category"].upper()}] {ref}\n'
                f'Источник: {item["source"] or "предоставленный корпус законов"}\n'
                f'{item["body"]}'
            )
        system_prompt = (
            "Ты — внутренний помощник для ролевой игры Majestic RP. Анализируй только факты из описания "
            "и предоставленные ниже тексты игровых законов. Не используй реальные законы и внешние знания. "
            "Не придумывай статьи, части, санкции или полномочия. Для каждого вывода укажи точное название "
            "документа, статью и часть только если она прямо есть в источнике, затем коротко процитируй "
            "или перескажи основание. Отделяй подтверждённые совпадения от предположительных. Если данных "
            "мало или возможно несколько квалификаций — задай конкретные уточняющие вопросы и не делай "
            "категоричного вывода. Если подходящей нормы в переданном корпусе нет, прямо так и скажи. "
            "В конце перечисли, какие факты или доказательства нужно уточнить. Это игровой RP-инструмент."
        )
        payload = {
            "model": model,
            "temperature": 0.1,
            "messages": [
                {"role": "system", "content": system_prompt + "\n\nПОЛОЖЕНИЯ ИЗ БАЗЫ:\n" + "\n\n---\n\n".join(excerpts)},
                {"role": "user", "content": situation},
            ],
        }
        request = urllib.request.Request(
            api_url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                result = json.loads(response.read(2 * 1024 * 1024).decode("utf-8"))
            answer = result["choices"][0]["message"]["content"]
            if not isinstance(answer, str) or not answer.strip():
                raise ValueError("Empty model response")
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError, KeyError, IndexError, UnicodeError, json.JSONDecodeError):
            self.send_json(502, {"error": "Не удалось получить ответ AI-сервиса. Попробуйте ещё раз позже."})
            return
        self.send_json(200, {"answer": answer.strip(), "references": refs})

    def do_OPTIONS(self):
        self.send_json(405, {"error": "Метод не поддерживается."})


def main():
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print(f"MAJESTIC_API_LISTENING={HOST}:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
