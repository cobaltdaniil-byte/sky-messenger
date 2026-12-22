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
        self.cookie = None

    def call(self, path, body=None):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if self.cookie:
            headers["Cookie"] = self.cookie
        req = urllib.request.Request(self.base + path, data=data, headers=headers,
                                     method="POST" if data is not None else "GET")
        try:
            res = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as err:
            res = err
        if res.headers.get("Set-Cookie"):
            self.cookie = res.headers["Set-Cookie"].split(";", 1)[0]
        raw = res.read()
        return res.status, json.loads(raw.decode()) if raw else {}

    def payload(self, suffix=None):
        suffix = suffix or uuid.uuid4().hex[:8]
        return {"firstName":"Иван","lastName":"Иванов","rpName":"John Smith",
                "staticId":"71"+suffix,"username":"staff_"+suffix,
                "password":"CorrectHorseBattery9!","passwordConfirm":"CorrectHorseBattery9!"}

    def register(self):
        data = self.payload()
        status, result = self.call("/api/auth/register", data)
        self.assertEqual(status, 202, result)
        self.assertEqual(result["status"], "pending")
        return data, result

    def bootstrap(self):
        data = self.payload("admin"+uuid.uuid4().hex[:5])
        data["bootstrapCode"] = TEST_CODE
        return self.call("/api/admin/bootstrap", data)

    def test_password_hash(self):
        hashed = service.password_hash("CorrectHorseBattery9!")
        self.assertNotEqual(hashed, "CorrectHorseBattery9!")
        self.assertTrue(service.password_matches("CorrectHorseBattery9!", hashed))
        self.assertFalse(service.password_matches("wrong", hashed))

    def test_guest_routes_are_closed(self):
        for path in ("/api/auth/me","/api/library/usss","/api/library/criminal",
                     "/api/library/administrative","/api/admin/requests","/api/admin/users"):
            self.assertEqual(self.call(path)[0], 401)
        self.assertEqual(self.call("/api/assistant", {"situation":"Подробное описание ситуации."})[0], 401)

    def test_signup_waits_for_admin_then_login_works(self):
        data, registration = self.register()
        uid = registration["user"]["id"]
        status, pending = self.call("/api/auth/login", {"username":data["username"],"password":data["password"]})
        self.assertEqual(status, 403)
        self.assertEqual(pending["status"], "pending")
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)
        self.assertEqual(admin["user"]["role"], "admin")
        status, requests = self.call("/api/admin/requests")
        self.assertEqual(status, 200)
        self.assertEqual([x["id"] for x in requests["users"]], [uid])
        self.assertEqual(self.call("/api/admin/review", {"userId":uid,"action":"approve"})[0], 200)
        self.assertEqual(self.call("/api/admin/bootstrap", {**self.payload(),"bootstrapCode":TEST_CODE})[0], 409)
        self.cookie = None
        status, logged = self.call("/api/auth/login", {"username":data["username"],"password":data["password"]})
        self.assertEqual(status, 200, logged)
        self.assertEqual(logged["user"]["role"], "user")
        self.assertEqual(self.call("/api/admin/requests")[0], 403)
        self.assertEqual(self.call("/api/auth/me")[1]["user"]["rpName"], "John Smith")

    def test_registration_password_confirmation_static_and_ai_gate(self):
        data = self.payload()
        data["passwordConfirm"] = "not-the-same"
        self.assertEqual(self.call("/api/auth/register", data)[0], 400)
        data, reg = self.register()
        self.assertEqual(self.call("/api/auth/register", {**self.payload(), "staticId":data["staticId"]})[0], 409)
        self.assertEqual(self.call("/api/auth/login", {"username":data["username"],"password":data["password"]})[0], 403)
        status, admin = self.bootstrap()
        self.assertEqual(status, 201)
        with service.connect_db() as db:
            uid = db.execute("SELECT id FROM users WHERE username = ?", (data["username"],)).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId":uid,"action":"approve"})[0], 200)
        self.cookie = None
        self.assertEqual(self.call("/api/auth/login", {"username":data["username"],"password":data["password"]})[0], 200)
        status, answer = self.call("/api/assistant", {"situation":"Во время сопровождения гражданин дважды ударил другого человека."})
        self.assertEqual(status, 503)
        self.assertIn("AI-сервис", answer["error"])

if __name__ == "__main__":
    unittest.main()
