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
AUDIO_MAX_BODY = 18 * 1024 * 1024
AUDIO_CONTENT_TYPES = {
    "audio/webm", "audio/mp4", "audio/ogg", "audio/wav",
    "audio/mpeg", "audio/aac", "audio/3gpp",
}
CATEGORIES = {"laws", "usss", "criminal", "administrative"}
RATE_LIMITS: dict[str, list[float]] = {}
RATE_LOCK = threading.Lock()
ADMIN_BOOTSTRAP_TOKEN_SHA256 = "19890d33761bd80f90d48d733fa5a487abae411741988a9dbd5f211f2da85c02"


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
                created_at INTEGER NOT NULL,
                first_name TEXT NOT NULL DEFAULT '',
                last_name TEXT NOT NULL DEFAULT '',
                rp_name TEXT NOT NULL DEFAULT '',
                static_id TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                role TEXT NOT NULL DEFAULT 'user',
                reviewed_at INTEGER,
                reviewed_by INTEGER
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
        # Safe in-place migration for accounts created by the earlier login version.
        existing = {row["name"] for row in db.execute("PRAGMA table_info(users)").fetchall()}
        additions = {
            "first_name": "TEXT NOT NULL DEFAULT ''",
            "last_name": "TEXT NOT NULL DEFAULT ''",
            "rp_name": "TEXT NOT NULL DEFAULT ''",
            "static_id": "TEXT NOT NULL DEFAULT ''",
            "status": "TEXT NOT NULL DEFAULT 'pending'",
            "role": "TEXT NOT NULL DEFAULT 'user'",
            "reviewed_at": "INTEGER",
            "reviewed_by": "INTEGER",
        }
        for column, definition in additions.items():
            if column not in existing:
                db.execute(f"ALTER TABLE users ADD COLUMN {column} {definition}")
        db.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS users_static_id_unique "
            "ON users(static_id) WHERE static_id <> ''"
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
    # Refresh only the exact law documents present in this corpus.
    # Other legal documents and categories are preserved.
    managed_laws = {(item[0], item[1]) for item in accepted}
    with connect_db() as db:
        for category, law_title in managed_laws:
            db.execute(
                "DELETE FROM legal_articles WHERE category = ? AND law_title = ?",
                (category, law_title),
            )
        db.executemany(
            """INSERT INTO legal_articles
               (category, law_title, article, title, body, source, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            accepted,
        )
    counts = {}
    for category, _, _, _, _, _, _ in accepted:
        counts[category] = counts.get(category, 0) + 1
    print(
        "MAJESTIC_KNOWLEDGE_ARTICLES=" + str(len(accepted))
        + " CATEGORIES=" + json.dumps(counts, ensure_ascii=False, sort_keys=True),
        flush=True,
    )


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
    first_name = row["first_name"] if "first_name" in row.keys() else ""
    last_name = row["last_name"] if "last_name" in row.keys() else ""
    rp_name = row["rp_name"] if "rp_name" in row.keys() else ""
    return {
        "id": row["id"],
        "username": row["username"],
        "firstName": first_name,
        "lastName": last_name,
        "rpName": rp_name,
        "staticId": row["static_id"] if "static_id" in row.keys() else "",
        "displayName": row["display_name"] or " ".join(x for x in (first_name, last_name) if x),
        "status": row["status"] if "status" in row.keys() else "pending",
        "role": row["role"] if "role" in row.keys() else "user",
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
            """SELECT users.id, users.username, users.display_name,
                      users.first_name, users.last_name, users.rp_name, users.static_id,
                      users.status, users.role
               FROM sessions JOIN users ON users.id = sessions.user_id
               WHERE sessions.token_hash = ? AND sessions.expires_at > ?""",
            (token_hash(token), now),
        ).fetchone()
    return row


USSS_LAW_TITLE = "Закон о USSS штата Сан-Андреас"
CRIMINAL_LAW_TITLE = "Уголовный кодекс штата Сан-Андреас"

BASE_LEGAL_REFERENCES = (
    ("usss", USSS_LAW_TITLE, "1"),
    ("usss", USSS_LAW_TITLE, "4"),
    ("usss", USSS_LAW_TITLE, "6"),
    ("usss", USSS_LAW_TITLE, "7"),
    ("criminal", CRIMINAL_LAW_TITLE, "1"),
    ("criminal", CRIMINAL_LAW_TITLE, "2"),
    ("criminal", CRIMINAL_LAW_TITLE, "4"),
    ("criminal", CRIMINAL_LAW_TITLE, "5"),
    ("criminal", CRIMINAL_LAW_TITLE, "16.4"),
)
DETENTION_LEGAL_REFERENCES = (
    ("usss", USSS_LAW_TITLE, "8"),
    ("usss", USSS_LAW_TITLE, "9"),
    ("usss", USSS_LAW_TITLE, "10"),
    ("usss", USSS_LAW_TITLE, "13"),
    ("criminal", CRIMINAL_LAW_TITLE, "5.9"),
    ("criminal", CRIMINAL_LAW_TITLE, "5.13"),
)


def legal_matches(situation: str, limit: int = 18) -> list[sqlite3.Row]:
    terms = set(re.findall(r"[a-zа-яё0-9]{3,}", situation.lower()))
    stop = {
        "когда", "если", "который", "которая", "которые", "чтобы", "после",
        "перед", "этого", "этим", "также", "очень", "просто", "сейчас",
        "человек", "люди", "лицо", "лицом", "было", "были", "есть",
        "мне", "надо", "нужно", "сделать", "произошло", "ситуация",
        "the", "and", "that", "with", "from",
    }
    terms -= stop
    detention_request = bool(re.search(
        r"задерж|арест|достав|обыск|досмотр|сопротив|наруч|спецсредств|оружи|применени[ея]\s+сил",
        situation,
        re.I,
    ))
    with connect_db() as db:
        rows = db.execute(
            "SELECT category, law_title, article, title, body, source FROM legal_articles"
        ).fetchall()
    if not rows:
        return []

    by_key = {
        (row["category"], row["law_title"], row["article"]): row
        for row in rows
    }
    required = list(BASE_LEGAL_REFERENCES)
    if detention_request:
        required.extend(DETENTION_LEGAL_REFERENCES)

    selected = []
    selected_keys = set()
    for key in required:
        row = by_key.get(key)
        if row is not None and key not in selected_keys:
            selected.append(row)
            selected_keys.add(key)

    scored = []
    for row in rows:
        searchable = (
            row["law_title"] + " " + row["article"] + " "
            + row["title"] + " " + row["body"]
        ).lower()
        title = row["title"].lower()
        score = 0
        for term in terms:
            occurrences = searchable.count(term)
            if occurrences:
                score += min(occurrences, 5) * (4 if term in title else 1)
        if score:
            key = (row["category"], row["law_title"], row["article"])
            scored.append((score, key, row))
    scored.sort(key=lambda item: (-item[0], item[1][0], item[1][1], item[1][2]))
    max_results = max(limit, len(selected))
    for _, key, row in scored:
        if key in selected_keys:
            continue
        if len(selected) >= max_results:
            break
        selected.append(row)
        selected_keys.add(key)
    return selected


def assistant_system_prompt() -> str:
    return (
        "Ты — экспертный старший сотрудник Секретной службы штата Сан-Андреас (USSS) "
        "и внутренний правовой аналитик для сотрудников в ролевом мире Majestic RP. "
        "Работай как опытный сотрудник: быстро оценивай ситуацию, выбирай только применимые "
        "нормы, указывай точные статьи/части и давай конкретный план дальнейших действий. "
        "Это вымышленная игровая юрисдикция, не реальная Секретная служба США. "
        "Используй исключительно факты пользователя и переданные ниже тексты законов. "
        "Не привлекай реальные законы, внешние знания или неподтверждённые инструкции. "
        "Не выдумывай статьи, части, санкции, полномочия, сроки или основания для задержания. "
        "Не смешивай Закон о USSS и Уголовный кодекс: называй документ и норму точно. "
        "Внутри статьи указывай пункт/часть как пункт 5.2.2 статьи 5 либо часть 1 статьи 6, "
        "а не называй подпункт самостоятельной статьёй. "
        "Не объявляй лицо виновным: формулируй предварительную квалификацию и отдельно "
        "перечисляй факты, которые подтверждают или пока не подтверждают состав. "
        "Не предлагай задержание автоматически: сначала проверь основания, миссию USSS, "
        "юрисдикцию и соразмерность мер. "
        "Если запрос касается задержания, дай короткий последовательный алгоритм: "
        "1) установить факты, возможный состав и допустимые доказательства; "
        "2) проверить основание и полномочия USSS по конкретной миссии; "
        "3) указать законные пределы физической силы и специальных средств; "
        "4) задержать и доставить только в пределах прямо предоставленных полномочий; "
        "5) проверить сроки давности, основания освобождения, приоритет розыска и "
        "условия применения ареста или уголовного штрафа; "
        "6) определить ведомство передачи по федеральной/региональной юрисдикции и "
        "назвать следующий шаг сотрудника. "
        "Для региональных преступлений проверь обязанность передачи в LSPD или LSCSD "
        "по статье 13 Закона о USSS. Не назначай приоритет розыска произвольно. "
        "Учитывай, что пункт 5.2.2 статьи 5 УК разрешает арест или уголовный штраф "
        "после задержания только при достаточных допустимых доказательствах признаков "
        "состава и отсутствии законных оснований для освобождения; пункт 5.2.3 статьи 5 "
        "запрещает сотруднику подменять суд и указывает, что порядок мер регулируется "
        "Процессуальным кодексом. "
        "Процессуальный кодекс в текущей базе не загружен: если для полного оформления "
        "нужны не приведённые в источниках сроки, уведомления, протоколы или подробная "
        "последовательность действий, прямо пометь этап как «нужна сверка с Процессуальным "
        "кодексом» и не придумывай его. "
        "Отвечай по-русски, кратко и предметно. Структура ответа: "
        "«Вывод»; «Квалификация и нормы» (документ, статья, точная часть/пункт, "
        "почему подходит и что ещё нужно подтвердить); «Полномочия USSS»; "
        "«Что делать дальше» (нумерованные шаги, если требуется задержание — от основания "
        "до передачи/оформления); «Что уточнить» (только действительно необходимые пробелы). "
        "В каждом шаге укажи правовую опору. Если подходящей статьи нет в переданных "
        "положениях, прямо скажи об этом и не подбирай её по аналогии."
    )


def transcribe_audio(audio: bytes, content_type: str, filename: str) -> str:
    """Send an in-memory browser recording to an OpenAI-compatible transcription API."""
    api_key = os.environ.get("MAJESTIC_AI_API_KEY", "").strip()
    if not api_key:
        raise PermissionError("Голосовая расшифровка AI не настроена на сервере.")

    transcription_url = os.environ.get("MAJESTIC_AI_TRANSCRIPTION_URL", "").strip()
    if not transcription_url:
        chat_url = os.environ.get(
            "MAJESTIC_AI_API_URL",
            "https://api.openai.com/v1/chat/completions",
        ).strip().rstrip("/")
        suffix = "/chat/completions"
        if not chat_url.endswith(suffix):
            raise PermissionError(
                "Для голосовой расшифровки задайте MAJESTIC_AI_TRANSCRIPTION_URL."
            )
        transcription_url = chat_url[:-len(suffix)] + "/audio/transcriptions"

    model = os.environ.get("MAJESTIC_AI_TRANSCRIPTION_MODEL", "whisper-1").strip()
    if not model:
        model = "whisper-1"

    safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", filename)[:100] or "recording.webm"
    boundary = "----MajesticAudio" + secrets.token_hex(16)
    delimiter = boundary.encode("ascii")
    parts = [
        b"--" + delimiter + b"\r\n" +
        b'Content-Disposition: form-data; name="model"\r\n\r\n'
        + model.encode("utf-8") + b"\r\n",
        b"--" + delimiter + b"\r\n" +
        b'Content-Disposition: form-data; name="language"\r\n\r\nru\r\n',
        b"--" + delimiter + b"\r\n"
        + (
            'Content-Disposition: form-data; name="file"; filename="'
            + safe_name + '"\r\n'
        ).encode("ascii")
        + ("Content-Type: " + content_type + "\r\n\r\n").encode("ascii")
        + audio + b"\r\n",
        b"--" + delimiter + b"--\r\n",
    ]
    request = urllib.request.Request(
        transcription_url,
        data=b"".join(parts),
        headers={
            "Authorization": "Bearer " + api_key,
            "Content-Type": "multipart/form-data; boundary=" + boundary,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            result = json.loads(response.read(2 * 1024 * 1024).decode("utf-8"))
        transcript = result.get("text", "")
        if not isinstance(transcript, str) or not transcript.strip():
            raise ValueError("The transcription service returned no text.")
        return transcript.strip()
    except urllib.error.HTTPError as exc:
        print("MAJESTIC_AUDIO_TRANSCRIPTION_HTTP_STATUS=" + str(exc.code), flush=True)
        raise RuntimeError(
            "Сервис распознавания не принял аудиозапись. Проверьте настройки голосовой модели."
        ) from exc
    except (urllib.error.URLError, TimeoutError, UnicodeError, json.JSONDecodeError, ValueError, KeyError) as exc:
        print("MAJESTIC_AUDIO_TRANSCRIPTION_ERROR=" + type(exc).__name__, flush=True)
        raise RuntimeError(
            "Не удалось расшифровать запись. Попробуйте ещё раз или опишите ситуацию текстом."
        ) from exc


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

    def read_audio(self) -> tuple[bytes, str, str]:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise ValueError("Аудиозапись не получена.")
        try:
            length = int(raw_length)
        except ValueError as exc:
            raise ValueError("Некорректный размер аудиозаписи.") from exc
        if length < 1 or length > AUDIO_MAX_BODY:
            raise ValueError("Запись пустая или превышает допустимый размер 18 МБ.")

        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type not in AUDIO_CONTENT_TYPES:
            raise ValueError("Формат записи браузера не поддерживается. Запишите аудио ещё раз.")
        audio = self.rfile.read(length)
        if len(audio) != length:
            raise ValueError("Аудиозапись передана не полностью.")
        if len(audio) < 256:
            raise ValueError("Запись слишком короткая или пустая.")

        filename = self.headers.get("X-Audio-Filename", "recording.webm")
        return audio, content_type, filename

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

    def cookie_token(self, name: str = "mg_session") -> str | None:
        raw = self.headers.get("Cookie", "")
        cookie = http.cookies.SimpleCookie()
        try:
            cookie.load(raw)
        except http.cookies.CookieError:
            return None
        morsel = cookie.get(name)
        return morsel.value if morsel else None

    def require_user(self):
        token = self.cookie_token("mg_session")
        user = user_from_session(token)
        if not user:
            self.send_json(401, {"error": "Для доступа необходимо войти в аккаунт."})
            return None
        if user["role"] != "user":
            self.send_json(403, {
                "error": "Для входа администратора используйте отдельную страницу /admin."
            }, {
                "Set-Cookie": "mg_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict",
            })
            return None
        if user["status"] != "approved":
            message = "Заявка на доступ ещё ожидает подтверждения администратора."
            if user["status"] == "rejected":
                message = "Заявка на доступ отклонена администратором."
            self.send_json(403, {"error": message, "status": user["status"]})
            return None
        return user

    def require_admin(self):
        user = user_from_session(self.cookie_token("mg_admin_session"))
        if not user:
            self.send_json(401, {"error": "Для доступа необходимо войти в аккаунт администратора."})
            return None
        if user["role"] != "admin":
            self.send_json(403, {"error": "Этот раздел доступен только администратору."})
            return None
        if user["status"] != "approved":
            self.send_json(403, {"error": "Учётная запись администратора не активна.", "status": user["status"]})
            return None
        return user

    @staticmethod
    def admin_exists() -> bool:
        with connect_db() as db:
            return db.execute(
                "SELECT 1 FROM users WHERE role = 'admin' AND status = 'approved' LIMIT 1"
            ).fetchone() is not None

    def admin_user_rows(self, status: str | None = None):
        query = (
            "SELECT id, username, display_name, first_name, last_name, rp_name, static_id, "
            "status, role, created_at FROM users WHERE role = 'user'"
        )
        params = ()
        if status:
            query += " AND status = ?"
            params = (status,)
        query += " ORDER BY created_at DESC, id DESC"
        with connect_db() as db:
            return [dict(row) for row in db.execute(query, params).fetchall()]

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        if path == "/api/admin/auth/me":
            user = self.require_admin()
            if user:
                self.send_json(200, {"user": clean_user(user)})
            return
        if path == "/api/admin/bootstrap-status":
            self.send_json(200, {"available": not self.admin_exists()})
            return
        if path == "/api/admin/requests":
            if not self.require_admin():
                return
            self.send_json(200, {"users": self.admin_user_rows("pending")})
            return
        if path == "/api/admin/users":
            if not self.require_admin():
                return
            self.send_json(200, {"users": self.admin_user_rows()})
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
                       ORDER BY law_title, id""",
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
        if path == "/api/admin/auth/login":
            if not limited(self.client_key("admin-login"), 10):
                self.send_json(429, {"error": "Слишком много попыток входа администратора. Повторите позже."})
                return
            self.login(expected_role="admin", cookie_name="mg_admin_session")
            return
        if path == "/api/admin/auth/logout":
            admin = self.require_admin()
            if not admin:
                return
            token = self.cookie_token("mg_admin_session")
            with connect_db() as db:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))
            self.send_json(200, {"ok": True}, {
                "Set-Cookie": "mg_admin_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict",
            })
            return
        if path == "/api/admin/bootstrap":
            if not limited(self.client_key("admin-bootstrap"), 5):
                self.send_json(429, {"error": "Слишком много попыток первичной настройки. Повторите позже."})
                return
            self.bootstrap_admin()
            return
        if path == "/api/admin/users/create":
            admin = self.require_admin()
            if not admin:
                return
            if not limited(self.client_key("admin-create-user"), 10):
                self.send_json(429, {"error": "Слишком много попыток создания сотрудников. Повторите позже."})
                return
            self.create_staff(admin)
            return
        if path == "/api/admin/review":
            admin = self.require_admin()
            if not admin:
                return
            self.review_user(admin)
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
        if path == "/api/assistant/audio":
            user = self.require_user()
            if not user:
                return
            if not limited("assistant-audio-user:" + str(user["id"]), 6):
                self.send_json(429, {"error": "Лимит голосовых записей: 6 в минуту."})
                return
            self.transcribe_assistant_audio()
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

    @staticmethod
    def normalize_registration(data: dict):
        first_name = str(data.get("firstName", "")).strip()
        last_name = str(data.get("lastName", "")).strip()
        rp_name = str(data.get("rpName", "")).strip()
        static_id = str(data.get("staticId", "")).strip()
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        password_confirm = str(data.get("passwordConfirm", ""))
        # Staff signup uses only the in-game name; civil name fields remain optional
        # for the first administrator and for backward-compatible existing records.
        if len(first_name) > 50 or len(last_name) > 50:
            raise ValueError("Имя и фамилия не должны превышать 50 символов.")
        if not rp_name or len(rp_name) > 70:
            raise ValueError("Укажите игровое имя (до 70 символов).")
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,24}", static_id):
            raise ValueError("Игровой статик должен содержать от 1 до 24 символов: латинские буквы, цифры, точку, дефис или подчёркивание.")
        if not re.fullmatch(r"[A-Za-z0-9._-]{3,32}", username):
            raise ValueError("Логин: от 3 до 32 символов — латинские буквы, цифры, точка, дефис или подчёркивание.")
        if len(password) < 10 or len(password) > 128:
            raise ValueError("Пароль должен содержать от 10 до 128 символов.")
        if password != password_confirm:
            raise ValueError("Пароли не совпадают.")
        display_name = f"{first_name} {last_name}".strip() or rp_name
        return {
            "first_name": first_name,
            "last_name": last_name,
            "rp_name": rp_name,
            "static_id": static_id,
            "username": username,
            "password_hash": password_hash(password),
            "display_name": display_name,
        }

    def insert_user(self, data: dict, role: str, status: str, reviewer_id: int | None = None):
        values = self.normalize_registration(data)
        now = int(time.time())
        with connect_db() as db:
            cursor = db.execute(
                """INSERT INTO users
                   (username, display_name, password_hash, created_at, first_name, last_name,
                    rp_name, static_id, status, role, reviewed_at, reviewed_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    values["username"], values["display_name"], values["password_hash"], now,
                    values["first_name"], values["last_name"], values["rp_name"], values["static_id"],
                    status, role, now if reviewer_id is not None or role == "admin" else None,
                    reviewer_id,
                ),
            )
            row = db.execute(
                "SELECT * FROM users WHERE id = ?", (cursor.lastrowid,)
            ).fetchone()
        return row

    def register(self):
        try:
            data = self.read_json()
            row = self.insert_user(data, role="user", status="pending")
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "Этот логин или игровой статик уже зарегистрирован."})
            return
        self.send_json(202, {
            "status": "pending",
            "message": "Заявка отправлена администратору. Доступ откроется после подтверждения.",
            "user": clean_user(row),
        })

    def create_staff(self, admin):
        try:
            data = self.read_json()
            row = self.insert_user(
                data, role="user", status="approved", reviewer_id=admin["id"]
            )
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "Этот логин или игровой статик уже зарегистрирован."})
            return
        self.send_json(201, {
            "user": clean_user(row),
            "message": "Сотрудник создан. Он уже может войти в кабинет.",
        })

    def bootstrap_admin(self):
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        with connect_db() as db:
            exists = db.execute(
                "SELECT 1 FROM users WHERE role = 'admin' AND status = 'approved' LIMIT 1"
            ).fetchone()
        if exists:
            self.send_json(409, {"error": "Первичный администратор уже создан. Повторная настройка отключена."})
            return
        supplied = str(data.get("bootstrapCode", ""))
        supplied_hash = hashlib.sha256(supplied.encode("utf-8")).hexdigest()
        if not hmac.compare_digest(supplied_hash, ADMIN_BOOTSTRAP_TOKEN_SHA256):
            self.send_json(403, {"error": "Неверный одноразовый код администратора."})
            return
        try:
            row = self.insert_user(data, role="admin", status="approved")
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "Этот логин или игровой статик уже зарегистрирован."})
            return
        token = create_session(row["id"])
        self.send_json(201, {
            "user": clean_user(row),
            "message": "Первый администратор создан. Одноразовая настройка теперь закрыта.",
        }, {
            "Set-Cookie": f"mg_admin_session={token}; Path=/; Max-Age={SESSION_TTL}; HttpOnly; Secure; SameSite=Strict",
        })

    def review_user(self, admin):
        try:
            data = self.read_json()
            user_id = int(data.get("userId", 0))
            action = str(data.get("action", "")).strip().lower()
        except (ValueError, TypeError) as exc:
            self.send_json(400, {"error": "Укажите корректного пользователя и действие."})
            return
        if user_id <= 0 or action not in {"approve", "reject"}:
            self.send_json(400, {"error": "Действие должно быть approve или reject."})
            return
        new_status = "approved" if action == "approve" else "rejected"
        with connect_db() as db:
            cursor = db.execute(
                """UPDATE users SET status = ?, reviewed_at = ?, reviewed_by = ?
                   WHERE id = ? AND role = 'user' AND status = 'pending'""",
                (new_status, int(time.time()), admin["id"], user_id),
            )
            if cursor.rowcount == 0:
                self.send_json(404, {"error": "Ожидающая заявка не найдена или уже обработана."})
                return
        self.send_json(200, {"ok": True, "status": new_status})

    def login(self, expected_role: str = "user", cookie_name: str = "mg_session"):
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        with connect_db() as db:
            row = db.execute(
                "SELECT * FROM users WHERE username = ? COLLATE NOCASE",
                (username,),
            ).fetchone()
        if not row or not password_matches(password, row["password_hash"]):
            self.send_json(401, {"error": "Неверный логин или пароль."})
            return
        if row["role"] != expected_role:
            if row["role"] == "admin":
                message = "Для входа администратора используйте отдельную страницу /admin."
            else:
                message = "Для входа в административную панель нужна учётная запись администратора."
            self.send_json(403, {"error": message})
            return
        if row["status"] == "pending":
            self.send_json(403, {"error": "Аккаунт ещё не подтверждён администратором.", "status": "pending"})
            return
        if row["status"] == "rejected":
            self.send_json(403, {"error": "Заявка на регистрацию отклонена администратором.", "status": "rejected"})
            return
        token = create_session(row["id"])
        self.send_json(200, {"user": clean_user(row)}, {
            "Set-Cookie": f"{cookie_name}={token}; Path=/; Max-Age={SESSION_TTL}; HttpOnly; Secure; SameSite=Strict",
        })

    def transcribe_assistant_audio(self):
        try:
            audio, content_type, filename = self.read_audio()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return
        try:
            transcript = transcribe_audio(audio, content_type, filename)
        except PermissionError as exc:
            self.send_json(503, {"error": str(exc)})
            return
        except RuntimeError as exc:
            self.send_json(502, {"error": str(exc)})
            return
        self.send_json(200, {"transcript": transcript})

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
            self.send_json(503, {"error": "Закон о USSS и Уголовный кодекс загружены. Для ответа требуется настроенное защищённое подключение AI-сервиса."})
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
        system_prompt = assistant_system_prompt()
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
