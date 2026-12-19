from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import subprocess
import time
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

import tomli_w
import tomllib
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware


APP_DIR = Path(__file__).resolve().parent
WEB_DIR = APP_DIR / "web"
PARSER_DIR = Path(os.environ.get("AVITO_PARSER_DIR", "/opt/avito-parser"))
RESULT_DIR = PARSER_DIR / "result"
LOG_DIR = PARSER_DIR / "logs"
CONFIG_PATH = PARSER_DIR / "config.toml"
PARSER_DB = PARSER_DIR / "database.db"
PANEL_DB = Path(os.environ.get("AVITO_PANEL_DB", "/var/lib/avito-panel/panel.sqlite3"))
SETUP_EXPIRES_AT = int(os.environ.get("AVITO_SETUP_EXPIRES_AT", "0"))
COOKIE_NAME = "avito_session"
COOKIE_SECURE = os.environ.get("AVITO_COOKIE_SECURE", "true").lower() != "false"
SESSION_SECONDS = 12 * 60 * 60
WORKER_UNIT = "avito-parser.service"

app = FastAPI(title="Avito Monitor", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["avito.cobaltinc.ru", "localhost", "127.0.0.1"],
)


class SetupPayload(BaseModel):
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=14, max_length=128)
    confirm: str = Field(min_length=14, max_length=128)


class LoginPayload(BaseModel):
    username: str = Field(min_length=1, max_length=32)
    password: str = Field(min_length=1, max_length=128)


class ConfigPayload(BaseModel):
    urls: str = Field(default="", max_length=30000)
    pages: int = Field(default=1, ge=1, le=20)
    min_price: int = Field(default=0, ge=0, le=999999999)
    max_price: int = Field(default=999999999, ge=0, le=999999999)
    geo: str = Field(default="", max_length=128)
    include_words: str = Field(default="", max_length=4000)
    exclude_words: str = Field(default="", max_length=4000)
    exclude_sellers: str = Field(default="", max_length=4000)
    max_age_hours: int = Field(default=0, ge=0, le=8760)
    pause_general: int = Field(default=120, ge=60, le=3600)
    pause_between_links: int = Field(default=15, ge=5, le=120)
    parse_views: bool = True
    parse_description: bool = False
    parse_params: bool = True
    ignore_reserved: bool = True
    ignore_promoted: bool = False
    telegram_token: str = Field(default="", max_length=256)
    telegram_chat_ids: str = Field(default="", max_length=2000)


