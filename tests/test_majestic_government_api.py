import json
import os
import pathlib
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"))
import api as service


class GovernmentApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = pathlib.Path(cls.temp.name)
        service.DB_PATH = root / "test.sqlite3"
        service.KNOWLEDGE_PATH = root / "legal-corpus.json"
        service.KNOWLEDGE_PATH.write_text("[]", encoding="utf-8")
        os.environ.pop("MAJESTIC_AI_API_KEY", None)
        os.environ.pop("MAJESTIC_AI_MODEL", None)
        service.RATE_LIMITS.clear()
        service.init_db()
        cls.server = service.ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:" + str(cls.server.server_address[1])

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)
        cls.temp.cleanup()

    def setUp(self):
        self.cookie = None

    def call(self, path, payload=None, method=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if self.cookie:
            headers["Cookie"] = self.cookie
        request = urllib.request.Request(
            self.base + path,
            data=data,
            headers=headers,
            method=method or ("POST" if data is not None else "GET"),
        )
        try:
            response = urllib.request.urlopen(request, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        set_cookie = response.headers.get("Set-Cookie")
        if set_cookie is not None:
            self.cookie = set_cookie.split(";", 1)[0]
        raw = response.read()
        return response.status, json.loads(raw.decode("utf-8")) if raw else {}

    def register(self):
        username = "staff_" + uuid.uuid4().hex[:12]
        status, data = self.call("/api/auth/register", {
            "username": username,
            "displayName": "Тестовый сотрудник",
            "password": "CorrectHorseBattery9!",
        })
        self.assertEqual(status, 201, data)
        return username

    def test_password_hash_is_not_plaintext_and_verifies(self):
        raw = "CorrectHorseBattery9!"
        encoded = service.password_hash(raw)
        self.assertNotEqual(encoded, raw)
        self.assertTrue(service.password_matches(raw, encoded))
        self.assertFalse(service.password_matches("wrong-password", encoded))

    def test_private_routes_reject_anonymous_users(self):
        self.assertEqual(self.call("/api/auth/me")[0], 401)
        self.assertEqual(self.call("/api/library/usss")[0], 401)
        self.assertEqual(self.call("/api/library/criminal")[0], 401)
        self.assertEqual(self.call("/api/library/administrative")[0], 401)
        self.assertEqual(self.call("/api/assistant", {"situation": "Подробное описание происшествия."})[0], 401)

    def test_registration_login_and_logout(self):
        username = self.register()
        status, current = self.call("/api/auth/me")
        self.assertEqual(status, 200)
        self.assertEqual(current["user"]["username"], username)
        self.assertEqual(current["user"]["displayName"], "Тестовый сотрудник")
        status, library = self.call("/api/library/criminal")
        self.assertEqual(status, 200)
        self.assertEqual(library["articles"], [])
        status, result = self.call("/api/auth/logout", {})
        self.assertEqual(status, 200)
        self.assertEqual(self.call("/api/auth/me")[0], 401)
        status, logged_in = self.call("/api/auth/login", {
            "username": username,
            "password": "CorrectHorseBattery9!",
        })
        self.assertEqual(status, 200, logged_in)
        self.assertEqual(self.call("/api/auth/me")[0], 200)

    def test_registration_rejects_weak_password(self):
        status, data = self.call("/api/auth/register", {
            "username": "weak_staff",
            "displayName": "Сотрудник",
            "password": "short",
        })
        self.assertEqual(status, 400)
        self.assertIn("Пароль", data["error"])

    def test_assistant_is_behind_login_and_requires_configuration(self):
        self.register()
        status, data = self.call("/api/assistant", {
            "situation": "Во время сопровождения гражданин дважды ударил другого человека."
        })
        self.assertEqual(status, 503)
        self.assertIn("AI-сервис", data["error"])


if __name__ == "__main__":
    unittest.main()
