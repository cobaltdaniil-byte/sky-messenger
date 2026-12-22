import hashlib, json, os, pathlib, sys, tempfile, threading, unittest, urllib.error, urllib.request, uuid
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"))
import api as service

TEST_CODE = "CI-only-bootstrap-secret"


class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = pathlib.Path(cls.tmp.name)
        service.KNOWLEDGE_PATH = root / "laws.json"
        service.KNOWLEDGE_PATH.write_text("[]", encoding="utf-8")
        os.environ.pop("MAJESTIC_AI_API_KEY", None)
        os.environ.pop("MAJESTIC_AI_MODEL", None)
        cls.server = service.ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:" + str(cls.server.server_address[1])
        cls.root = root

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)
        cls.tmp.cleanup()

    def setUp(self):
        service.DB_PATH = self.root / (uuid.uuid4().hex + ".sqlite3")
        service.ADMIN_BOOTSTRAP_TOKEN_SHA256 = hashlib.sha256(TEST_CODE.encode()).hexdigest()
        service.RATE_LIMITS.clear()
        service.init_db()
        self.cookies = {}
        self.admin_credentials = None

    def call(self, path, body=None):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{name}={value}" for name, value in self.cookies.items())
        req = urllib.request.Request(self.base + path, data=data, headers=headers,
                                     method="POST" if data is not None else "GET")
        try:
            res = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as err:
            res = err
        set_cookie = res.headers.get("Set-Cookie")
        if set_cookie:
            parsed = service.http.cookies.SimpleCookie()
            parsed.load(set_cookie)
            for name, morsel in parsed.items():
                if morsel["max-age"] == "0" or not morsel.value:
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = morsel.value
        raw = res.read()
        return res.status, json.loads(raw.decode()) if raw else {}

    def payload(self, suffix=None):
        suffix = suffix or uuid.uuid4().hex[:8]
        return {"rpName": "John Smith",
                "staticId": "71" + suffix, "username": "staff_" + suffix,
                "password": "CorrectHorseBattery9!", "passwordConfirm": "CorrectHorseBattery9!"}

    def register(self):
        data = self.payload()
        status, result = self.call("/api/auth/register", data)
        self.assertEqual(status, 202, result)
        self.assertEqual(result["status"], "pending")
        return data, result

    def bootstrap(self):
        data = self.payload("admin" + uuid.uuid4().hex[:5])
        data["bootstrapCode"] = TEST_CODE
        self.admin_credentials = data
        return self.call("/api/admin/bootstrap", data)

    def test_password_hash(self):
        hashed = service.password_hash("CorrectHorseBattery9!")
        self.assertNotEqual(hashed, "CorrectHorseBattery9!")
        self.assertTrue(service.password_matches("CorrectHorseBattery9!", hashed))
        self.assertFalse(service.password_matches("wrong", hashed))

    def test_guest_routes_are_closed(self):
        for path in ("/api/auth/me", "/api/library/usss", "/api/library/criminal",
                     "/api/library/administrative", "/api/admin/auth/me",
                     "/api/admin/requests", "/api/admin/users"):
            self.assertEqual(self.call(path)[0], 401)
        self.assertEqual(self.call("/api/assistant", {"situation": "Подробное описание ситуации."})[0], 401)
        self.assertEqual(self.call("/api/admin/auth/logout", {})[0], 401)

    def test_signup_waits_for_admin_then_login_works(self):
        data, registration = self.register()
        uid = registration["user"]["id"]
        status, pending = self.call("/api/auth/login", {"username": data["username"], "password": data["password"]})
        self.assertEqual(status, 403)
        self.assertEqual(pending["status"], "pending")
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)
        self.assertEqual(admin["user"]["role"], "admin")
        self.assertIn("mg_admin_session", self.cookies)
        self.assertNotIn("mg_session", self.cookies)
        status, requests = self.call("/api/admin/requests")
        self.assertEqual(status, 200)
        self.assertEqual([x["id"] for x in requests["users"]], [uid])
        self.assertEqual(self.call("/api/admin/review", {"userId": uid, "action": "approve"})[0], 200)
        self.assertEqual(self.call("/api/admin/bootstrap", {**self.payload(), "bootstrapCode": TEST_CODE})[0], 409)
        self.cookies.clear()
        status, logged = self.call("/api/auth/login", {"username": data["username"], "password": data["password"]})
        self.assertEqual(status, 200, logged)
        self.assertEqual(logged["user"]["role"], "user")
        self.assertEqual(self.call("/api/admin/requests")[0], 401)
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["rpName"], "John Smith")

    def test_registration_password_confirmation_static_and_ai_gate(self):
        data = self.payload()
        data["passwordConfirm"] = "not-the-same"
        self.assertEqual(self.call("/api/auth/register", data)[0], 400)
        data, reg = self.register()
        self.assertEqual(self.call("/api/auth/register", {**self.payload(), "staticId": data["staticId"]})[0], 409)
        self.assertEqual(self.call("/api/auth/login", {"username": data["username"], "password": data["password"]})[0], 403)
        status, admin = self.bootstrap()
        self.assertEqual(status, 201)
        with service.connect_db() as db:
            uid = db.execute("SELECT id FROM users WHERE username = ?", (data["username"],)).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId": uid, "action": "approve"})[0], 200)
        self.cookies.clear()
        self.assertEqual(self.call("/api/auth/login", {"username": data["username"], "password": data["password"]})[0], 200)
        status, answer = self.call("/api/assistant", {"situation": "Во время сопровождения гражданин дважды ударил другого человека."})
        self.assertEqual(status, 503)
        self.assertIn("AI-сервис", answer["error"])

    def test_admin_and_staff_sessions_are_independent_across_tabs(self):
        staff, registration = self.register()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        admin_cookie = self.cookies.get("mg_admin_session")
        self.assertTrue(admin_cookie)
        with service.connect_db() as db:
            staff_id = db.execute("SELECT id FROM users WHERE username = ?", (staff["username"],)).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId": staff_id, "action": "approve"})[0], 200)

        # A staff login in another tab must add mg_session without replacing mg_admin_session.
        staff_status, staff_result = self.call("/api/auth/login", {
            "username": staff["username"], "password": staff["password"]
        })
        self.assertEqual(staff_status, 200, staff_result)
        staff_cookie = self.cookies.get("mg_session")
        self.assertTrue(staff_cookie)
        self.assertEqual(self.cookies.get("mg_admin_session"), admin_cookie)
        self.assertNotEqual(staff_cookie, admin_cookie)
        self.assertEqual(self.call("/api/admin/auth/me")[1]["user"]["role"], "admin")
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["role"], "user")
        self.assertEqual(self.call("/api/admin/requests")[0], 200)
        self.assertEqual(self.call("/api/library/usss")[0], 200)

        # Admin credentials are rejected by the normal-user login route.
        admin_login_on_staff, error = self.call("/api/auth/login", {
            "username": self.admin_credentials["username"],
            "password": self.admin_credentials["password"]
        })
        self.assertEqual(admin_login_on_staff, 403, error)
        self.assertEqual(self.cookies.get("mg_session"), staff_cookie)
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["role"], "user")

        # Logging out of one portal clears only its own cookie and server session.
        self.assertEqual(self.call("/api/admin/auth/logout", {})[0], 200)
        self.assertNotIn("mg_admin_session", self.cookies)
        self.assertIn("mg_session", self.cookies)
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["role"], "user")
        self.assertEqual(self.call("/api/admin/auth/me")[0], 401)

        # Re-entering the admin portal must not disturb the already signed-in staff tab.
        re_login, result = self.call("/api/admin/auth/login", {
            "username": self.admin_credentials["username"],
            "password": self.admin_credentials["password"]
        })
        self.assertEqual(re_login, 200, result)
        self.assertIn("mg_admin_session", self.cookies)
        self.assertIn("mg_session", self.cookies)
        self.assertEqual(self.call("/api/admin/auth/me")[1]["user"]["role"], "admin")
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["role"], "user")
        self.assertEqual(self.call("/api/auth/logout", {})[0], 200)
        self.assertNotIn("mg_session", self.cookies)
        self.assertIn("mg_admin_session", self.cookies)
        self.assertEqual(self.call("/api/admin/auth/me")[1]["user"]["role"], "admin")

    def test_admin_can_create_staff_and_admin_is_not_listed_as_employee(self):
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)
        admin_id = admin["user"]["id"]
        self.assertEqual(admin["user"]["role"], "admin")
        self.assertEqual(self.call("/api/admin/requests")[1]["users"], [])
        self.assertEqual(self.call("/api/admin/users")[1]["users"], [])

        employee = self.payload("created" + uuid.uuid4().hex[:4])
        status, created = self.call("/api/admin/users/create", employee)
        self.assertEqual(status, 201, created)
        self.assertEqual(created["user"]["role"], "user")
        self.assertEqual(created["user"]["status"], "approved")
        self.assertEqual(created["message"], "Сотрудник создан. Он уже может войти в кабинет.")
        rows = self.call("/api/admin/users")[1]["users"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], created["user"]["id"])
        self.assertEqual(rows[0]["role"], "user")
        self.assertNotEqual(rows[0]["id"], admin_id)
        self.assertEqual(self.call("/api/admin/requests")[1]["users"], [])
        with service.connect_db() as db:
            row = db.execute("SELECT reviewed_by, status, role FROM users WHERE id = ?", (created["user"]["id"],)).fetchone()
        self.assertEqual(row["reviewed_by"], admin_id)
        self.assertEqual(row["status"], "approved")
        self.assertEqual(row["role"], "user")

        # A created employee can sign in through the staff-only auth route.
        status, signed_in = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, signed_in)
        self.assertEqual(signed_in["user"]["role"], "user")
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["role"], "user")
        self.assertEqual(self.call("/api/admin/auth/me")[1]["user"]["role"], "admin")

        # Duplicate login/static IDs are still rejected.
        self.assertEqual(self.call("/api/admin/users/create", employee)[0], 409)

    def test_non_admin_cannot_create_staff(self):
        employee, registration = self.register()
        status, admin = self.bootstrap()
        self.assertEqual(status, 201)
        with service.connect_db() as db:
            uid = db.execute("SELECT id FROM users WHERE username = ?", (employee["username"],)).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId": uid, "action": "approve"})[0], 200)
        # Simulate the employee session in the user cookie only.
        self.cookies = {"mg_session": self.cookies["mg_admin_session"]}
        status, result = self.call("/api/admin/users/create", self.payload())
        self.assertEqual(status, 401, result)

    def test_legacy_admin_cookie_cannot_enter_staff_portal(self):
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        token = self.cookies["mg_admin_session"]
        self.cookies = {"mg_session": token}
        status, error = self.call("/api/auth/me")
        self.assertEqual(status, 403, error)
        self.assertIn("/admin", error["error"])
        self.assertNotIn("mg_session", self.cookies)


if __name__ == "__main__":
    unittest.main()