def db_connect() -> sqlite3.Connection:
    PANEL_DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(PANEL_DB, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with db_connect() as db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS admins (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                csrf_token TEXT NOT NULL,
                username TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            )
            """
        )
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS auth_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_hash TEXT NOT NULL,
                action TEXT NOT NULL,
                succeeded INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        db.execute(
            "CREATE INDEX IF NOT EXISTS idx_auth_attempts ON auth_attempts(ip_hash, action, created_at)"
        )
        db.execute("DELETE FROM sessions WHERE expires_at < ?", (int(time.time()),))
        db.execute(
            "DELETE FROM auth_attempts WHERE created_at < ?",
            (int(time.time()) - 86400,),
        )


def setup_open() -> bool:
    return SETUP_EXPIRES_AT > int(time.time())


def admin_exists() -> bool:
    with db_connect() as db:
        return db.execute("SELECT 1 FROM admins WHERE id=1").fetchone() is not None


def password_hash(password: str) -> str:
    # PBKDF2 avoids OpenSSL scrypt memory ceilings in constrained systemd containers.
    salt = secrets.token_bytes(16)
    iterations = 600_000
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, iterations, dklen=32
    )
    return "pbkdf2_sha256$" + str(iterations) + "$" + salt.hex() + "$" + digest.hex()


def verify_password(password: str, stored: str) -> bool:
    try:
        parts = stored.split("$")
        if len(parts) == 4 and parts[0] == "pbkdf2_sha256":
            iterations = int(parts[1])
            if iterations < 100_000 or iterations > 2_000_000:
                return False
            salt = bytes.fromhex(parts[2])
            expected = bytes.fromhex(parts[3])
            actual = hashlib.pbkdf2_hmac(
                "sha256", password.encode("utf-8"), salt, iterations, dklen=len(expected)
            )
            return hmac.compare_digest(actual, expected)

        # Keep compatibility with any previously written scrypt hashes.
        algorithm, n, r, p, salt_hex, digest_hex = stored.split("$", 5)
        if algorithm != "scrypt":
            return False
        digest = hashlib.scrypt(
            password.encode("utf-8"),
            salt=bytes.fromhex(salt_hex),
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(bytes.fromhex(digest_hex)),
            maxmem=128 * 1024 * 1024,
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except Exception:
        return False

def request_ip(request: Request) -> str:
    # Nginx overwrites X-Real-IP with the actual peer address. Do not trust
    # X-Forwarded-For because clients can supply that header themselves.
    value = request.headers.get("x-real-ip", "")
    if not value and request.client:
        value = request.client.host
    return value[:80] or "unknown"


def ip_digest(request: Request) -> str:
    return hashlib.sha256(request_ip(request).encode("utf-8")).hexdigest()


def check_rate_limit(request: Request, action: str, limit: int, window: int) -> None:
    since = int(time.time()) - window
    with db_connect() as db:
        row = db.execute(
            """
            SELECT COUNT(*) AS amount FROM auth_attempts
            WHERE ip_hash=? AND action=? AND succeeded=0 AND created_at>=?
            """,
            (ip_digest(request), action, since),
        ).fetchone()
    if row and row["amount"] >= limit:
        raise HTTPException(
            status_code=429,
            detail="Слишком много попыток. Подожди немного и попробуй снова.",
        )


def record_attempt(request: Request, action: str, succeeded: bool) -> None:
    with db_connect() as db:
        db.execute(
            "INSERT INTO auth_attempts(ip_hash, action, succeeded, created_at) VALUES(?,?,?,?)",
            (ip_digest(request), action, 1 if succeeded else 0, int(time.time())),
        )


def create_session(response: Response, username: str) -> dict:
    token = secrets.token_urlsafe(36)
    token_hash = hashlib.sha256(token.encode("ascii")).hexdigest()
    csrf = secrets.token_urlsafe(24)
    now = int(time.time())
    expires = now + SESSION_SECONDS
    with db_connect() as db:
        db.execute(
            "INSERT INTO sessions(token_hash, csrf_token, username, created_at, expires_at) VALUES(?,?,?,?,?)",
            (token_hash, csrf, username, now, expires),
        )
        db.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=SESSION_SECONDS,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="strict",
        path="/",
    )
    return {"authenticated": True, "username": username, "csrf": csrf}


def require_auth(request: Request, csrf_required: bool = False) -> sqlite3.Row:
    token = request.cookies.get(COOKIE_NAME, "")
    if not token:
        raise HTTPException(status_code=401, detail="Требуется вход в панель.")
    token_hash = hashlib.sha256(token.encode("ascii", errors="ignore")).hexdigest()
    with db_connect() as db:
        row = db.execute(
            "SELECT token_hash, csrf_token, username, expires_at FROM sessions WHERE token_hash=?",
            (token_hash,),
        ).fetchone()
    if not row or row["expires_at"] < int(time.time()):
        if row:
            with db_connect() as db:
                db.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))
        raise HTTPException(status_code=401, detail="Сессия истекла. Войди снова.")
    if csrf_required:
        supplied = request.headers.get("x-csrf-token", "")
        if not supplied or not hmac.compare_digest(supplied, row["csrf_token"]):
            raise HTTPException(status_code=403, detail="Проверка запроса не пройдена.")
    return row


def split_lines(value: str, max_items: int = 100) -> list[str]:
    items = [line.strip() for line in value.splitlines() if line.strip()]
    return items[:max_items]


def load_avito_section() -> dict:
    if not CONFIG_PATH.exists():
        return {}
    try:
        with CONFIG_PATH.open("rb") as handle:
            raw = tomllib.load(handle)
        section = raw.get("avito", {})
        return section if isinstance(section, dict) else {}
    except Exception:
        return {}


def public_config() -> dict:
    cfg = load_avito_section()
    urls = cfg.get("urls", [])
    if not isinstance(urls, list):
        urls = []
    return {
        "urls": "\n".join(str(v) for v in urls),
        "pages": int(cfg.get("count", 1) or 1),
        "min_price": int(cfg.get("min_price", 0) or 0),
        "max_price": int(cfg.get("max_price", 999999999) or 999999999),
        "geo": str(cfg.get("geo", "") or ""),
        "include_words": "\n".join(cfg.get("keys_word_white_list", []) or []),
        "exclude_words": "\n".join(cfg.get("keys_word_black_list", []) or []),
        "exclude_sellers": "\n".join(cfg.get("seller_black_list", []) or []),
        "max_age_hours": int((cfg.get("max_age", 0) or 0) // 3600),
        "pause_general": int(cfg.get("pause_general", 120) or 120),
        "pause_between_links": int(cfg.get("pause_between_links", 15) or 15),
        "parse_views": bool(cfg.get("parse_views", True)),
        "parse_description": bool(cfg.get("parse_description", False)),
        "parse_params": bool(cfg.get("parse_params", True)),
        "ignore_reserved": bool(cfg.get("ignore_reserv", True)),
        "ignore_promoted": bool(cfg.get("ignore_promotion", False)),
        "telegram_configured": bool(cfg.get("tg_token") and cfg.get("tg_chat_id")),
    }


def save_config(payload: ConfigPayload) -> None:
    if payload.min_price > payload.max_price:
        raise HTTPException(status_code=400, detail="Минимальная цена не может быть выше максимальной.")
    urls = split_lines(payload.urls)
    for value in urls:
        parsed = urlparse(value)
        if parsed.scheme != "https" or parsed.hostname != "www.avito.ru":
            raise HTTPException(
                status_code=400,
                detail="Добавляй только полные HTTPS-ссылки с домена www.avito.ru.",
            )
    cfg = load_avito_section()
    cfg.update(
        {
            "urls": urls,
            "count": payload.pages,
            "min_price": payload.min_price,
            "max_price": payload.max_price,
            "geo": payload.geo.strip(),
            "keys_word_white_list": split_lines(payload.include_words, 50),
            "keys_word_black_list": split_lines(payload.exclude_words, 50),
            "seller_black_list": split_lines(payload.exclude_sellers, 50),
            "max_age": payload.max_age_hours * 3600,
            "pause_general": payload.pause_general,
            "pause_between_links": payload.pause_between_links,
            "parse_views": payload.parse_views,
            "parse_description": payload.parse_description,
            "parse_params": payload.parse_params,
            "ignore_reserv": payload.ignore_reserved,
            "ignore_promotion": payload.ignore_promoted,
            "one_time_start": False,
            "output_dir": "result",
            "save_xlsx": True,
            # Safe defaults: no purchased cookies, IP rotation, proxy services,
            # external bypass APIs, or automated login/session harvesting.
            "proxy_string": "",
            "proxy_change_url": "",
            "proxy_notifier": "",
            "cookies_api_key": "",
            "use_bypass_api": False,
            "use_own_cookies": False,
            "use_webdriver": False,
            "parse_phone": False,
            "max_count_of_retry": 2,
            "retry_delay": 60,
            "timeout": 25,
            "block_threshold": 2,
            "purchase_cooldown": 600,
        }
    )
    if payload.telegram_token.strip():
        cfg["tg_token"] = payload.telegram_token.strip()
    if payload.telegram_chat_ids.strip():
        cfg["tg_chat_id"] = split_lines(payload.telegram_chat_ids, 20)
    cfg.setdefault("tg_token", "")
    cfg.setdefault("tg_chat_id", [])
    cfg.setdefault("vk_token", "")
    cfg.setdefault("vk_user_id", [])
    cfg.setdefault("debug_mode", 0)
    cfg.setdefault("log_retention_days", 5)
    cfg.setdefault("log_max_files", 10)
    PARSER_DIR.mkdir(parents=True, exist_ok=True)
    temporary = CONFIG_PATH.with_name(".config.toml.tmp")
    temporary.write_text(tomli_w.dumps({"avito": cfg}), encoding="utf-8")
    os.chmod(temporary, 0o600)
    os.replace(temporary, CONFIG_PATH)


def run_systemctl(action: str) -> tuple[int, str]:
    commands = {
        "start": ["enable", "--now", WORKER_UNIT],
        "stop": ["disable", "--now", WORKER_UNIT],
        "restart": ["restart", WORKER_UNIT],
        "is-active": ["is-active", WORKER_UNIT],
    }
    if action not in commands:
        raise ValueError("Unsupported service action")
    try:
        result = subprocess.run(
            ["sudo", "-n", "/usr/bin/systemctl", *commands[action]],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        return result.returncode, (result.stdout + result.stderr).strip()
    except Exception as exc:
        return 1, str(exc)


def worker_state() -> str:
    code, output = run_systemctl("is-active")
    state = output.strip().splitlines()[-1] if output else ""
    if state in {"active", "inactive", "failed", "activating", "deactivating"}:
        return state
    return "unknown" if code else state or "unknown"


def parser_stats() -> dict:
    count = 0
    try:
        if PARSER_DB.exists():
            with sqlite3.connect(PARSER_DB, timeout=2) as db:
                row = db.execute("SELECT COUNT(*) FROM viewed").fetchone()
                count = int(row[0] or 0)
    except Exception:
        count = 0
    files = []
    try:
        for path in RESULT_DIR.glob("*.xlsx"):
            if path.is_file():
                stat = path.stat()
                files.append(
                    {
                        "name": path.name,
                        "size": stat.st_size,
                        "modified": int(stat.st_mtime),
                    }
                )
    except Exception:
        pass
    files.sort(key=lambda item: item["modified"], reverse=True)
    return {"tracked_ads": count, "results": files[:30], "result_count": len(files)}


def redact_log(value: str) -> str:
    patterns = [
        (r"(?i)(authorization\s*[:=]\s*)([^\s,;]+)", r"\1[REDACTED]"),
        (r"(?i)(cookie\s*[:=]\s*)([^\s,;]+)", r"\1[REDACTED]"),
        (r"(?i)(tg_token\s*[:=]\s*)([^\s,;]+)", r"\1[REDACTED]"),
        (r"(?i)(api_key\s*[:=]\s*)([^\s,;]+)", r"\1[REDACTED]"),
        (r"sk_(?:live|test)_[A-Za-z0-9_-]+", "[REDACTED]"),
        (r"(bot\d+:)[A-Za-z0-9_-]+", r"\1[REDACTED]"),
        (r"([A-Za-z0-9._-]+):([^\s/@]+)@([A-Za-z0-9.-]+:\d+)", r"\1:[REDACTED]@\3"),
    ]
    for pattern, replacement in patterns:
        value = re.sub(pattern, replacement, value)
    return value


def read_logs(limit: int = 180) -> str:
    log_file = LOG_DIR / "app.log"
    if not log_file.exists():
        return "Парсер ещё не запускался. Нажми «Запустить сбор», чтобы начать."
    try:
        lines = log_file.read_text(encoding="utf-8", errors="replace").splitlines()
        return "\n".join(redact_log(line) for line in lines[-limit:])
    except Exception:
        return "Не удалось прочитать журнал парсера."


@app.on_event("startup")
async def startup() -> None:
    init_db()
    PARSER_DIR.mkdir(parents=True, exist_ok=True)
    RESULT_DIR.mkdir(parents=True, exist_ok=True)
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    if not CONFIG_PATH.exists():
        save_config(ConfigPayload())


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
        "connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/")
async def index():
    return FileResponse(WEB_DIR / "index.html", media_type="text/html")


app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.get("/api/health")
async def health():
    return {"status": "ok"}


@app.get("/api/state")
async def state(request: Request):
    exists = admin_exists()
    cookie = request.cookies.get(COOKIE_NAME, "")
    user = None
    csrf = None
    if cookie:
        token_hash = hashlib.sha256(cookie.encode("ascii", errors="ignore")).hexdigest()
        with db_connect() as db:
            session = db.execute(
                "SELECT username, csrf_token, expires_at FROM sessions WHERE token_hash=?",
                (token_hash,),
            ).fetchone()
        if session and session["expires_at"] >= int(time.time()):
            user = session["username"]
            csrf = session["csrf_token"]
    return {
        "admin_exists": exists,
        "setup_open": (not exists) and setup_open(),
        "authenticated": bool(user),
        "username": user,
        "csrf": csrf,
    }


@app.post("/api/setup")
async def setup(payload: SetupPayload, request: Request, response: Response):
    if admin_exists():
        raise HTTPException(status_code=409, detail="Первоначальная настройка уже выполнена.")
    if not setup_open():
        raise HTTPException(
            status_code=410,
            detail="Окно первоначальной настройки истекло. Обратись к администратору сервера для повторного открытия.",
        )
    check_rate_limit(request, "setup", 5, 3600)
    username = payload.username.strip().lower()
    if not re.fullmatch(r"[a-z0-9._-]{3,32}", username):
        record_attempt(request, "setup", False)
        raise HTTPException(
            status_code=400,
            detail="Логин: от 3 до 32 символов, латинские буквы, цифры, точка, дефис или подчёркивание.",
        )
    if payload.password != payload.confirm:
        record_attempt(request, "setup", False)
        raise HTTPException(status_code=400, detail="Пароли не совпадают.")
    if not re.search(r"[A-Za-z]", payload.password) or not re.search(r"\d", payload.password):
        record_attempt(request, "setup", False)
        raise HTTPException(
            status_code=400,
            detail="Добавь в пароль хотя бы одну латинскую букву и одну цифру.",
        )
    with db_connect() as db:
        db.execute(
            "INSERT INTO admins(id, username, password_hash, created_at) VALUES(1,?,?,?)",
            (username, password_hash(payload.password), int(time.time())),
        )
    record_attempt(request, "setup", True)
    result = create_session(response, username)
    return result


@app.post("/api/login")
async def login(payload: LoginPayload, request: Request, response: Response):
    check_rate_limit(request, "login", 8, 900)
    username = payload.username.strip().lower()
    with db_connect() as db:
        admin = db.execute(
            "SELECT username, password_hash FROM admins WHERE id=1 AND username=?",
            (username,),
        ).fetchone()
    valid = bool(admin and verify_password(payload.password, admin["password_hash"]))
    record_attempt(request, "login", valid)
    if not valid:
        # Keep the error identical for unknown usernames and bad passwords.
        raise HTTPException(status_code=401, detail="Неверный логин или пароль.")
    result = create_session(response, username)
    return result


@app.post("/api/logout")
async def logout(request: Request, response: Response):
    session = require_auth(request, csrf_required=True)
    with db_connect() as db:
        db.execute("DELETE FROM sessions WHERE token_hash=?", (session["token_hash"],))
    response.delete_cookie(COOKIE_NAME, path="/", secure=COOKIE_SECURE, httponly=True, samesite="strict")
    return {"ok": True}


@app.get("/api/config")
async def get_config(request: Request):
    require_auth(request)
    return public_config()


@app.post("/api/config")
async def post_config(payload: ConfigPayload, request: Request):
    require_auth(request, csrf_required=True)
    save_config(payload)
    state = worker_state()
    restarted = False
    if state == "active":
        code, output = run_systemctl("restart")
        if code != 0:
            raise HTTPException(status_code=500, detail="Настройки сохранены, но перезапуск парсера не удался: " + output[:250])
        restarted = True
    return {"ok": True, "restarted": restarted, "config": public_config()}


@app.get("/api/status")
async def status(request: Request):
    require_auth(request)
    stats = parser_stats()
    return {
        "worker": worker_state(),
        "tracked_ads": stats["tracked_ads"],
        "result_count": stats["result_count"],
        "latest_result": stats["results"][0] if stats["results"] else None,
    }


@app.post("/api/worker/start")
async def worker_start(request: Request):
    require_auth(request, csrf_required=True)
    cfg = load_avito_section()
    urls = cfg.get("urls") or []
    if not urls:
        raise HTTPException(status_code=400, detail="Сначала добавь хотя бы одну ссылку Avito и сохрани настройки.")
    code, output = run_systemctl("start")
    if code != 0:
        raise HTTPException(status_code=500, detail="Не удалось запустить сервис парсера: " + output[:300])
    return {"ok": True, "worker": worker_state()}


@app.post("/api/worker/stop")
async def worker_stop(request: Request):
    require_auth(request, csrf_required=True)
    code, output = run_systemctl("stop")
    if code != 0:
        raise HTTPException(status_code=500, detail="Не удалось остановить сервис парсера: " + output[:300])
    return {"ok": True, "worker": worker_state()}


@app.get("/api/results")
async def results(request: Request):
    require_auth(request)
    stats = parser_stats()
    return {"items": stats["results"], "total": stats["result_count"]}


@app.get("/api/results/{filename}")
async def download_result(filename: str, request: Request):
    require_auth(request)
    if not re.fullmatch(r"[A-Za-z0-9_. -]{1,180}\.xlsx", filename):
        raise HTTPException(status_code=400, detail="Недопустимое имя файла.")
    path = (RESULT_DIR / filename).resolve()
    if path.parent != RESULT_DIR.resolve() or not path.is_file():
        raise HTTPException(status_code=404, detail="Файл не найден.")
    return FileResponse(
        path,
        filename=path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@app.get("/api/logs")
async def logs(request: Request):
    require_auth(request)
    return {"text": read_logs()}


@app.exception_handler(HTTPException)
async def http_error_handler(request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.get("/api/whoami")
async def whoami(request: Request):
    session = require_auth(request)
    return {"username": session["username"], "csrf": session["csrf_token"]}


init_db()
