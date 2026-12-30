import base64, hashlib, io, json, os, pathlib, sys, tempfile, threading, unittest, urllib.error, urllib.request, uuid
from unittest import mock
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
        service.TASK_DOCUMENTS_PATH = self.root / ("task-documents-" + uuid.uuid4().hex)
        service.LOGIN_BACKGROUND_DIR = self.root / ("login-background-" + uuid.uuid4().hex)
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

    def call_raw(self, path, body, content_type):
        headers = {"Content-Type": content_type}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{name}={value}" for name, value in self.cookies.items())
        req = urllib.request.Request(self.base + path, data=body, headers=headers, method="POST")
        try:
            res = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as err:
            res = err
        raw = res.read()
        return res.status, json.loads(raw.decode()) if raw else {}

    def call_binary(self, path):
        headers = {}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{name}={value}" for name, value in self.cookies.items())
        req = urllib.request.Request(self.base + path, headers=headers, method="GET")
        try:
            res = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as err:
            res = err
        return res.status, res.headers, res.read()

    def approve_registered_user(self, credentials):
        with service.connect_db() as db:
            user_id = db.execute(
                "SELECT id FROM users WHERE username = ?", (credentials["username"],)
            ).fetchone()["id"]
        status, result = self.call("/api/admin/review", {"userId": user_id, "action": "approve"})
        self.assertEqual(status, 200, result)
        return user_id

    def payload(self, suffix=None):
        suffix = suffix or uuid.uuid4().hex[:8]
        return {"rpName": "John Smith",
                "staticId": "71" + suffix, "username": "staff_" + suffix,
                "password": "CorrectHorseBattery9!", "passwordConfirm": "CorrectHorseBattery9!"}

    def seed_pending_user(self):
        """Create a legacy pending account fixture without exposing public signup."""
        data = self.payload()
        values = service.Handler.normalize_registration(data)
        now = int(service.time.time())
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO users
                   (username, display_name, password_hash, created_at, first_name, last_name,
                    rp_name, static_id, status, role, reviewed_at, reviewed_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (values["username"], values["display_name"], values["password_hash"], now,
                 values["first_name"], values["last_name"], values["rp_name"], values["static_id"],
                 "pending", "user", None, None),
            )
            row = db.execute("SELECT * FROM users WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return data, {"status": "pending", "user": service.clean_user(row)}

    def bootstrap(self):
        data = self.payload("admin" + uuid.uuid4().hex[:5])
        data["bootstrapCode"] = TEST_CODE
        self.admin_credentials = data
        return self.call("/api/admin/bootstrap", data)

    def test_usss_and_criminal_articles_are_separate_and_retrievable(self):
        # An unrelated legal document already in the database must survive a corpus refresh.
        service.KNOWLEDGE_PATH.write_text(json.dumps([
            {"category": "laws", "law_title": "Общий закон штата", "article": "1",
             "title": "Сохранённый источник", "body": "Эта запись не должна удаляться.",
             "source": "Ранее загруженный закон"}
        ], ensure_ascii=False), encoding="utf-8")
        service.import_knowledge_file()

        def article(category, number, title, body):
            law_title = {
                "usss": service.USSS_LAW_TITLE,
                "criminal": service.CRIMINAL_LAW_TITLE,
                "administrative": service.ADMIN_LAW_TITLE,
            }[category]
            return {
                "category": category,
                "law_title": law_title,
                "article": number, "title": title, "body": body,
                "source": "Исходный игровой закон",
            }

        corpus = [
            article("usss", "1", "Статус USSS", "Федеральная юрисдикция и правовая основа Секретной службы."),
            article("usss", "4", "Защитная миссия", "Защита охраняемых лиц и объектов."),
            article("usss", "6", "Права USSS", "Сотрудники вправе задерживать и доставлять подозреваемых в предусмотренных законом случаях."),
            article("usss", "7", "Обязанности USSS", "USSS действует в пределах защитной и охранно-следственной миссий."),
            article("usss", "8", "Физическая сила", "Физическая сила применяется только в законных необходимых случаях."),
            article("usss", "9", "Оружие", "Применение оружия допускается только в предусмотренных законом целях."),
            article("usss", "10", "Специальные средства", "Специальные средства применяются в установленных законом обстоятельствах."),
            article("usss", "13", "Передача региональных дел", "По региональным преступлениям задержанные передаются LSPD или LSCSD по юрисдикции."),
            article("criminal", "1", "Основание ответственности", "1.8.1 Ответственность возможна при наличии всех признаков состава преступления."),
            article("criminal", "2", "Понятие преступления", "2.1 Преступление — виновно совершённое общественно опасное деяние."),
            article("criminal", "4", "Вред при задержании", "4.2.1 Вред при задержании допустим только при необходимости и без превышения мер."),
            article("criminal", "5", "Виды наказаний", "5.2.2 Арест или уголовный штраф после задержания допустимы только при достаточных допустимых доказательствах; порядок регулируется Процессуальным кодексом. 5.2.3 Сотрудник не подменяет суд."),
            article("criminal", "5.9", "Сроки давности", "5.9.1 Проверка сроков давности и условий освобождения от ответственности."),
            article("criminal", "5.13", "Приоритет розыска", "5.13.3 Приоритет розыска определяется соответствующей статьёй и не увеличивается произвольно."),
            article("criminal", "16.4", "Незаконное задержание", "Ответственность за незаконное задержание в случаях, предусмотренных этой статьёй."),
            article("administrative", "1.4", "Понятие административного правонарушения", "Административным правонарушением признаётся действие или бездействие, за которое предусмотрена ответственность."),
            article("administrative", "1.5", "Подведомственность", "USSS включена в перечень должностных лиц, уполномоченных привлекать к административной ответственности."),
            article("administrative", "1.6", "Форма вины", "Умысел, неосторожность и крайняя необходимость."),
            article("administrative", "1.7", "Общие правила наказания", "Малозначительность, запрет повторного наказания за то же деяние."),
            article("administrative", "1.13", "Срок давности", "Срок давности составляет 72 часа, если лицо намеренно не скрывалось."),
            article("administrative", "1.14", "Административное задержание", "Кратковременное ограничение свободы для пресечения правонарушения, установления личности и составления протокола."),
            article("administrative", "2.1", "Мелкое хулиганство", "Наказание: штраф в размере от 5.000$ до 10.000$. Нецензурная брань, драка и курение в общественном месте."),
            article("administrative", "2.5", "Побои", "Нанесение побоев или иных насильственных действий, причинивших физическую боль, но не повлекших вреда здоровью. Наказание: штраф от 5.000$ до 20.000$."),
            article("administrative", "6.4", "Оскорбление", "Оскорбление другого лица. Наказание: штраф от 2.000$ до 5.000$."),
        ]
        service.KNOWLEDGE_PATH.write_text(json.dumps(corpus, ensure_ascii=False), encoding="utf-8")
        service.import_knowledge_file()

        with service.connect_db() as db:
            rows = db.execute(
                "SELECT category, law_title, article FROM legal_articles"
            ).fetchall()
        found = {(row["category"], row["law_title"], row["article"]) for row in rows}
        self.assertIn(("laws", "Общий закон штата", "1"), found)
        self.assertIn(("usss", service.USSS_LAW_TITLE, "6"), found)
        self.assertIn(("criminal", service.CRIMINAL_LAW_TITLE, "5"), found)
        self.assertIn(("administrative", service.ADMIN_LAW_TITLE, "1.5"), found)

        matches = service.legal_matches(
            "Нужно задержать подозреваемого, проверить доказательства и передать его по региональной юрисдикции."
        )
        match_keys = {(row["category"], row["law_title"], row["article"]) for row in matches}
        for number in ("6", "7", "8", "9", "10", "13"):
            self.assertIn(("usss", service.USSS_LAW_TITLE, number), match_keys)
        for number in ("1", "2", "4", "5", "5.9", "5.13", "16.4"):
            self.assertIn(("criminal", service.CRIMINAL_LAW_TITLE, number), match_keys)
        for number in ("1.4", "1.5", "1.6", "1.7", "1.13", "1.14"):
            self.assertIn(("administrative", service.ADMIN_LAW_TITLE, number), match_keys)

        situation = "Гражданин устроил драку в общественном месте, ударил посетителя и причинил физическую боль, вреда здоровью нет."
        local_matches = service.legal_matches(situation)
        local_keys = {(row["category"], row["article"]) for row in local_matches}
        self.assertIn(("administrative", "2.1"), local_keys)
        self.assertIn(("administrative", "2.5"), local_keys)
        answer = service.local_legal_analysis(situation, local_matches)
        self.assertIn("статья 2.5", answer)
        self.assertIn("5.000$", answer)
        self.assertIn("статья 1.5 ч. 1", answer.lower())
        self.assertIn("Процессуальным кодексом", answer)
        self.assertIn("ПРОВЕРЬ НА МЕСТЕ", answer)
        self.assertNotIn("РЕЖИМ РАБОТЫ", answer)


    def test_usss_detention_plan_reads_the_full_miranda_warning_verbatim(self):
        quote = service.MIRANDA_VERBATIM_TEXT
        plan = service.employee_action_plan(
            "Я сотрудник USSS. Нужно задержать гражданина, который напал на посетителя в холле."
        )
        step = next(
            item for item in plan["steps"]
            if "миранд" in item["title"].lower()
        )
        self.assertIn(quote, step["detail"])
        self.assertIn("без пересказа", step["detail"].lower())
        self.assertIn("первом отказе", step["detail"].lower())
        self.assertIn("повторно", step["detail"].lower())

    def test_model_detention_plan_cannot_omit_or_shorten_miranda(self):
        context = {"key": "detention", "mission": "ordinary"}
        original = {
            "steps": [
                {"title": "Представься", "detail": "Назови имя и подразделение."},
                {"title": "Объяви причину", "detail": "Назови основание."},
            ],
            "checks_to_verify": [],
        }
        enforced = service.ensure_miranda_step(original, context)
        miranda = next(item for item in enforced["steps"] if item["title"] == "Зачитай Миранду дословно")
        self.assertEqual(miranda["detail"].count(quote := service.MIRANDA_VERBATIM_TEXT), 1)
        self.assertLessEqual(len(miranda["detail"]), 650)
        self.assertEqual(enforced["steps"][1]["title"], "Зачитай Миранду дословно")

    def test_court_order_execution_also_includes_miranda_script(self):
        plan = service.ensure_miranda_step(
            {"steps": [{"title": "Подготовь исполнение судебного решения или ордера", "detail": "Проверь документ."}]},
            {"key": "general", "mission": "court_order_execution"},
        )
        self.assertTrue(any(service.MIRANDA_VERBATIM_TEXT in item["detail"] for item in plan["steps"]))

    def test_staff_audio_uses_gemini_transcription_and_reports_the_engine(self):
        staff, _ = self.seed_pending_user()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        with service.connect_db() as db:
            staff_id = db.execute("SELECT id FROM users WHERE username = ?", (staff["username"],)).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId": staff_id, "action": "approve"})[0], 200)
        login_status, logged = self.call("/api/auth/login", {
            "username": staff["username"], "password": staff["password"]
        })
        self.assertEqual(login_status, 200, logged)

        expected = "Гражданин публично ругался матом и оскорблял сотрудника."
        with mock.patch.object(service, "transcribe_recording", return_value=(expected, service.GEMINI_ASR_MODEL)):
            status, result = self.call_raw(
                "/api/assistant/transcribe", b"mock-webm-recording" * 24, "audio/webm"
            )
        self.assertEqual(status, 200, result)
        self.assertEqual(result["transcript"], expected)
        self.assertEqual(result["engine"], service.GEMINI_ASR_MODEL)
        self.assertEqual(result["storage"], "temporary-server-processing-only")


    def test_gemini_asr_sends_flac_audio_with_russian_staff_vocabulary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            audio_path = root / "staff-recording.webm"
            audio_path.write_bytes(b"browser audio")
            fake_temp = mock.MagicMock()
            fake_temp.__enter__.return_value = directory
            fake_temp.__exit__.return_value = False

            def fake_ffmpeg(command, **kwargs):
                pathlib.Path(command[-1]).write_bytes(b"fLaC" + b"x" * 256)
                return mock.Mock(returncode=0)

            response = {
                "candidates": [{
                    "content": {
                        "parts": [{"text": "Я сотрудник USSS, нахожусь в ОСПД."}]
                    }
                }]
            }
            with (
                mock.patch.object(service, "GEMINI_ENABLED", True),
                mock.patch.object(service, "GEMINI_API_KEY", "ci-gemini-key"),
                mock.patch.object(service, "GEMINI_ASR_MODEL", "gemini-3.5-flash-lite"),
                mock.patch.object(service.shutil, "which", return_value="/usr/bin/ffmpeg"),
                mock.patch.object(service.tempfile, "TemporaryDirectory", return_value=fake_temp),
                mock.patch.object(service.subprocess, "run", side_effect=fake_ffmpeg),
                mock.patch.object(
                    service, "_open_provider_request",
                    return_value=io.BytesIO(json.dumps(response).encode("utf-8"))
                ) as provider_request,
            ):
                transcript = service._gemini_transcribe_audio(audio_path)

        self.assertEqual(transcript, "Я сотрудник USSS, нахожусь в ОСПД.")
        request = provider_request.call_args.args[0]
        self.assertIn("models/gemini-3.5-flash-lite:generateContent", request.full_url)
        self.assertEqual(request.get_header("X-goog-api-key"), "ci-gemini-key")
        self.assertEqual(provider_request.call_args.args[2], "gemini")
        payload = json.loads(request.data.decode("utf-8"))
        parts = payload["contents"][0]["parts"]
        self.assertIn("ОСПД", parts[0]["text"])
        self.assertIn("ФИБ", parts[0]["text"])
        self.assertEqual(parts[1]["inlineData"]["mimeType"], "audio/flac")
        self.assertTrue(parts[1]["inlineData"]["data"])

    def test_prosecutor_escort_stopped_by_ospd_gets_practical_script_and_conditional_authority(self):
        rows = [
            ("usss", service.USSS_LAW_TITLE, "4", "Защитная миссия",
             "Другие лица могут быть взяты под государственную охрану по приказу Генерального прокурора или Министра национальной безопасности. При сопровождении объекта защитной миссии сотрудники вправе находиться на территории, где вправе находиться сопровождаемое лицо по его приглашению.",
             "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "6", "Права USSS",
             "Секретная служба имеет права в целях выполнения возложенных обязанностей.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "7", "Обязанности USSS",
             "Обеспечивать сопровождение объектов защитной миссии и поддерживать общественный порядок.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "8", "Физическая сила",
             "Физическая сила применяется, если ненасильственные способы не обеспечивают исполнение обязанностей.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "10", "Специальные средства",
             "Специальные средства применяются только в предусмотренных законом целях.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "14", "Правовая защита",
             "Законные требования сотрудников USSS обязательны. Для задержания и обыска есть прямо установленные исключения.", "Тестовый закон"),
            ("criminal", service.CRIMINAL_LAW_TITLE, "17.6", "Неповиновение законному требованию",
             "Неповиновение законному распоряжению или требованию правомочного лица либо воспрепятствование исполнению им служебных обязанностей.", "Тестовый кодекс"),
            ("criminal", service.CRIMINAL_LAW_TITLE, "16.10.1", "Злостное неисполнение судебных актов",
             "Злостное неисполнение судебного акта, постановления прокуратуры или ордера либо воспрепятствование их исполнению сотрудником государственной структуры.", "Тестовый кодекс"),
        ]
        with service.connect_db() as db:
            db.executemany(
                """INSERT INTO legal_articles
                   (category, law_title, article, title, body, source, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(category, law_title, article) DO UPDATE SET
                     title=excluded.title, body=excluded.body,
                     source=excluded.source, updated_at=excluded.updated_at""",
                [(cat, law, number, title, body, source, 1)
                 for cat, law, number, title, body, source in rows],
            )
        situation = "Я сотрудник USSS, сопровождаю прокурора, и сотрудник ОСПД пытается меня остановить. Что мне делать?"
        self.assertTrue(service.is_prosecutor_escort_interference_case(situation))
        matches = service.legal_matches(situation)
        found = {(r["category"], r["article"]) for r in matches}
        for key in (("usss", "4"), ("usss", "7"), ("usss", "14"),
                    ("criminal", "17.6"), ("criminal", "16.10.1")):
            self.assertIn(key, found)
        answer = service.local_legal_analysis(situation, matches)
        self.assertIn("ГОТОВЫЕ ФРАЗЫ", answer)
        self.assertIn("требуете остановиться мне, сопровождаемому прокурору или всей группе", answer)
        self.assertIn("статье 4, части 3, пункт", answer)
        self.assertIn("не заявляй автоматически", answer.lower())
        self.assertIn("сам факт того, что сотрудник оспд произнёс требование", answer.lower())
        self.assertIn("не задерживай сотрудника оспд", answer.lower())
        self.assertIn("отдельного закона или регламента оспд нет", answer.lower())
        self.assertNotIn("примечание к статье 4 ч. 3 отдельно предусматривает особый порядок ограничения числа", answer)

        general = "Я сотрудник USSS, сопровождаю Генерального прокурора, и ОСПД пытается остановить меня."
        general_answer = service.local_legal_analysis(general, service.legal_matches(general))
        self.assertIn("Генеральный прокурор", general_answer)
        self.assertIn("особый порядок ограничения числа сопровождающих", general_answer)

        not_a_stop = "Я сопровождаю прокурора, сотрудник ОСПД проверяет документы, но не останавливает проход."
        self.assertFalse(service.is_prosecutor_escort_interference_case(not_a_stop))

    def test_usss_lobby_interference_produces_two_orders_article_and_cautious_detention(self):
        rows = [
            ("criminal", service.CRIMINAL_LAW_TITLE, "17.6", "Неповиновение законному требованию",
             "Неповиновение законному распоряжению или требованию правомочного лица, либо воспрепятствование исполнению им служебных обязанностей.",
             "Тестовый кодекс"),
            ("usss", service.USSS_LAW_TITLE, "6", "Права USSS",
             "USSS вправе ограничивать доступ и задерживать лиц, подозреваемых в правонарушении.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "8", "Применение физической силы",
             "Физическая сила допускается, когда ненасильственных способов недостаточно.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "10", "Применение специальных средств",
             "Специальные средства допускаются для обеспечения законных требований при отказе.", "Тестовый закон"),
            ("usss", service.USSS_LAW_TITLE, "14", "Правовая защита",
             "Законные требования USSS обязательны для исполнения гражданами.", "Тестовый закон"),
        ]
        with service.connect_db() as db:
            db.executemany(
                """INSERT INTO legal_articles
                   (category, law_title, article, title, body, source, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(category, law_title, article) DO UPDATE SET
                     title=excluded.title, body=excluded.body,
                     source=excluded.source, updated_at=excluded.updated_at""",
                [(cat, law, number, title, body, source, 1)
                 for cat, law, number, title, body, source in rows],
            )
        situation = "В холле здания правительства гражданин пришёл без служебной цели и мешает работать сотрудникам USSS. Что сделать?"
        matches = service.legal_matches(situation)
        self.assertIn(("criminal", service.CRIMINAL_LAW_TITLE, "17.6"),
                      {(r["category"], r["law_title"], r["article"]) for r in matches})
        answer = service.local_legal_analysis(situation, matches)
        self.assertIn("первое устное законное требование", answer.lower())
        self.assertIn("второе устное законное требование", answer.lower())
        self.assertIn("статья 17.6", answer)
        self.assertIn("статья 14 ч. 1", answer.lower())
        self.assertIn("статья 10 ч. 1 п. а", answer.lower())
        self.assertIn("сам факт отсутствия цели визита недостаточен", answer.lower())
        self.assertIn("наручники применяйте как специальное средство", answer.lower())

        harmless = "Гражданин спокойно находится в холле, никому не мешает и не нарушает порядок."
        harmless_matches = service.legal_matches(harmless)
        self.assertNotIn(("criminal", service.CRIMINAL_LAW_TITLE, "17.6"),
                         {(r["category"], r["law_title"], r["article"]) for r in harmless_matches})

    def test_recognition_lexicon_understands_everyday_refusal_and_keeps_safe_cases_separate(self):
        situations = [
            "Стою в холле правительства, зашёл молодой человек бесцельно, я ему два законных требования уже дал, а он не выходит.",
            "Посетитель упёрся и говорит, что никуда не пойдёт после повторного требования покинуть холл.",
            "Молодой человек отказывается выходить из вестибюля после предупреждения покинуть холл.",
            "Человек сидит в фойе и не собирается покидать помещение, хотя ему уже два раза сказали выйти.",
            "Гражданин игнорирует требование уйти из здания правительства и остаётся в холле.",
        ]
        for situation in situations:
            with self.subTest(situation=situation):
                self.assertTrue(service.is_usss_lobby_refusal_case(situation))
                self.assertEqual(service.interpret_situation_context(situation)["key"], "usss_obstruction")
                reply = service.primary_spoken_reply(situation, "")
                self.assertIn("режим ограничения доступа", reply.lower())
                self.assertIn("статье 17.6", reply.lower())
                answer = service.local_legal_analysis(situation, [])
                self.assertIn("ВАЖНЫЙ НЮАНС", answer)
                self.assertIn("два требования сами по себе", answer.lower())
                plan = service.employee_action_plan(situation)
                self.assertEqual(len(plan["steps"]), 3)
                self.assertTrue(plan["checks_to_verify"])

        safe_situations = [
            "Молодой человек спокойно ждёт назначенного приёма в холле, не мешает работе и не отказывается покинуть помещение.",
            "Посетитель пришёл по записи, ожидает сотрудника и никому не мешает.",
            "Гражданин спокойно находится в холле, никому не мешает и не нарушает порядок.",
            "В холле посетитель ждёт приглашения сотрудника; требования покинуть помещение ему не предъявляли.",
        ]
        for situation in safe_situations:
            with self.subTest(situation=situation):
                self.assertFalse(service.is_usss_lobby_refusal_case(situation))
                self.assertFalse(service.is_usss_interference_case(situation))

        without_purpose = "В холле правительства бесцельно находится молодой человек, но он не мешает работе и не получал требования уйти."
        self.assertFalse(service.is_usss_lobby_refusal_case(without_purpose))
        lexicon = service._load_recognition_lexicon()
        self.assertGreaterEqual(
            sum(len(item.get("phrases", [])) for item in lexicon["concepts"].values()),
            250,
        )

    def test_russian_spoken_english_department_acronyms_and_shift_roles(self):
        cases = [
            ("Глава смены эл эс пи ди остановил меня.", {"LSPD"}, "руководитель / старший смены"),
            ("Я сотрудник пи ди, приехал на вызов.", {"PD"}, "сотрудник / офицер / представитель подразделения"),
            ("Агент эф-ай-би проверяет документы.", {"FIB"}, "сотрудник / офицер / представитель подразделения"),
            ("Сотрудник эф би ай прибыл на место.", {"FBI"}, "сотрудник / офицер / представитель подразделения"),
            ("Старший смены лспд вызвал сотрудников.", {"LSPD"}, "руководитель / старший смены"),
            ("Офицер ФИБ общается с начальником смены ПД.", {"FIB", "PD"}, "руководитель / старший смены"),
            ("Сотрудник LSCSD и агент USSS находятся на месте.", {"LSCSD", "USSS"}, "сотрудник / офицер / представитель подразделения"),
        ]
        for situation, expected_codes, expected_position in cases:
            with self.subTest(situation=situation):
                parsed = service.recognize_rp_entities(situation)
                codes = {item["code"] for item in parsed["departments"]}
                self.assertEqual(codes, expected_codes)
                self.assertIn(expected_position, parsed["positions"])
                context = service.interpret_situation_context(situation)
                self.assertTrue(context["departments"])

        # LSPD's spoken spelling ends with "пи-ди"; that suffix is not a second PD.
        self.assertEqual(
            {item["code"] for item in service.recognize_rp_entities("Эл эс пи ди")["departments"]},
            {"LSPD"},
        )
        self.assertEqual(
            {item["code"] for item in service.recognize_rp_entities("Эл эс пи ди и пи ди")["departments"]},
            {"LSPD", "PD"},
        )
        self.assertEqual(
            {item["code"] for item in service.recognize_rp_entities("Сотрудник ПД на смене.")["departments"]},
            {"PD"},
        )
        self.assertEqual(
            {item["code"] for item in service.recognize_rp_entities("Сотрудник ФИБ на смене.")["departments"]},
            {"FIB"},
        )
        self.assertEqual(
            {item["code"] for item in service.recognize_rp_entities("Сотрудник ФБИ на смене.")["departments"]},
            {"FBI"},
        )

    def test_model_result_is_kept_short_and_citations_are_limited(self):
        import sqlite3
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE legal_articles (category TEXT, law_title TEXT, article TEXT, title TEXT, body TEXT)"
        )
        for number in range(1, 7):
            connection.execute(
                "INSERT INTO legal_articles VALUES (?, ?, ?, ?, ?)",
                ("criminal", service.CRIMINAL_LAW_TITLE, str(number), "Article " + str(number), "Text " + str(number)),
            )
        rows = connection.execute("SELECT * FROM legal_articles").fetchall()
        long_text = "Подробное объяснение. " * 100
        result = service._validate_local_model_result({
            "quick_reply": long_text,
            "summary": long_text,
            "legal_analysis": long_text,
            "important_nuance": long_text,
            "steps": [{"title": "Шаг " + str(i), "detail": long_text} for i in range(6)],
            "checks_to_verify": [long_text for _ in range(6)],
            "selected_references": [
                {"category": "criminal", "article": str(i), "reason": long_text}
                for i in range(1, 7)
            ],
        }, rows, situation="")
        self.assertIsNotNone(result)
        self.assertLessEqual(len(result["quick_reply"]), 650)
        self.assertLessEqual(len(result["summary"]), 450)
        self.assertLessEqual(len(result["legal_analysis"]), 450)
        self.assertLessEqual(len(result["important_nuance"]), 220)
        self.assertEqual(len(result["steps"]), 6)
        self.assertLessEqual(len(result["steps"][0]["detail"]), 340)
        self.assertEqual(len(result["checks_to_verify"]), 2)
        self.assertLessEqual(len(result["selected_references"]), 2)
        self.assertLessEqual(len(result["selected_references"][0]["reason"]), 280)
        connection.close()

    def test_local_model_result_cannot_cite_articles_outside_the_legal_candidates(self):
        import sqlite3
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE legal_articles (category TEXT, law_title TEXT, article TEXT, title TEXT, body TEXT)"
        )
        connection.execute(
            "INSERT INTO legal_articles VALUES (?, ?, ?, ?, ?)",
            ("criminal", service.CRIMINAL_LAW_TITLE,
             "17.6", "Неповиновение", "Неповиновение законному требованию правомочного лица."),
        )
        rows = connection.execute("SELECT * FROM legal_articles").fetchall()
        model_output = {
            "quick_reply": "Я сотрудник USSS. Прошу прекратить нарушение.",
            "summary": "Проверяемая ситуация.",
            "mission_label": "Служебное мероприятие",
            "incident_label": "Возможное неповиновение",
            "legal_analysis": "Нужно проверить обстоятельства и законность требования.",
            "important_nuance": "Само присутствие не доказывает правонарушение.",
            "steps": [{"title": "Зафиксируй", "detail": "Сохрани видео и данные свидетелей."}],
            "checks_to_verify": ["Проверь полномочия и законность требования."],
            "selected_references": [
                {"category": "criminal", "article": "17.6", "reason": "Соответствует проверяемым фактам."},
                {"category": "criminal", "article": "99.99", "reason": "Вымышленная статья."},
                {"category": "administrative", "article": "17.6", "reason": "Неверная категория."},
            ],
            "recognized_departments": ["LSPD", "NOT_A_REAL_UNIT"],
            "recognized_positions": ["старший смены"],
        }
        try:
            trusted_entities = {"departments": [{"code": "LSPD"}], "positions": ["старший смены"]}
            validated = service._validate_local_model_result(
                model_output, rows, trusted_entities,
                situation="В холле правительства гражданин не исполняет законное требование USSS и мешает работать сотрудникам."
            )
            self.assertEqual(len(validated["selected_references"]), 1)
            self.assertEqual(validated["selected_references"][0]["row"]["article"], "17.6")
            self.assertEqual(validated["recognized_departments"], ["LSPD"])
            self.assertEqual(validated["recognized_positions"], ["старший смены"])
            self.assertTrue(validated["steps"])
            self.assertTrue(validated["checks_to_verify"])
        finally:
            connection.close()

    def test_local_model_ready_requires_expected_loaded_model_alias(self):
        class FakeResponse:
            def __init__(self, payload, status=200):
                self.payload = payload
                self.status = status
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def read(self, size=-1):
                return json.dumps(self.payload).encode("utf-8")

        loaded = {"data": [{"id": "majestic-gov", "object": "model"}]}
        unloaded = {"data": [{"id": "another-model", "object": "model"}]}
        with mock.patch.object(service, "LOCAL_LLM_ENABLED", True):
            with mock.patch.object(service.urllib.request, "urlopen", return_value=FakeResponse(loaded)):
                self.assertTrue(service._local_model_ready())
            with mock.patch.object(service.urllib.request, "urlopen", return_value=FakeResponse(unloaded)):
                self.assertFalse(service._local_model_ready())

    def test_local_model_is_disabled_without_local_runtime_configuration(self):
        with (
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "GEMINI_ENABLED", False),
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", ""),
        ):
            self.assertFalse(service._local_model_ready())
            self.assertIsNone(service._call_local_language_model(
                "Сотрудник LSPD находится на месте.",
                service.interpret_situation_context("Сотрудник LSPD находится на месте."),
                [],
            ))

    def test_colloquial_russian_incidents_drive_scenario_and_legal_candidate_retrieval(self):
        cases = [
            ("Посетитель вмазал другому человеку.", "violence_or_threat"),
            ("Парень устроил махач и отправил второго в нокаут.", "violence_or_threat"),
            ("Посетитель достал ствол и направил его на сотрудника.", "violence_or_threat"),
            ("Гражданина повязали и увезли в участок.", "detention"),
            ("Сотрудник прошмонал сумку посетителя.", "search"),
            ("Мужчина разбил окно и покорёжил машину.", "property_damage"),
            ("В холле дебошит и орёт матом.", "public_disorder"),
            ("В машине нашли закладку и пакет с порошком.", "controlled_substances"),
            ("Водитель скрылся с места ДТП после того, как сбил пешехода.", "vehicle_incident"),
        ]
        for situation, expected in cases:
            with self.subTest(situation=situation):
                self.assertEqual(service.interpret_situation_context(situation)["key"], expected)

        with service.connect_db() as db:
            db.execute(
                """INSERT INTO legal_articles
                   (category, law_title, article, title, body, source, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(category, law_title, article) DO UPDATE SET
                     title=excluded.title, body=excluded.body, source=excluded.source""",
                ("administrative", service.ADMIN_LAW_TITLE, "2.5", "Побои",
                 "Побои, причинившие физическую боль, но не повлекшие вреда здоровью.",
                 "Тестовый кодекс", 1),
            )
        matches = service.legal_matches("Гражданин вмазал посетителю и причинил ему физическую боль.")
        self.assertIn(
            ("administrative", service.ADMIN_LAW_TITLE, "2.5"),
            {(row["category"], row["law_title"], row["article"]) for row in matches},
        )

    def test_local_legal_engine_does_not_need_external_ai_configuration(self):
        os.environ.pop("MAJESTIC_AI_API_KEY", None)
        os.environ.pop("MAJESTIC_AI_MODEL", None)
        with service.connect_db() as db:
            db.executemany(
                """INSERT INTO legal_articles
                   (category, law_title, article, title, body, source, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                [
                    ("administrative", service.ADMIN_LAW_TITLE, "1.4", "Определение",
                     "Административным правонарушением признаётся действие или бездействие.",
                     "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "1.5", "Подведомственность",
                     "USSS вправе привлекать к административной ответственности.",
                     "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "1.6", "Форма вины",
                     "Умысел и неосторожность.", "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "1.7", "Наказание",
                     "Устное замечание при малозначительности.", "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "1.13", "Давность",
                     "Срок давности 72 часа.", "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "1.14", "Задержание",
                     "Кратковременное административное задержание.", "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "2.1", "Мелкое хулиганство",
                     "Наказание: штраф от 5.000$ до 10.000$. Нецензурная брань в общественном месте.",
                     "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "6.4", "Оскорбление",
                     "Наказание: штраф от 5.000$ до 15.000$. Оскорбление в неприличной форме.",
                     "Тестовый кодекс", 1),
                    ("administrative", service.ADMIN_LAW_TITLE, "2.5", "Побои",
                     "Наказание: штраф в размере от 5.000$ до 20.000$. Побои, причинившие физическую боль, но не вред здоровью.",
                     "Тестовый кодекс", 1),
                ],
            )
        situation = "Гражданин ударил другого посетителя, причинил физическую боль, вреда здоровью нет."
        rows = service.legal_matches(situation)
        answer = service.local_legal_analysis(situation, rows)
        self.assertIn("статья 2.5", answer)
        self.assertIn("5.000$", answer)
        self.assertIn("ПРОВЕРЬ НА МЕСТЕ", answer)
        self.assertNotIn("автономный правовой модуль", answer.lower())
        verbal_situation = "Гражданин публично ругался матом и оскорблял сотрудника."
        verbal_answer = service.local_legal_analysis(
            verbal_situation, service.legal_matches(verbal_situation)
        )
        self.assertIn("статья 2.1", verbal_answer)
        self.assertIn("статья 6.4", verbal_answer)
        self.assertNotIn("настроенное защищённое подключение AI-сервиса", answer)

    def test_usss_escort_presence_question_at_ospd_gets_short_operational_answer(self):
        situation = (
            "Я сотрудник USSS, мы зашли в ОСПД на сопровождение. "
            "Сотрудник спрашивает: «Что делаю я тут?»"
        )
        context = service.interpret_situation_context(situation)
        self.assertEqual(context["mission"], "protective_escort")
        self.assertEqual(context["key"], "escort_ospd_presence")
        self.assertIn("Сопровождение в ОСПД", context["mission_label"])

        reply = service.primary_spoken_reply(situation, "")
        self.assertIn("Я сотрудник USSS", reply)
        self.assertIn("нахожусь в оспд", reply.lower())
        self.assertIn("предъявить удостоверение", reply)
        self.assertNotIn("Миранду", reply)
        self.assertNotIn("задерж", reply.lower())

        plan = service.employee_action_plan(situation)
        self.assertEqual(len(plan["steps"]), 3)
        self.assertIn("объясни цель присутствия", plan["steps"][0]["title"].lower())
        self.assertIn("предъяви служебное удостоверение", plan["steps"][1]["detail"].lower())
        self.assertIn("конкретное ограничение доступа", plan["steps"][2]["detail"].lower())
        self.assertFalse(any("миранд" in item["title"].lower() for item in plan["steps"]))

        answer = service.local_legal_analysis(situation, service.legal_matches(situation))
        self.assertIn("статья 4 ч. 3 п.", answer.lower())
        self.assertNotIn("уголовный кодекс", answer.lower())
        self.assertNotIn("административный кодекс", answer.lower())

        articles = service.build_legal_window_articles(
            situation, service.legal_matches(situation), limit=1
        )
        self.assertEqual(len(articles), 1)
        self.assertEqual(articles[0]["article"], "4")
        steps = service.attach_action_step_legal_basis(
            situation, plan["steps"], service.legal_matches(situation)
        )
        self.assertEqual(sum(len(item["legal_basis"]) for item in steps), 1)

        enforced = service.ensure_miranda_step(plan, context)
        self.assertFalse(any("миранд" in item["title"].lower() for item in enforced["steps"]))

    def test_situation_interpreter_extracts_roles_actions_and_primary_reply(self):
        escort = "Я сотрудник USSS, сопровождаю прокурора, сотрудник ОСПД пытается остановить меня."
        context = service.interpret_situation_context(escort)
        self.assertEqual(context["key"], "prosecutor_escort_stop")
        self.assertIn("сотрудник USSS", context["roles"])
        self.assertIn("сотрудник ОСПД", context["roles"])
        self.assertIn("прокурор", context["roles"])
        self.assertIn("сопровождение / охрана", context["actions"])
        escort_answer = service.local_legal_analysis(escort, service.legal_matches(escort))
        spoken = service.primary_spoken_reply(escort, escort_answer)
        self.assertIn("Я сотрудник USSS", spoken)
        self.assertNotIn("ЕСС", spoken)
        self.assertIn("на каком правовом основании", spoken.lower())

        detention = "Я сотрудник USSS. Мне нужно задержать гражданина, который напал на посетителя."
        detention_context = service.interpret_situation_context(detention)
        self.assertEqual(detention_context["key"], "detention")
        self.assertIn("задержание / ограничение свободы", detention_context["actions"])
        detention_reply = service.primary_spoken_reply(
            detention, service.local_legal_analysis(detention, service.legal_matches(detention))
        )
        self.assertIn("Я сотрудник USSS", detention_reply)
        self.assertIn("безопасность участников", detention_reply.lower())
        self.assertNotIn("кто принимает решение", detention_reply.lower())

        search = "Сотрудник требует провести досмотр личных вещей гражданина."
        self.assertEqual(service.interpret_situation_context(search)["key"], "search")
        disorder = "Гражданин матерился в холле и нарушал общественный порядок."
        self.assertEqual(service.interpret_situation_context(disorder)["key"], "public_disorder")
        disorder_reply = service.primary_spoken_reply(
            disorder, service.local_legal_analysis(disorder, service.legal_matches(disorder))
        )
        self.assertIn("прекратить действия, нарушающие общественный порядок", disorder_reply)
        generic = "Мне нужно понять, как правильно действовать в этой ситуации с сотрудником."
        generic_context = service.interpret_situation_context(generic)
        self.assertEqual(generic_context["key"], "general")
        self.assertTrue(service.primary_spoken_reply(generic, "Нет готовых реплик."))
        model_phrase = "Я сотрудник USSS. Прошу сохранять спокойствие, я проверю обстоятельства."
        self.assertEqual(
            service.primary_spoken_reply(generic, "Нет готовых реплик.", model_phrase),
            model_phrase,
        )
        escort_mission = "Я сотрудник USSS, сопровождаю охраняемое лицо по служебному заданию."
        escort_reply = service.primary_spoken_reply(escort_mission, "", "Неверная реплика модели.")
        self.assertEqual(
            escort_reply,
            "Я сотрудник USSS, выполняю задачу сопровождения охраняемого лица. "
            "Нахожусь при исполнении служебных обязанностей. При необходимости готов предъявить "
            "удостоверение и разъяснить правовое основание сопровождения.",
        )

        no_stop = "Я сопровождаю прокурора, сотрудник ОСПД проверяет документы, но не останавливает проход."
        self.assertFalse(service.is_prosecutor_escort_interference_case(no_stop))
        self.assertEqual(service.interpret_situation_context(no_stop)["key"], "general")

    def test_usss_employee_action_plan_identifies_and_guides_the_officer(self):
        general = service.employee_action_plan(
            "Я сотрудник USSS. Гражданин спорит со мной у входа в государственное здание."
        )
        titles = [step["title"] for step in general["steps"]]
        self.assertIn("Представься и покажи удостоверение", titles)
        identity_step = next(step for step in general["steps"] if "удостоверение" in step["title"].lower())
        self.assertIn("предъяви служебное удостоверение", identity_step["detail"].lower())
        self.assertIn("само по себе не создаёт дополнительных полномочий", identity_step["detail"].lower())
        self.assertTrue(general["checks_to_verify"])
        self.assertNotIn("follow_up_question", general)

        escort = service.employee_action_plan(
            "Я сотрудник USSS, сопровождаю прокурора, сотрудник ОСПД пытается остановить меня."
        )
        escort_text = " ".join(step["detail"] for step in escort["steps"]).lower()
        self.assertIn("статус сопровождаемого лица", escort_text)
        self.assertIn("не пытайся разрешить спор между ведомствами силой", escort_text)

        escort_context = service.interpret_situation_context(
            "Я сотрудник USSS, сопровождаю прокурора на выездном мероприятии за пределами здания USSS."
        )
        self.assertEqual(escort_context["mission"], "protective_escort")
        escort_plan = service.employee_action_plan(
            "Я сотрудник USSS, сопровождаю прокурора на выездном мероприятии за пределами здания USSS."
        )
        escort_titles = [step["title"] for step in escort_plan["steps"]]
        self.assertIn("Выполняй задачу сопровождения", escort_titles)
        self.assertTrue(any("не ограничено территорией USSS" in item for item in escort_plan["checks_to_verify"]))
        self.assertNotIn("follow_up_question", escort_plan)

        field_context = service.interpret_situation_context(
            "Я сотрудник USSS, выехал на оперативное мероприятие по поручению руководителя."
        )
        self.assertEqual(field_context["mission"], "field_operation")
        field_plan = service.employee_action_plan(
            "Я сотрудник USSS, выехал на оперативное мероприятие по поручению руководителя."
        )
        self.assertIn("Подготовь выездное мероприятие", [step["title"] for step in field_plan["steps"]])

        court_context = service.interpret_situation_context(
            "Я сотрудник USSS, еду исполнять решение суда об аресте гражданина по ордеру."
        )
        self.assertEqual(court_context["mission"], "court_order_execution")
        court_plan = service.employee_action_plan(
            "Я сотрудник USSS, еду исполнять решение суда об аресте гражданина по ордеру."
        )
        self.assertIn("Подготовь исполнение судебного решения или ордера",
                      [step["title"] for step in court_plan["steps"]])
        court_answer = service.local_legal_analysis(
            "Я сотрудник USSS, еду исполнять решение суда об аресте гражданина по ордеру.",
            service.legal_matches("Я сотрудник USSS, еду исполнять решение суда об аресте гражданина по ордеру.")
        )
        self.assertIn("Статья 16.10.1", court_answer)
        self.assertIn("резолютивную часть", court_answer)

        detention = service.employee_action_plan(
            "Я сотрудник USSS. Нужно задержать гражданина, который напал на посетителя в холле."
        )
        detention_text = " ".join(step["detail"] for step in detention["steps"]).lower()
        self.assertIn("статье 1.14", detention_text)
        self.assertNotIn("процессуальный кодекс в базе отсутствует", detention_text)
        self.assertIn("статье 16", detention_text)

        search = service.employee_action_plan(
            "Сотрудник USSS должен провести досмотр личных вещей гражданина в здании."
        )
        search_text = " ".join(step["detail"] for step in search["steps"]).lower()
        self.assertIn("не начинай досмотр без отдельного основания", " ".join(
            step["title"].lower() for step in search["steps"]
        ))
        self.assertIn("цель, предмет и пределы", search_text)


    def test_constitution_procedural_and_ethics_sources_are_imported(self):
        corpus = [
            {"category": "constitution", "law_title": service.CONSTITUTION_LAW_TITLE,
             "article": "123", "title": "Внутренние правила не распространяются на граждан",
             "body": "Статья 123. Внутренние правила и приказы руководства государственных органов распространяются только на сотрудников и не могут распространяться на граждан.",
             "source": "Конституция штата Сан-Андреас"},
            {"category": "constitution", "law_title": service.CONSTITUTION_LAW_TITLE,
             "article": "32", "title": "Ограничение прав",
             "body": "Статья 32. Ограничение прав и свобод личности допускается только в случаях, предусмотренных законом.",
             "source": "Конституция штата Сан-Андреас"},
            {"category": "procedural", "law_title": service.PROCEDURAL_LAW_TITLE,
             "article": "16", "title": "Основания задержания",
             "body": "Статья 16. Задержание возможно только при наличии перечисленных оснований.",
             "source": "Процессуальный кодекс"},
            {"category": "procedural", "law_title": service.PROCEDURAL_LAW_TITLE,
             "article": "31", "title": "Видео- и фотофиксация",
             "body": "Статья 31. Государственный служащий обязан вести видеофиксацию при пресечении правонарушения.",
             "source": "Процессуальный кодекс"},
            {"category": "procedural", "law_title": service.PROCEDURAL_LAW_TITLE,
             "article": "36", "title": "Стадии применения силы",
             "body": "Статья 36. Требования должны быть исполнимыми и законными.",
             "source": "Процессуальный кодекс"},
            {"category": "ethics", "law_title": service.ETHICS_LAW_TITLE,
             "article": "8.1", "title": "Объективность и уважительное взаимодействие",
             "body": "Статья 8.1. Сотрудник обязан соблюдать объективность и уважительное общение.",
             "source": "Этический кодекс"},
            {"category": "ethics", "law_title": service.ETHICS_LAW_TITLE,
             "article": "9", "title": "Пределы полномочий",
             "body": "Статья 9. Сотрудник действует в пределах полномочий, предоставленных законодательством.",
             "source": "Этический кодекс"},
        ]
        service.KNOWLEDGE_PATH.write_text(json.dumps(corpus, ensure_ascii=False), encoding="utf-8")
        service.import_knowledge_file()
        self.assertTrue({"constitution", "procedural", "ethics"}.issubset(service.CATEGORIES))
        with service.connect_db() as db:
            rows = db.execute("SELECT category, law_title, article FROM legal_articles").fetchall()
        found = {(r["category"], r["law_title"], r["article"]) for r in rows}
        self.assertIn(("constitution", service.CONSTITUTION_LAW_TITLE, "123"), found)
        self.assertIn(("procedural", service.PROCEDURAL_LAW_TITLE, "16"), found)
        self.assertIn(("ethics", service.ETHICS_LAW_TITLE, "8.1"), found)
        situation = "Я сотрудник USSS. Посетитель в холле не выходит после законного требования."
        matches = service.legal_matches(situation)
        refs = {(r["category"], r["article"]) for r in matches}
        self.assertIn(("constitution", "123"), refs)
        self.assertIn(("procedural", "16"), refs)
        self.assertIn(("procedural", "36"), refs)
        self.assertIn(("ethics", "8.1"), refs)

    def test_assistant_exposes_two_result_windows_and_step_references(self):
        situation = "Я сотрудник USSS. Посетитель зашёл в холл и не выходит после двух требований."
        service.KNOWLEDGE_PATH.write_text(json.dumps([
            {"category": "usss", "law_title": service.USSS_LAW_TITLE, "article": "6",
             "title": "Права USSS", "body": "Полномочия Секретной службы.", "source": "Закон о USSS"},
            {"category": "criminal", "law_title": service.CRIMINAL_LAW_TITLE, "article": "17.6",
             "title": "Неповиновение", "body": "Неповиновение законному требованию.", "source": "УК"},
            {"category": "constitution", "law_title": service.CONSTITUTION_LAW_TITLE, "article": "123",
             "title": "Внутренние правила", "body": "Внутренние приказы не распространяются на граждан.", "source": "Конституция"},
            {"category": "constitution", "law_title": service.CONSTITUTION_LAW_TITLE, "article": "32",
             "title": "Ограничение прав", "body": "Ограничение прав возможно только по закону.", "source": "Конституция"},
            {"category": "procedural", "law_title": service.PROCEDURAL_LAW_TITLE, "article": "16",
             "title": "Основания задержания", "body": "Задержание требует самостоятельного основания.", "source": "Процессуальный кодекс"},
            {"category": "procedural", "law_title": service.PROCEDURAL_LAW_TITLE, "article": "31",
             "title": "Видео- и фотофиксация", "body": "Видеофиксация обязательна в предусмотренных случаях.", "source": "Процессуальный кодекс"},
            {"category": "procedural", "law_title": service.PROCEDURAL_LAW_TITLE, "article": "36",
             "title": "Стадии применения силы", "body": "Требования должны быть законными и исполнимыми.", "source": "Процессуальный кодекс"},
            {"category": "ethics", "law_title": service.ETHICS_LAW_TITLE, "article": "8.1",
             "title": "Объективность", "body": "Сотрудник должен сохранять объективность.", "source": "Этический кодекс"},
            {"category": "ethics", "law_title": service.ETHICS_LAW_TITLE, "article": "9",
             "title": "Пределы полномочий", "body": "Действовать только в пределах полномочий.", "source": "Этический кодекс"},
        ], ensure_ascii=False), encoding="utf-8")
        service.import_knowledge_file()
        matches = service.legal_matches(situation)
        plan = service.employee_action_plan(situation)
        enriched = service.attach_action_step_legal_basis(situation, plan["steps"], matches)
        self.assertTrue(enriched)
        self.assertTrue(any(step["legal_basis"] for step in enriched))
        self.assertTrue(all(len(step["legal_basis"]) <= 1 for step in enriched))
        articles = service.build_legal_window_articles(situation, matches)
        self.assertTrue(any(item["article"] == "123" for item in articles))
        self.assertTrue(any(item["article"] == "16" for item in articles))


    def test_negated_events_do_not_create_false_incident_or_detention_classification(self):
        safe_descriptions = [
            "Гражданин не ударил посетителя и не угрожал оружием; конфликта не было.",
            "Задержание не проводили, обыск не выполняли, человека сразу отпустили.",
            "В холле человек спокойно ждёт приёма, не мешает сотрудникам и не отказывается выполнять требования.",
            "Ордер не выдавали, судебное решение не исполняли и задерживать никого не нужно.",
        ]
        for situation in safe_descriptions:
            with self.subTest(situation=situation):
                context = service.interpret_situation_context(situation)
                self.assertNotIn(
                    context["key"],
                    {"violence_or_threat", "detention", "search", "court_order_execution"},
                )
                self.assertFalse(service._positive_concept_present(situation, "physical_assault"))
                self.assertFalse(service._positive_concept_present(situation, "weapon_threat"))

        positive = "Посетитель ударил сотрудника и направил на него оружие."
        self.assertEqual(service.interpret_situation_context(positive)["key"], "violence_or_threat")
        self.assertTrue(service._positive_concept_present(positive, "physical_assault"))

    def test_semantic_retrieval_understands_russian_colloquial_word_families(self):
        with service.connect_db() as db:
            db.execute(
                """INSERT INTO legal_articles
                   (category, law_title, article, title, body, source, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(category, law_title, article) DO UPDATE SET
                     title=excluded.title, body=excluded.body, source=excluded.source""",
                ("administrative", service.ADMIN_LAW_TITLE, "2.5", "Побои",
                 "Нанесение побоев или иных насильственных действий, причинивших физическую боль, но не повлекших вреда здоровью.",
                 "Тестовый кодекс", 1),
            )
        situation = "Парень вмазал посетителю, после чего тот жаловался на боль, но травм не было."
        rows = service.legal_matches(situation)
        keys = {(row["category"], row["article"]) for row in rows}
        self.assertIn(("administrative", "2.5"), keys)
        scores = service._semantic_retrieval_scores(situation, rows)
        article = next(row for row in rows if row["category"] == "administrative" and row["article"] == "2.5")
        self.assertGreater(scores.get(("administrative", service.ADMIN_LAW_TITLE, "2.5"), 0), 0)
        self.assertTrue(service._article_candidate_is_applicable(situation, article, scores))

    def test_article_applicability_gate_rejects_denied_offences(self):
        import sqlite3
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE legal_articles (category TEXT, law_title TEXT, article TEXT, title TEXT, body TEXT)"
        )
        connection.executemany(
            "INSERT INTO legal_articles VALUES (?, ?, ?, ?, ?)",
            [
                ("criminal", service.CRIMINAL_LAW_TITLE, "17.6", "Неповиновение",
                 "Неповиновение законному требованию правомочного лица или воспрепятствование исполнению обязанностей."),
                ("administrative", service.ADMIN_LAW_TITLE, "2.5", "Побои",
                 "Побои, причинившие физическую боль, но не повлекшие вреда здоровью."),
                ("constitution", service.CONSTITUTION_LAW_TITLE, "123", "Внутренние правила",
                 "Внутренние правила государственных органов распространяются только на сотрудников и не применяются к гражданам."),
            ],
        )
        rows = connection.execute("SELECT * FROM legal_articles").fetchall()
        safe = "Внутренние правила государственного ведомства сами по себе не создают требований для гражданина, который спокойно ждёт приёма."
        self.assertFalse(service._article_candidate_is_applicable(safe, rows[0]))
        self.assertFalse(service._article_candidate_is_applicable(safe, rows[1]))
        self.assertTrue(service._article_candidate_is_applicable(safe, rows[2]))
        connection.close()


    def test_article_specific_guardrails_respect_elements_and_statutory_exceptions(self):
        import sqlite3
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE legal_articles (category TEXT, law_title TEXT, article TEXT, title TEXT, body TEXT)"
        )
        connection.executemany(
            "INSERT INTO legal_articles VALUES (?, ?, ?, ?, ?)",
            [
                ("criminal", service.CRIMINAL_LAW_TITLE, "17.6", "Неповиновение",
                 "Неповиновение законному распоряжению или требованию правомочного лица либо воспрепятствование исполнению обязанностей."),
                ("criminal", service.CRIMINAL_LAW_TITLE, "16.10.1", "Злостное неисполнение",
                 "Злостное неисполнение вступивших в законную силу судебных актов и ордеров."),
                ("administrative", service.ADMIN_LAW_TITLE, "2.5", "Побои",
                 "Причинение физической боли без вреда здоровью."),
                ("administrative", service.ADMIN_LAW_TITLE, "3.12", "Воспрепятствование журналисту",
                 "Незаконное ограничение законной профессиональной деятельности журналиста."),
                ("procedural", service.PROCEDURAL_LAW_TITLE, "28", "Личный обыск и личный досмотр",
                 "Личный досмотр допускается только в прямо предусмотренных настоящей статьёй случаях."),
                ("procedural", service.PROCEDURAL_LAW_TITLE, "29", "Осмотр и обыск транспорта",
                 "Визуальный осмотр не допускает вскрытия закрытых отсеков без отдельного основания."),
            ],
        )
        rows = {
            (row["category"], row["article"]): row
            for row in connection.execute("SELECT * FROM legal_articles").fetchall()
        }
        try:
            peaceful_lobby = "Посетитель спокойно ждёт приёма в холле правительства. Внутренний приказ ведомства висит на стене."
            self.assertEqual(service._article_specific_review(peaceful_lobby, rows[("criminal", "17.6")])["status"], "excluded")

            refusal = "Я сотрудник USSS. В холле правительства посетитель не выходит после того, как я дважды потребовал покинуть помещение."
            review = service._article_specific_review(refusal, rows[("criminal", "17.6")])
            self.assertEqual(review["status"], "conditional")
            self.assertIn("законным", review["note"])
            self.assertTrue(service._article_candidate_is_applicable(refusal, rows[("criminal", "17.6")]))

            ordinary_order_execution = "Я сотрудник USSS, исполняю действующий судебный ордер на задержание; человек сотрудничает и не препятствует исполнению."
            self.assertEqual(service._article_specific_review(
                ordinary_order_execution, rows[("criminal", "16.10.1")]
            )["status"], "excluded")

            obstructed_document = "Я сотрудник USSS. Судебное решение вступило в законную силу, но сотрудник госструктуры мешает его исполнению."
            obstruction_review = service._article_specific_review(
                obstructed_document, rows[("criminal", "16.10.1")]
            )
            self.assertEqual(obstruction_review["status"], "conditional")
            self.assertIn("воспрепятствовании", obstruction_review["note"])
            self.assertGreater(service._row_relevance_score(
                obstructed_document, rows[("criminal", "16.10.1")]
            ), 0)
            self.assertTrue(service._article_candidate_is_applicable(
                obstructed_document, rows[("criminal", "16.10.1")]
            ))

            beating_without_injury = "Парень вмазал посетителю, тот жаловался на физическую боль, травм не было."
            self.assertEqual(service._article_specific_review(
                beating_without_injury, rows[("administrative", "2.5")]
            )["status"], "applicable")
            beating_with_injury = "Парень ударил посетителя и причинил вред здоровью, у потерпевшего перелом."
            self.assertEqual(service._article_specific_review(
                beating_with_injury, rows[("administrative", "2.5")]
            )["status"], "excluded")

            journalist_filming = "Журналист Weazel News спокойно снимает холл на камеру."
            self.assertEqual(service._article_specific_review(
                journalist_filming, rows[("administrative", "3.12")]
            )["status"], "excluded")
            journalist_obstructed = "Сотрудник запретил журналисту Weazel News вести съёмку и отобрал камеру."
            self.assertEqual(service._article_specific_review(
                journalist_obstructed, rows[("administrative", "3.12")]
            )["status"], "conditional")

            ordinary_lobby_search = "Сотрудник USSS прошмонал сумку посетителя в обычном холле правительства."
            self.assertEqual(service._article_specific_review(
                ordinary_lobby_search, rows[("procedural", "28")]
            )["status"], "excluded")
            capitol_search = "Сотрудник USSS провёл личный досмотр посетителя в здании Капитолия."
            self.assertEqual(service._article_specific_review(
                capitol_search, rows[("procedural", "28")]
            )["status"], "conditional")

            car_compartment = "Сотрудник визуально осмотрел автомобиль и открыл закрытый багажник без ордера Car Search."
            self.assertEqual(service._article_specific_review(
                car_compartment, rows[("procedural", "29")]
            )["status"], "conditional")
        finally:
            connection.close()

    def test_legal_relationship_matrix_groups_authority_procedure_and_rights(self):
        import sqlite3
        situation = "Я сотрудник USSS. В холле правительства посетитель не выходит: я дважды потребовал покинуть помещение."
        groups = service._active_legal_relationship_groups(situation)
        group_keys = {key for key, _ in groups}
        self.assertIn("lobby_refusal", group_keys)

        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE legal_articles (category TEXT, law_title TEXT, article TEXT, title TEXT, body TEXT, source TEXT)"
        )
        connection.executemany(
            "INSERT INTO legal_articles VALUES (?, ?, ?, ?, ?, ?)",
            [
                ("criminal", service.CRIMINAL_LAW_TITLE, "17.6", "Неповиновение",
                 "Неповиновение законному распоряжению или требованию правомочного лица либо воспрепятствование исполнению обязанностей.",
                 "Тестовый корпус"),
                ("constitution", service.CONSTITUTION_LAW_TITLE, "123", "Внутренние правила ведомств",
                 "Внутренние правила государственных органов распространяются только на сотрудников и не могут распространяться на граждан.",
                 "Тестовый корпус"),
            ],
        )
        rows = connection.execute(
            "SELECT category, law_title, article, title, body, source FROM legal_articles"
        ).fetchall()
        try:
            candidate = next(row for row in rows if row["category"] == "criminal" and row["article"] == "17.6")
            self.assertTrue(service.is_usss_interference_case(situation), "general lobby detector did not activate")
            self.assertEqual(service._article_specific_review(situation, candidate)["status"], "conditional")
            self.assertGreater(service._row_relevance_score(situation, candidate), 0)
            self.assertTrue(service._article_candidate_is_applicable(situation, candidate), "final 17.6 gate rejected the article")

            payload = service.build_legal_relationship_groups(situation, rows)
            self.assertTrue(payload)
            lobby = next(item for item in payload if item["key"] == "lobby_refusal")
            self.assertTrue(any("17.6" in ref for ref in lobby["references"]), f"relationship references omitted 17.6: {lobby['references']!r}")
            self.assertTrue(any("123" in ref for ref in lobby["references"]))

            metadata = service._article_relationship_metadata(situation, candidate, rows)
            self.assertEqual(metadata["legal_role"], "Возможная ответственность")
            self.assertEqual(metadata["applicability_status"], "conditional")
            self.assertIn(lobby["title"], metadata["relationship_groups"])
        finally:
            connection.close()

    def test_relationship_matrix_separates_personal_search_from_vehicle_inspection(self):
        personal_search = "Сотрудник USSS прошмонал карманы посетителя в обычном холле."
        vehicle_inspection = "Сотрудник USSS визуально осматривает автомобиль по ориентировке."
        self.assertIn("search", {key for key, _ in service._active_legal_relationship_groups(personal_search)})
        self.assertIn("search", {key for key, _ in service._active_legal_relationship_groups(vehicle_inspection)})
        self.assertEqual(
            service._legal_role_label("procedural", "28"),
            "Пределы личного досмотра и обыска",
        )
        self.assertEqual(
            service._legal_role_label("procedural", "29"),
            "Пределы осмотра и обыска транспорта",
        )

    def test_connect_db_closes_file_handles_when_transaction_scope_ends(self):
        connection = None
        with service.connect_db() as db:
            connection = db
            self.assertEqual(db.execute("SELECT 1").fetchone()[0], 1)
        self.assertIsNotNone(connection)
        with self.assertRaises(service.sqlite3.ProgrammingError):
            connection.execute("SELECT 1")

    def test_password_hash(self):
        hashed = service.password_hash("CorrectHorseBattery9!")
        self.assertNotEqual(hashed, "CorrectHorseBattery9!")
        self.assertTrue(service.password_matches("CorrectHorseBattery9!", hashed))
        self.assertFalse(service.password_matches("wrong", hashed))

    def test_guest_routes_are_closed(self):
        for path in ("/api/auth/me", "/api/library/usss", "/api/library/criminal",
                     "/api/library/administrative", "/api/admin/auth/me",
                     "/api/admin/requests", "/api/admin/users", "/api/admin/settings/proxy"):
            self.assertEqual(self.call(path)[0], 401)
        self.assertEqual(self.call("/api/assistant", {"situation": "Подробное описание ситуации."})[0], 401)
        self.assertEqual(self.call_raw("/api/assistant/transcribe", b"fake-audio-data", "audio/webm")[0], 401)
        self.assertEqual(self.call("/api/admin/auth/logout", {})[0], 401)

    def test_legacy_pending_user_waits_for_admin_then_login_works(self):
        data, registration = self.seed_pending_user()
        self.assertEqual(self.call("/api/auth/register", data)[0], 404)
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

    def test_staff_login_page_has_no_public_registration_controls(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        page = (root / "index.html").read_text(encoding="utf-8")
        installer = (root / "install-nginx.sh").read_text(encoding="utf-8")
        self.assertIn('id="loginForm"', page)
        self.assertNotIn('id="registerForm"', page)
        self.assertNotIn("data-auth-mode", page)
        self.assertNotIn('/api/auth/register', page)
        self.assertIn('label for="loginUsername">Username or Badge ID', page)
        self.assertIn('label for="loginPassword">Password', page)
        self.assertNotIn('id="rememberLogin"', page)
        self.assertNotIn("Remember on this secure device", page)
        self.assertIn("justify-content:flex-end", page)
        self.assertIn('"/api/public/login-background?v="', page)
        self.assertNotIn("login-background.webp", page)
        self.assertNotIn("UklGRnLAAABXRUJQVlA4IGbAAABwOwOd", page)
        self.assertNotIn("background-size: 64px 64px;", page)
        self.assertNotIn("remembered-username", page)
        self.assertIn("MAJESTIC RP · USSS ROLEPLAY ENVIRONMENT ONLY", page)
        self.assertNotIn('rememberedUsernameKey', page)
        self.assertNotIn("remembered-password", page)
        self.assertIn("obsolete remember-device control", installer)
        self.assertIn("PUBLIC_SIGNUP_STATUS", installer)
        self.assertIn('test "$PUBLIC_SIGNUP_STATUS" = "404"', installer)
        self.assertIn('id="registerForm"', installer)
        self.assertIn("PUBLIC_STAFF_REGISTRATION=disabled", installer)

    def test_notice_builder_refreshes_sender_profile_after_each_login(self):
        page = (pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('window.dispatchEvent(new CustomEvent("majestic:staff-session-ready"', page)
        self.assertIn('window.addEventListener("majestic:staff-session-ready"', page)
        self.assertIn('window.addEventListener("majestic:staff-session-cleared"', page)
        self.assertIn("applyStaffProfile(existingProfile)", page)
        self.assertIn("const senderName = rpName || fullName || displayName;", page)
        self.assertIn('const staticId = String(profile.staticId || "").trim();', page)
        self.assertIn("if (id === 'agent' || id === 'staticId') return;", page)

    def test_public_registration_endpoint_is_disabled_and_local_assistant(self):
        data = self.payload()
        data["passwordConfirm"] = "not-the-same"
        self.assertEqual(self.call("/api/auth/register", data)[0], 404)
        data, reg = self.seed_pending_user()
        self.assertEqual(self.call("/api/auth/register", {**self.payload(), "staticId": data["staticId"]})[0], 404)
        self.assertEqual(self.call("/api/auth/login", {"username": data["username"], "password": data["password"]})[0], 403)
        status, admin = self.bootstrap()
        self.assertEqual(status, 201)
        with service.connect_db() as db:
            uid = db.execute("SELECT id FROM users WHERE username = ?", (data["username"],)).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId": uid, "action": "approve"})[0], 200)
        self.cookies.clear()
        self.assertEqual(self.call("/api/auth/login", {"username": data["username"], "password": data["password"]})[0], 200)
        seattle_fixture = {
            "citation_id": "2044093:article:6",
            "document_id": 2044093,
            "document_title": "Закон о деятельности Секретной Службы Seattle",
            "chapter": "Глава III. Полномочия Секретной Службы",
            "article": "Статья 6",
            "article_title": "Права Секретной Службы",
            "chunk_title": "Закон о деятельности Секретной Службы · Статья 6",
            "text": "Статья 6. Права Секретной Службы. USSS вправе обеспечивать безопасность объекта защитной миссии.",
            "excerpt": "Статья 6. Права Секретной Службы. USSS вправе обеспечивать безопасность объекта защитной миссии.",
            "source_url": "https://docossum.com/legal/seattle/document/2044093",
            "score": 4.2,
        }
        with (
            mock.patch.object(service, "GEMINI_ENABLED", False),
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", ""),
            mock.patch.object(service, "seattle_legal_matches", return_value=[seattle_fixture]),
            mock.patch.object(service, "legal_matches") as legacy_legal_search,
        ):
            status, answer = self.call("/api/assistant", {"situation": "Во время сопровождения гражданин дважды ударил другого человека."})
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["engine"], "seattle-corpus-local-fallback-v1")
        self.assertTrue(answer["quick_reply"])
        self.assertEqual(answer["references"], [])
        self.assertEqual(answer["legal_window"]["articles"], [])
        self.assertEqual(answer["legal_window"]["source_scope"], "primary")
        self.assertEqual(answer["legal_window"]["seattle_sources"][0]["citation_id"], "2044093:article:6")
        self.assertEqual(answer["scenario"]["key"], "violence_or_threat")
        self.assertEqual(len(answer["employee_plan"]), 2)
        self.assertIn("checks_to_verify", answer)
        self.assertNotIn("follow_up_question", answer)
        self.assertIn("Seattle", answer["answer"])
        self.assertEqual(answer["sources"], ["seattle-game-law"])
        self.assertEqual(answer["source_scope"], "primary")
        legacy_legal_search.assert_not_called()

    def test_admin_wanted_registry_requires_admin_and_returns_active_cases(self):
        self.assertEqual(self.call("/api/admin/wanted")[0], 401)
        bootstrap_status, bootstrap_result = self.bootstrap()
        self.assertEqual(bootstrap_status, 201, bootstrap_result)
        created_at = int(service.time.time())
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO wanted_cases
                   (title, description, source_channel_id, source_message_id, source_url,
                    forwarded_by, source_timestamp, document_date, expires_on, status,
                    source_files_hash, analysis_json, error_message, created_at, analyzed_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    "WANTED #TEST-901", "Source instructions", "channel-1", "message-901",
                    "https://discord.com/channels/1/2/3", "USSS Intake", "2026-12-27T12:00:00Z",
                    "2026-12-27", "2099-01-11", "ready", "", json.dumps({
                        "case": {"documentDate": "2026-12-27"},
                        "persons": [{"fullName": "John Smith", "staticId": "712345"}],
                    }), "", created_at, created_at,
                ),
            )
            case_id = int(cursor.lastrowid)
            db.execute(
                """INSERT INTO discord_intake_events
                   (channel_id, message_id, task_id, wanted_case_id, instruction_text,
                    status, error_message, created_at, updated_at)
                   VALUES (?, ?, NULL, ?, ?, ?, '', ?, ?)""",
                ("channel-1", "message-901", case_id, "Static: 712345",
                 "wanted_case_ready", created_at, created_at),
            )
            document_bytes = b"%PDF-1.4\nadmin-only-wanted-test"
            filename = "wanted-admin-test.pdf"
            storage_name = "wanted-admin-test-" + uuid.uuid4().hex + ".pdf"
            service.TASK_DOCUMENTS_PATH.mkdir(parents=True, exist_ok=True)
            (service.TASK_DOCUMENTS_PATH / storage_name).write_bytes(document_bytes)
            cursor = db.execute(
                """INSERT INTO wanted_case_documents
                   (wanted_case_id, document_name, document_storage_name, document_mime_type, document_size, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (case_id, filename, storage_name, "application/pdf", len(document_bytes), created_at),
            )
            document_id = int(cursor.lastrowid)

        status, result = self.call("/api/admin/wanted")
        self.assertEqual(status, 200, result)
        self.assertEqual(len(result["cases"]), 1)
        self.assertEqual(result["cases"][0]["id"], case_id)
        self.assertEqual(result["cases"][0]["analysis"]["persons"][0]["staticId"], "712345")
        self.assertEqual(result["cases"][0]["documents"][0]["document_name"], filename)

        document_status, headers, payload = self.call_binary(
            f"/api/admin/wanted/{case_id}/documents/{document_id}"
        )
        self.assertEqual(document_status, 200)
        self.assertEqual(headers.get_content_type(), "application/pdf")
        self.assertEqual(payload, document_bytes)

    def test_multi_file_tasks_use_compact_hover_download_menu_in_pending_and_completed(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("const compactMultiFilePicker = documents.length > 1;", page)
        self.assertIn('fileCount.textContent = documents.length + " " + taskDocumentCountWord(documents.length);', page)
        self.assertIn('toggle.addEventListener("mouseenter", () => setTaskDocumentMenuOpen(picker, true));', page)
        self.assertIn('menu.className = "task-documents-menu";', page)
        self.assertIn('width:100%;min-width:0;flex:1 1 100%;', page)
        self.assertIn('top:100%;right:0;', page)
        self.assertIn('fileLink.href = taskDocumentRoute(task, documentInfo);', page)
        self.assertIn("fileLink.download = fileName;", page)
        self.assertIn('function taskDocumentRoute(task, documentInfo)', page)
        self.assertIn('function taskDocumentCountWord(amount)', page)
        self.assertIn('const metaFileCount = documents.length > 1', page)
        self.assertIn('menu.hidden = !open;', page)
        self.assertIn('open.textContent = "Открыть файл";', page)

    def test_shared_notice_line_ui_inserts_before_read_instruction_and_syncs(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('taskNoticeExtraLineByTask', page)
        self.assertIn('"/notice-extra-line"', page)
        self.assertIn('syncSharedTaskNoticeLines', page)
        self.assertIn('taskNoticeMessage(name, parsed, sharedExtraLine)', page)
        self.assertIn('className = "task-notice-copy task-notice-extra-line-toggle"', page)
        self.assertIn(
            'documentLine + "' + chr(92) + 'n" + customLine + "' +
            chr(92) + 'nОзнакомьтесь с ним на портале штата."', page
        )
        self.assertIn('notificationsHead.append(copyAll)', page)

    def test_task_notice_extra_line_is_shared_between_all_assignees(self):
        now = int(service.time.time())
        with service.connect_db() as db:
            user_ids = []
            for suffix in ("one", "two", "outsider"):
                cursor = db.execute(
                    """INSERT INTO users
                       (username, display_name, password_hash, created_at, first_name, last_name,
                        rp_name, static_id, status, role, reviewed_at, reviewed_by)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', 'user', ?, NULL)""",
                    (
                        "shared_line_" + suffix,
                        "Shared Line " + suffix.title(),
                        service.password_hash("Shared-Line-Test-Password9!"),
                        now, "Shared", suffix.title(), "Shared " + suffix.title(),
                        "SHARED-" + suffix, now,
                    ),
                )
                user_ids.append(int(cursor.lastrowid))
            task_cursor = db.execute(
                """INSERT INTO staff_tasks
                   (title, description, document_name, document_storage_name,
                    document_mime_type, document_size, created_by, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                ("Shared notification line", "", "case.txt", "shared-line-test.txt",
                 "text/plain", 0, user_ids[0], now),
            )
            task_id = int(task_cursor.lastrowid)
            for user_id in user_ids[:2]:
                db.execute(
                    """INSERT INTO staff_task_assignments (task_id, user_id, assigned_at)
                       VALUES (?, ?, ?)""",
                    (task_id, user_id, now),
                )

        self.cookies = {"mg_session": service.create_session(user_ids[0])}
        status, result = self.call(f"/api/tasks/{task_id}/notice-extra-line")
        self.assertEqual(status, 200, result)
        self.assertEqual(result["line"], "")

        status, result = self.call(
            f"/api/tasks/{task_id}/notice-extra-line",
            {"line": "  Просьба   явиться в канцелярию суда до 18:00.  "},
        )
        self.assertEqual(status, 200, result)
        self.assertEqual(result["line"], "Просьба явиться в канцелярию суда до 18:00.")

        # A second employee assigned to the same task sees the very same saved line.
        self.cookies = {"mg_session": service.create_session(user_ids[1])}
        status, result = self.call(f"/api/tasks/{task_id}/notice-extra-line")
        self.assertEqual(status, 200, result)
        self.assertEqual(result["line"], "Просьба явиться в канцелярию суда до 18:00.")

        # Any assigned colleague can update the common value; the first employee sees the update.
        status, result = self.call(
            f"/api/tasks/{task_id}/notice-extra-line",
            {"line": "Новое единое указание для всех сотрудников."},
        )
        self.assertEqual(status, 200, result)
        self.cookies = {"mg_session": service.create_session(user_ids[0])}
        status, result = self.call(f"/api/tasks/{task_id}/notice-extra-line")
        self.assertEqual(status, 200, result)
        self.assertEqual(result["line"], "Новое единое указание для всех сотрудников.")

        # Clearing the text removes it for everyone, and non-assignees cannot read or change it.
        status, result = self.call(f"/api/tasks/{task_id}/notice-extra-line", {"line": ""})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["line"], "")
        self.cookies = {"mg_session": service.create_session(user_ids[2])}
        self.assertEqual(self.call(f"/api/tasks/{task_id}/notice-extra-line")[0], 404)
        self.assertEqual(self.call(
            f"/api/tasks/{task_id}/notice-extra-line",
            {"line": "Несанкционированная строка"},
        )[0], 404)

        self.cookies = {}
        self.assertEqual(self.call(f"/api/tasks/{task_id}/notice-extra-line")[0], 401)

    def test_shared_notice_line_ui_inserts_before_read_instruction_and_syncs(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('taskNoticeExtraLineByTask', page)
        self.assertIn('"/notice-extra-line"', page)
        self.assertIn('syncSharedTaskNoticeLines', page)
        self.assertIn('taskNoticeMessage(name, parsed, sharedExtraLine)', page)
        self.assertIn('className = "task-notice-copy task-notice-extra-line-toggle"', page)
        self.assertIn(
            'documentLine + "' + chr(92) + 'n" + customLine + "' +
            chr(92) + 'nОзнакомьтесь с ним на портале штата."', page
        )
        self.assertIn('notificationsHead.append(copyAll)', page)

    def test_admin_dashboard_restores_session_without_missing_dom_targets(self):
        import re
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "admin.html").read_text(encoding="utf-8")
        self.assertIn('id="welcomeText"', page)
        script = re.search(r"<script>\s*(.*?)</script>", page, re.S)
        self.assertIsNotNone(script)
        # Every statically named element lookup in the admin bootstrap must exist in the DOM.
        referenced_ids = set(re.findall(r'\$\("([A-Za-z0-9_-]+)"\)', script.group(1)))
        declared_ids = set(re.findall(r'\bid="([A-Za-z0-9_-]+)"', page))
        self.assertFalse(
            referenced_ids - declared_ids,
            "Admin script references missing DOM ids: " + ", ".join(sorted(referenced_ids - declared_ids)),
        )

    def test_admin_page_uses_separate_management_tabs(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "admin.html").read_text(encoding="utf-8")
        for tab in ("overview", "staff", "tasks", "wanted", "settings"):
            self.assertIn(f'data-admin-tab="{tab}"', page)
            self.assertIn(f'data-admin-panel="{tab}"', page)
        self.assertIn('id="wantedList"', page)
        self.assertIn('id="wantedRefreshButton"', page)
        self.assertIn("/api/admin/wanted", page)
        self.assertIn("/api/admin/wanted/", page)

    def test_admin_can_upload_and_clear_login_background(self):
        self.assertEqual(self.call("/api/admin/login-background")[0], 401)
        bootstrap_status, bootstrap_result = self.bootstrap()
        self.assertEqual(bootstrap_status, 201, bootstrap_result)

        from PIL import Image
        image_buffer = io.BytesIO()
        Image.new("RGB", (48, 27), (24, 48, 72)).save(image_buffer, format="PNG")
        image_bytes = image_buffer.getvalue()
        boundary = "----MajesticLoginBackgroundBoundary"
        body = (
            b"--" + boundary.encode() + b"\r\n"
            b'Content-Disposition: form-data; name="background"; filename="custom-login.png"\r\n'
            b"Content-Type: image/png\r\n\r\n"
            + image_bytes
            + b"\r\n--" + boundary.encode() + b"--\r\n"
        )
        status, result = self.call_raw(
            "/api/admin/login-background", body, "multipart/form-data; boundary=" + boundary
        )
        self.assertEqual(status, 200, result)
        self.assertTrue(result["settings"]["available"])
        self.assertEqual(result["settings"]["contentType"], "image/png")
        self.assertEqual(result["settings"]["fileName"], "custom-login.png")

        public_status, headers, public_image = self.call_binary("/api/public/login-background")
        self.assertEqual(public_status, 200)
        self.assertEqual(headers.get_content_type(), "image/png")
        self.assertEqual(public_image, image_bytes)

        clear_status, clear_result = self.call("/api/admin/login-background/clear", {})
        self.assertEqual(clear_status, 200, clear_result)
        settings_status, settings_result = self.call("/api/admin/login-background")
        self.assertEqual(settings_status, 200)
        self.assertFalse(settings_result["settings"]["available"])
        missing_status, _, _ = self.call_binary("/api/public/login-background")
        self.assertEqual(missing_status, 404)

    def test_login_background_upload_rejects_non_image_payloads(self):
        bootstrap_status, bootstrap_result = self.bootstrap()
        self.assertEqual(bootstrap_status, 201, bootstrap_result)
        boundary = "----MajesticInvalidLoginBackgroundBoundary"
        body = (
            b"--" + boundary.encode() + b"\r\n"
            b'Content-Disposition: form-data; name="background"; filename="not-an-image.png"\r\n'
            b"Content-Type: image/png\r\n\r\n"
            b"not a real image"
            b"\r\n--" + boundary.encode() + b"--\r\n"
        )
        status, result = self.call_raw(
            "/api/admin/login-background", body, "multipart/form-data; boundary=" + boundary
        )
        self.assertEqual(status, 400, result)
        settings_status, settings_result = self.call("/api/admin/login-background")
        self.assertEqual(settings_status, 200)
        self.assertFalse(settings_result["settings"]["available"])

    def test_admin_and_staff_sessions_are_independent_across_tabs(self):
        staff, registration = self.seed_pending_user()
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
        self.assertEqual(self.call("/api/auth/register", self.payload())[0], 404)

        invalid_employee = self.payload("invalid" + uuid.uuid4().hex[:4])
        invalid_employee["passwordConfirm"] = "not-the-same"
        self.assertEqual(self.call("/api/admin/users/create", invalid_employee)[0], 400)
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
        employee, registration = self.seed_pending_user()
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


    def test_negated_threats_do_not_trigger_immediate_safety_response(self):
        safe_situations = [
            "Я сотрудник USSS на выездной операции. Нападения не было, оружие не применялось, никто не угрожал и не пострадал.",
            "Во время сопровождения никто не нападал на прокурора, стрельбы не было, угрозы оружием не было.",
            "Гражданин не ударил сотрудника, не направлял пистолет и не причинил травм.",
        ]
        for situation in safe_situations:
            with self.subTest(situation=situation):
                context = service.interpret_situation_context(situation)
                incident_keys = {item["key"] for item in context.get("incidents", [])}
                self.assertNotIn("violence_or_threat", incident_keys)
                plan = service.employee_action_plan(situation)
                titles = [item["title"] for item in plan["steps"]]
                self.assertNotIn("Сначала обеспечь безопасность", titles)

        actual_threat = "Я сотрудник USSS. Во время выездной операции гражданин направил пистолет на агента."
        context = service.interpret_situation_context(actual_threat)
        incident_keys = {item["key"] for item in context.get("incidents", [])}
        self.assertIn("violence_or_threat", incident_keys)
        plan = service.employee_action_plan(actual_threat)
        self.assertEqual(plan["steps"][0]["title"], "Сначала обеспечь безопасность")

    def test_one_situation_can_contain_order_detention_search_and_weapon_threat(self):
        situation = (
            "Я сотрудник USSS. Провожу выездное оперативное мероприятие по действующему "
            "судебному ордеру на задержание. Подозреваемый направил пистолет на агента, "
            "а в его автомобиле нужно провести досмотр багажника."
        )
        context = service.interpret_situation_context(situation)
        self.assertEqual(context["mission"], "court_order_execution")
        incident_keys = {item["key"] for item in context.get("incidents", [])}
        self.assertTrue({"detention", "search", "violence_or_threat"}.issubset(incident_keys))

        plan = service.employee_action_plan(situation)
        titles = [item["title"] for item in plan["steps"]]
        self.assertIn("Подготовь исполнение судебного решения или ордера", titles)
        self.assertIn("Отдельно проверь процедуру задержания", titles)
        self.assertIn("Отдельно проверь основание для обыска или досмотра", titles)
        self.assertIn("Отдельно оцени насилие или угрозу", titles)
        self.assertEqual(titles[0], "Сначала обеспечь безопасность")

        reply = service.primary_spoken_reply(situation, "")
        self.assertIn("обеспечиваю безопасность", reply.lower())

    def test_detention_and_search_spoken_replies_address_the_person_not_the_user(self):
        detention = service.primary_spoken_reply(
            "Я сотрудник USSS. Есть основание проверить возможность задержания гражданина.", ""
        )
        search = service.primary_spoken_reply(
            "Я сотрудник USSS. Необходимо провести досмотр личных вещей посетителя.", ""
        )
        self.assertIn("Я сотрудник USSS", detention)
        self.assertIn("основание", detention.lower())
        self.assertNotIn("Уточните, пожалуйста", detention)
        self.assertIn("Я сотрудник USSS", search)
        self.assertIn("досмотр", search.lower())
        self.assertNotIn("Уточните, пожалуйста", search)

    def test_groq_provider_uses_gpt_oss_and_hidden_reasoning_json_mode(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({"choices": [{"message": {"content": json.dumps({"model_test": True})}}]}).encode()
        validated = {
            "quick_reply": "Проверяю обстоятельства.",
            "steps": [],
            "checks_to_verify": [],
        }
        with (
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", "gsk-test-only-not-a-real-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "_validate_local_model_result", return_value=validated),
            mock.patch.object(service.urllib.request, "urlopen", return_value=response) as urlopen,
        ):
            result = service._call_local_language_model(
                "Я сотрудник USSS. Нужно проверить обстоятельства задержания.", {}, []
            )
        self.assertIsNotNone(result)
        self.assertEqual(result["_provider"], "groq")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.groq.com/openai/v1/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer gsk-test-only-not-a-real-key")
        payload = json.loads(request.data.decode("utf-8"))
        self.assertEqual(payload["model"], "openai/gpt-oss-120b")
        self.assertEqual(payload["reasoning_effort"], "medium")
        self.assertEqual(payload["reasoning_format"], "hidden")
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertIn("candidate_legal_articles", payload["messages"][1]["content"])

    def test_gemini_provider_is_opt_in_and_available_as_groq_fallback(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            "choices": [{"message": {"content": json.dumps({"model_test": True})}}]
        }).encode()
        validated = {
            "quick_reply": "Проверяю обстоятельства.",
            "steps": [],
            "checks_to_verify": [],
        }
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "gemini-test-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", "gsk-test-only-not-a-real-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "_validate_local_model_result", return_value=validated),
            mock.patch.object(service.urllib.request, "urlopen", return_value=response) as urlopen,
        ):
            result = service._call_local_language_model(
                "Я сотрудник USSS. Нужно проверить обстоятельства задержания.", {}, []
            )
        self.assertIsNotNone(result)
        self.assertEqual(result["_provider"], "gemini")
        request = urlopen.call_args.args[0]
        self.assertEqual(
            request.full_url,
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        )
        self.assertEqual(request.get_header("Authorization"), "Bearer gemini-test-key")
        payload = json.loads(request.data.decode("utf-8"))
        self.assertEqual(payload["model"], "gemini-3.5-flash-lite")
        self.assertEqual(payload["max_tokens"], 1100)
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertNotIn("reasoning_format", payload)
        self.assertIn("candidate_legal_articles", payload["messages"][1]["content"])

    def test_gemini_is_primary_provider_before_sambanova_and_groq(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            "choices": [{"message": {"content": json.dumps({"model_test": True})}}]
        }).encode()
        validated = {"quick_reply": "Сначала зафиксируй обстоятельства.", "steps": [{"title": "Фиксация", "detail": "Запиши время и действия."}], "checks_to_verify": []}
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "gemini-test-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", "sambanova-test-key"),
            mock.patch.object(service, "GROQ_API_KEY", "gsk-test-only-not-a-real-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "_validate_local_model_result", return_value=validated),
            mock.patch.object(service.urllib.request, "urlopen", return_value=response) as urlopen,
        ):
            result = service._call_local_language_model(
                "Я сотрудник USSS. Нужно проверить обстоятельства задержания.", {}, []
            )
        self.assertIsNotNone(result)
        self.assertEqual(result["_provider"], "gemini")
        self.assertEqual(
            urlopen.call_args.args[0].full_url,
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        )

    def test_sambanova_provider_uses_gpt_oss_and_takes_priority_over_groq(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            "choices": [{"message": {"content": json.dumps({"model_test": True})}}]
        }).encode()
        validated = {
            "quick_reply": "Проверяю обстоятельства.",
            "steps": [],
            "checks_to_verify": [],
        }
        with (
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", "sambanova-test-key"),
            mock.patch.object(service, "GROQ_API_KEY", "gsk-test-only-not-a-real-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "_validate_local_model_result", return_value=validated),
            mock.patch.object(service.urllib.request, "urlopen", return_value=response) as urlopen,
        ):
            result = service._call_local_language_model(
                "Я сотрудник USSS. Нужно проверить обстоятельства задержания.", {}, []
            )
        self.assertIsNotNone(result)
        self.assertEqual(result["_provider"], "sambanova")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.sambanova.ai/v1/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer sambanova-test-key")
        payload = json.loads(request.data.decode("utf-8"))
        self.assertEqual(payload["model"], "gpt-oss-120b")
        self.assertEqual(payload["reasoning_effort"], "medium")
        self.assertNotIn("reasoning_format", payload)
        self.assertEqual(payload["max_completion_tokens"], 1800)
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertIn("candidate_legal_articles", payload["messages"][1]["content"])

    def test_gemini_failure_falls_back_to_sambanova_when_configured(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            "choices": [{"message": {"content": json.dumps({"model_test": True})}}]
        }).encode()
        validated = {
            "quick_reply": "Проверяю обстоятельства.",
            "steps": [],
            "checks_to_verify": [],
        }
        gemini_error = urllib.error.HTTPError(
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            429, "temporary unavailable", {}, None,
        )
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "gemini-test-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", "sambanova-test-key"),
            mock.patch.object(service, "GROQ_API_KEY", ""),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "_validate_local_model_result", return_value=validated),
            mock.patch.object(service.urllib.request, "urlopen", side_effect=[gemini_error, response]) as urlopen,
        ):
            result = service._call_local_language_model(
                "Я сотрудник USSS. Нужно проверить обстоятельства задержания.", {}, []
            )
        self.assertIsNotNone(result)
        self.assertEqual(result["_provider"], "sambanova")
        self.assertEqual(urlopen.call_count, 2)
        self.assertEqual(
            urlopen.call_args_list[0].args[0].full_url,
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        )
        self.assertEqual(
            urlopen.call_args_list[1].args[0].full_url,
            "https://api.sambanova.ai/v1/chat/completions",
        )

    def test_groq_provider_failure_falls_back_to_rule_engine(self):
        with (
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", "gsk-test-only-not-a-real-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(
                service.urllib.request, "urlopen",
                side_effect=urllib.error.HTTPError(
                    "https://api.groq.com/openai/v1/chat/completions", 429,
                    "rate limit", {}, None
                ),
            ),
        ):
            result = service._call_local_language_model(
                "Я сотрудник USSS. Нужно проверить обстоятельства задержания.", {}, []
            )
        self.assertIsNone(result)

    def test_health_prefers_sambanova_when_gemini_is_enabled_and_never_exposes_provider_keys(self):
        gemini_secret = "gemini-test-key"
        samba_secret = "sambanova-test-key"
        groq_secret = "gsk-test-only-not-a-real-key"
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", gemini_secret),
            mock.patch.object(service, "SAMBANOVA_API_KEY", samba_secret),
            mock.patch.object(service, "GROQ_API_KEY", groq_secret),
            mock.patch.object(service, "_local_model_ready", return_value=False),
        ):
            status, health = self.call("/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["gemini_enabled"])
        self.assertTrue(health["sambanova_enabled"])
        self.assertTrue(health["groq_enabled"])
        self.assertEqual(health["language_model_provider"], "gemini")
        serialized = json.dumps(health)
        self.assertNotIn(gemini_secret, serialized)
        self.assertNotIn(samba_secret, serialized)
        self.assertNotIn(groq_secret, serialized)

    def test_health_prefers_sambanova_and_never_exposes_provider_keys(self):
        groq_secret = "gsk-test-only-not-a-real-key"
        samba_secret = "sambanova-test-key"
        with (
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", samba_secret),
            mock.patch.object(service, "GROQ_API_KEY", groq_secret),
            mock.patch.object(service, "_local_model_ready", return_value=False),
        ):
            status, health = self.call("/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["sambanova_enabled"])
        self.assertTrue(health["groq_enabled"])
        self.assertEqual(health["language_model_provider"], "sambanova")
        serialized = json.dumps(health)
        self.assertNotIn(groq_secret, serialized)
        self.assertNotIn(samba_secret, serialized)

    def test_health_reports_groq_enabled_without_exposing_api_key(self):
        secret = "gsk-test-only-not-a-real-key"
        with (
            mock.patch.object(service, "GEMINI_API_KEY", ""),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", secret),
            mock.patch.object(service, "_local_model_ready", return_value=False),
        ):
            status, health = self.call("/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["groq_enabled"])
        self.assertEqual(health["language_model_provider"], "groq")
        self.assertNotIn(secret, json.dumps(health))


    def test_admin_socks5_settings_encrypt_password_and_never_return_it(self):
        self.assertEqual(self.call("/api/admin/settings/proxy")[0], 401)
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)
        secret = "proxy-password-test-6042"
        payload = {
            "enabled": True,
            "host": "198.51.100.12",
            "port": 1080,
            "username": "proxy-user",
            "password": secret,
        }
        status, saved = self.call("/api/admin/settings/proxy", payload)
        self.assertEqual(status, 200, saved)
        self.assertTrue(saved["settings"]["enabled"])
        self.assertTrue(saved["settings"]["password_set"])
        self.assertNotIn(secret, json.dumps(saved))

        status, settings = self.call("/api/admin/settings/proxy")
        self.assertEqual(status, 200, settings)
        self.assertEqual(settings["settings"]["host"], "198.51.100.12")
        self.assertEqual(settings["settings"]["port"], 1080)
        self.assertEqual(settings["settings"]["username"], "proxy-user")
        self.assertTrue(settings["settings"]["password_set"])
        self.assertNotIn(secret, json.dumps(settings))

        with service.connect_db() as db:
            stored = db.execute(
                "SELECT password_encrypted FROM ai_proxy_settings WHERE id = 1"
            ).fetchone()["password_encrypted"]
        self.assertNotEqual(stored, secret)
        self.assertNotIn(secret, stored)
        key_path = service._proxy_key_file()
        self.assertTrue(key_path.is_file())
        self.assertEqual(key_path.stat().st_mode & 0o777, 0o600)
        proxy_url = service._ai_proxy_url()
        self.assertTrue(proxy_url.startswith("socks5h://proxy-user:"))
        self.assertIn(secret, proxy_url)

        status, _ = self.call("/api/admin/settings/proxy", {
            "enabled": True, "host": "198.51.100.13", "port": 1081,
            "username": "proxy-user", "password": ""
        })
        self.assertEqual(status, 200)
        with service.connect_db() as db:
            retained = db.execute(
                "SELECT password_encrypted FROM ai_proxy_settings WHERE id = 1"
            ).fetchone()["password_encrypted"]
        self.assertEqual(retained, stored)

        self.assertEqual(self.call("/api/admin/settings/proxy/clear", {})[0], 200)
        status, cleared = self.call("/api/admin/settings/proxy")
        self.assertEqual(status, 200)
        self.assertFalse(cleared["settings"]["enabled"])
        self.assertFalse(cleared["settings"]["password_set"])

    def test_gemini_and_groq_use_socks5_transport_while_sambanova_stays_direct(self):
        proxy_url = "socks5h://proxy-user:proxy-pass@198.51.100.12:1080"
        mocked_response = mock.Mock(status=200, data=b'{"ok":true}', reason="OK", headers={})
        with (
            mock.patch.object(service, "_ai_proxy_url", return_value=proxy_url),
            mock.patch("urllib3.contrib.socks.SOCKSProxyManager") as manager_factory,
        ):
            manager = manager_factory.return_value
            manager.request.return_value = mocked_response
            for provider, endpoint in (
                ("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"),
                ("groq", "https://api.groq.com/openai/v1/chat/completions"),
            ):
                request = urllib.request.Request(endpoint, data=b"{}", method="POST")
                with service._open_provider_request(request, 15, provider) as response:
                    self.assertEqual(response.read(), b'{"ok":true}')
                self.assertEqual(manager.request.call_args.args[0], "POST")
                self.assertEqual(manager.request.call_args.args[1], endpoint)
            self.assertEqual(manager_factory.call_count, 2)
            self.assertEqual(manager_factory.call_args.kwargs["proxy_url"], proxy_url)
            self.assertEqual(manager.clear.call_count, 2)

        direct_request = urllib.request.Request("https://api.sambanova.ai/v1/chat/completions")
        direct_response = io.BytesIO(b"direct")
        with (
            mock.patch.object(service, "_ai_proxy_url") as proxy_config,
            mock.patch.object(service.urllib.request, "urlopen", return_value=direct_response) as direct_open,
        ):
            with service._open_provider_request(direct_request, 10, "sambanova") as response:
                self.assertEqual(response.read(), b"direct")
            proxy_config.assert_not_called()
            direct_open.assert_called_once_with(direct_request, timeout=10)

    def test_admin_proxy_test_endpoint_checks_gemini_and_groq_without_exposing_keys(self):
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)
        self.assertEqual(self.call("/api/admin/settings/proxy", {
            "enabled": True, "host": "198.51.100.20", "port": 1080,
            "username": "", "password": ""
        })[0], 200)
        fake_payload = json.dumps({
            "choices": [{"message": {"content": '{"proxy_ready":true}'}}]
        }).encode()
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "gemini-test-key"),
            mock.patch.object(service, "GROQ_API_KEY", "gsk-test-only-not-a-real-key"),
            mock.patch.object(service, "_open_provider_request", side_effect=lambda *args: io.BytesIO(fake_payload)) as open_request,
        ):
            status, result = self.call("/api/admin/settings/proxy/test", {})
        self.assertEqual(status, 200, result)
        self.assertTrue(result["ok"])
        self.assertEqual([call.args[2] for call in open_request.call_args_list], ["gemini", "groq"])
        self.assertEqual([item["ok"] for item in result["providers"]], [True, True])
        serialized = json.dumps(result)
        self.assertNotIn("gemini-test-key", serialized)
        self.assertNotIn("gsk-test-only-not-a-real-key", serialized)

    def test_admin_page_contains_login_background_upload_controls(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "admin.html").read_text(encoding="utf-8")
        self.assertIn('id="loginBackgroundForm"', page)
        self.assertIn('id="loginBackgroundFile"', page)
        self.assertIn('id="clearLoginBackgroundButton"', page)
        self.assertIn('/api/admin/login-background', page)
        self.assertIn('new FormData()', page)

    def test_admin_page_contains_private_socks5_settings_controls(self):
        page = (pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government" / "admin.html").read_text(encoding="utf-8")
        self.assertIn('id="proxyHost"', page)
        self.assertIn('id="proxyPort"', page)
        self.assertIn('id="proxyUsername"', page)
        self.assertIn('id="proxyPassword" type="password"', page)
        self.assertIn("Протокол: SOCKS5", page)
        self.assertIn("/api/admin/settings/proxy", page)
        self.assertIn("для запросов ИИ к Gemini и Groq", page)

    def test_socks5_fernet_key_file_accepts_generated_key_with_newline(self):
        from cryptography.fernet import Fernet

        key_path = self.root / "proxy-credentials.key"
        key_path.write_bytes(Fernet.generate_key() + b"\n")
        key_path.chmod(0o600)
        with mock.patch.object(service, "PROXY_KEY_PATH", str(key_path)):
            cipher = service._proxy_fernet()
            encrypted = cipher.encrypt(b"proxy password")
            self.assertEqual(cipher.decrypt(encrypted), b"proxy password")


    def test_default_notification_contacts_are_added_only_for_requested_leadership(self):
        cases = [
            ("general_prosecutor", "Уведомить Генерального прокурора о результате."),
            ("fib_leadership", "Доложить руководству FIB о ходе мероприятия."),
            ("governor_administration", "Направить уведомление в Администрацию губернатора."),
        ]
        for key, instruction in cases:
            with self.subTest(key=key):
                plan, contacts = service.ensure_notification_contacts(
                    {"steps": [{"title": instruction, "detail": "После завершения действия."}], "checks_to_verify": []}
                )
                expected = service.NOTIFICATION_CONTACTS[key]
                self.assertEqual(len(contacts), 1)
                self.assertEqual(contacts[0]["name"], expected["name"])
                self.assertEqual(contacts[0]["number"], expected["number"])
                self.assertIn(expected["name"], plan["steps"][0]["detail"])
                self.assertIn(expected["number"], plan["steps"][0]["detail"])

        negative, contacts = service.ensure_notification_contacts({
            "steps": [{"title": "Не уведомлять Администрацию губернатора.", "detail": "Не требуется сообщать."}],
            "checks_to_verify": [],
        })
        self.assertEqual(contacts, [])
        self.assertNotIn("Leon Cardero", json.dumps(negative, ensure_ascii=False))

        empty_plan, source_contacts = service.ensure_notification_contacts(
            {"steps": [], "checks_to_verify": []},
            "В постановлении указано: уведомить Администрацию губернатора.",
        )
        self.assertEqual(source_contacts[0]["name"], "Leon Cardero")
        self.assertEqual(source_contacts[0]["number"], "55668603")
        self.assertEqual(empty_plan["steps"][0]["title"], "Уведоми Администрацию губернатора")

    def test_person_number_directory_persists_and_finds_by_normalized_name(self):
        employee, registration = self.seed_pending_user()
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)
        with service.connect_db() as db:
            user_id = db.execute(
                "SELECT id FROM users WHERE username = ?", (employee["username"],)
            ).fetchone()["id"]
        self.assertEqual(self.call("/api/admin/review", {"userId": user_id, "action": "approve"})[0], 200)

        self.cookies.clear()
        status, signed_in = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, signed_in)

        status, saved = self.call("/api/people/numbers/save", {
            "name": "Nero Cardero", "number": "27913542"
        })
        self.assertEqual(status, 200, saved)
        self.assertEqual(saved["person"]["number"], "27913542")

        # Correcting an existing entry must update the shared row, not create a duplicate.
        status, updated = self.call("/api/people/numbers/save", {
            "name": "NERO CARDERO", "number": "27913543"
        })
        self.assertEqual(status, 200, updated)
        self.assertEqual(updated["person"]["number"], "27913543")

        self.cookies.clear()
        status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, login)
        status, lookup = self.call("/api/people/numbers/lookup", {
            "names": ["  nero   cardero ", "Unknown Person"]
        })
        self.assertEqual(status, 200, lookup)
        self.assertEqual(lookup["people"], [{"name": "nero cardero", "number": "27913543"}])

        # An OCR-added trailing dash is punctuation, not a second directory identity.
        status, saved_nik = self.call("/api/people/numbers/save", {
            "name": "Nik Morn", "number": "12221222"
        })
        self.assertEqual(status, 200, saved_nik)
        status, lookup_nik = self.call("/api/people/numbers/lookup", {
            "names": ["Nik Morn-"]
        })
        self.assertEqual(status, 200, lookup_nik)
        self.assertEqual(lookup_nik["people"], [{"name": "Nik Morn", "number": "12221222"}])

    def test_person_number_directory_is_not_available_to_guests(self):
        self.assertEqual(self.call("/api/people/numbers/save", {
            "name": "Nero Cardero", "number": "27913542"
        })[0], 401)
        self.assertEqual(self.call("/api/people/numbers/lookup", {
            "names": ["Nero Cardero"]
        })[0], 401)

    def test_notice_builder_shows_saved_numbers_with_copy_and_inline_edit_controls(self):
        page = (pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("person-number-control", page)
        self.assertIn("person-number-input", page)
        self.assertIn("person-number-save", page)
        self.assertIn("person-number-copy", page)
        self.assertIn("person-number-edit", page)
        self.assertNotIn('display.textContent = "№ " + number;', page)
        self.assertIn('phonePath.setAttribute("d", "M22 16.92', page)
        self.assertIn('display.append(phoneIcon, phoneText);', page)
        self.assertIn('.person-number-save,.person-number-copy {', page)
        self.assertIn('background:#ffe1ea; color:#c90048;', page)
        self.assertIn(".task-notice-phone-control .person-number-copy", page)
        self.assertIn("font-size:11.5px", page)
        self.assertIn("function renderPersonNumberControl(control)", page)
        self.assertIn("const hasSavedNumber = personNumberSaved.has(key)", page)
        self.assertIn("if (hasSavedNumber && !isEditing)", page)
        self.assertIn('control.dataset.editing = "true"', page)
        self.assertIn("/api/people/numbers/lookup", page)
        self.assertIn("/api/people/numbers/save", page)
        self.assertIn("void lookupPersonNumbers(uniqueRecipients)", page)
        self.assertIn("addEventListener('blur', () => { void lookupPersonNumbers(recipients()); });", page)
        self.assertIn("task-notice-phone-control", page)
        self.assertNotIn("task-notice-phone-editor", page)
        self.assertIn("void lookupPersonNumbers(noticeRecipients)", page)
        self.assertIn('personDirectoryRequest("/api/people/numbers/save"', page)



    def test_admin_can_delete_more_than_ten_tasks_without_false_rate_limit(self):
        status, admin = self.bootstrap()
        self.assertEqual(status, 201, admin)

        # Missing task IDs should return 404, not exhaust the administrator's
        # delete budget after the old 20-request threshold.
        for task_id in range(990000, 990025):
            status, result = self.call(f"/api/admin/tasks/{task_id}/delete", {})
            self.assertEqual(status, 404, result)
            self.assertEqual(result.get("error"), "Задание не найдено.")

    def test_task_history_uses_case_number_and_minimal_admin_summary(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        staff_page = (root / "index.html").read_text(encoding="utf-8")
        admin_page = (root / "admin.html").read_text(encoding="utf-8")

        self.assertIn('title.textContent = task.notice_number || "НОМЕР НЕ РАСПОЗНАН";', staff_page)
        self.assertIn("cardTitle.textContent = parsed.actNumber;", staff_page)
        self.assertNotIn("noticePanel.hidden = completed;", staff_page)
        self.assertIn("noticePanel.append(noticeHeading,noticeStatus,noticeContent);", staff_page)
        self.assertIn("if (!task.completed_at) return;", staff_page)
        self.assertNotIn("taskDate(task.completed_at)", staff_page)
        self.assertIn('title.textContent = task.notice_number || "НОМЕР НЕ РАСПОЗНАН";', admin_page)
        self.assertIn("card.append(title,meta,actions);", admin_page)
        self.assertNotIn("card.append(title,meta,description,attachments,actions);", admin_page)
        self.assertIn("ЗАКРЫТО ДЛЯ ВСЕХ ПОСЛЕ ПЕРВОГО ВЫПОЛНЕНИЯ", admin_page)

    def test_staff_statistics_and_laws_dropdown_are_available_in_member_navigation(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        page = (root / "index.html").read_text(encoding="utf-8")
        api = (root / "api.py").read_text(encoding="utf-8")
        self.assertLess(page.index('data-view="builder"'), page.index('id="lawsDropdown"'))
        self.assertLess(page.index('id="lawsDropdown"'), page.index('data-view="assistant"'))
        nav_start = page.index('<nav class="member-nav"')
        nav_end = page.index('</nav>', nav_start)
        member_nav = page[nav_start:nav_end]
        self.assertLess(member_nav.index('data-view="statistics"'), member_nav.index('data-view="wanted"'))
        self.assertLess(member_nav.index('data-view="wanted"'), member_nav.index('data-view="tasks"'))
        self.assertIn('data-view-panel="wanted"', page)
        self.assertIn('В розыске до:', page)
        self.assertIn('60 * 1000', page)
        self.assertIn('/api/wanted', api)
        self.assertIn('def get_or_create_wanted_analysis', api)
        self.assertIn('DISCORD_WANTED_CHANNEL_ID', api)
        self.assertIn('loadWantedCases()', page)
        self.assertIn('requestedPunishment', api)
        self.assertIn('maximumPenalty', api)
        self.assertIn('WANTED_VALIDITY_DAYS = 15', api)
        self.assertIn('if expiry_date and expiry_date <= today:', api)
        self.assertIn('else if(view==="wanted")return loadWantedCases();', page)
        self.assertIn('else if(view!=="builder"&&view!=="assistant")loadLibrary(view);', page)
        self.assertIn('data-view="constitution"', page)
        self.assertIn('data-view="procedural"', page)
        self.assertIn('data-view="usss"', page)
        self.assertIn('data-view="criminal"', page)
        self.assertIn('data-view="administrative"', page)
        self.assertIn('data-view-panel="statistics"', page)
        self.assertIn('.member-nav { position:relative; z-index:120; isolation:isolate; overflow:visible; }', page)
        self.assertIn('z-index:150;', page)
        self.assertIn('top:100%;', page)
        self.assertNotIn('top:calc(100% + 7px)', page)
        self.assertIn('background:linear-gradient(145deg,rgba(38,56,75,.99),rgba(20,33,49,.99));', page)
        self.assertIn('color:#d5dfeb;', page)
        self.assertIn('id="statsCopyWeekButton"', page)
        self.assertIn('id="statsDays"', page)
        self.assertIn('makeStatsTaskRow(task)', page)
        self.assertIn('statsTaskCompletedDate(task)', page)
        self.assertIn('stats-task-count', page)
        self.assertIn('background:linear-gradient(145deg,rgba(34,51,70,.96),rgba(22,35,52,.98));', page)
        self.assertIn('background:linear-gradient(145deg,rgba(20,33,49,.96),rgba(13,25,40,.98));', page)
        self.assertNotIn('makeStatsDayCard', page)
        self.assertNotIn('statsDayReport', page)
        self.assertNotIn('Скопировать за день', page)
        self.assertIn('if(view==="statistics")loadStaffStatistics();', page)
        self.assertIn('if path == "/api/statistics":', api)
        self.assertIn('legacy_done = db.execute(', api)
        self.assertIn('a.user_id = ?', api)
        self.assertIn('task.notice_count === null', page)
        self.assertIn('a.completed_at >= ? AND a.completed_at < ?', api)
        self.assertIn('t.completed_by = a.user_id', api)
        self.assertIn('Задание выполнено. Оно сохранено в вашей истории', api)

    def test_completed_staff_history_keeps_notice_cards_visible_and_admin_tasks_keep_edit_button(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        staff_page = (root / "index.html").read_text(encoding="utf-8")
        admin_page = (root / "admin.html").read_text(encoding="utf-8")

        self.assertNotIn("noticePanel.hidden = completed;", staff_page)
        self.assertIn("noticePanel.append(noticeHeading,noticeStatus,noticeContent);", staff_page)
        self.assertIn("Promise.resolve()", staff_page)
        self.assertIn(".then(() => window.__majesticAnalyzeTaskCard(task, noticePanel))", staff_page)
        self.assertIn('edit.textContent = "Редактировать";', admin_page)
        self.assertIn('edit.addEventListener("click", () => openTaskEditor(task,card));', admin_page)
        self.assertIn("card.append(title,meta,actions);", admin_page)
        self.assertIn('remove.textContent = "Удалить";', admin_page)
        self.assertIn('"/api/admin/tasks/" + encodeURIComponent(task.id) + "/delete"', admin_page)
        self.assertIn("window.confirm(", admin_page)
    def test_completed_task_summaries_are_attached_to_visible_metadata_blocks(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        staff_page = (root / "index.html").read_text(encoding="utf-8")
        admin_page = (root / "admin.html").read_text(encoding="utf-8")

        self.assertIn("meta.append(completionSummary);", staff_page)
        self.assertNotIn("meta.after(completionSummary);", staff_page)
        self.assertIn(".task-card-meta>.task-completion-summary", staff_page)

        self.assertNotIn("meta.append(summary);", admin_page)
        self.assertNotIn("meta.after(summary);", admin_page)
        self.assertIn("card.append(title,meta,actions);", admin_page)

    def test_task_notice_cards_use_only_explicit_instruction_person_recipients(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("function getConfirmedTaskNoticeRecipients(result)", page)
        self.assertIn("function getOcrGroundedTaskNoticeRecipients(result)", page)
        self.assertIn("item.explicitTaskField === true", page)
        self.assertIn("const namedRecipients = getConfirmedTaskNoticeRecipientRecords(result);", page)
        self.assertIn("getOcrGroundedTaskNoticeRecipients(result)", page)
        self.assertIn('String(item.kind || "").toLowerCase() !== "person"', page)
        self.assertIn("const noticeRecipients = getConfirmedTaskNoticeRecipients(result);", page)
        self.assertIn("noticeRecipients.forEach((name,index) =>", page)
        self.assertIn("function addManualTaskNoticeRecipient(panel, fallbackResult)", page)
        self.assertIn('button.className = "task-notice-add";', page)
        self.assertIn('recipientGrid.append(createAddRecipientButton());', page)
        self.assertIn("recipientGrid.append(createAddRecipientButton());\n          return;", page)
        self.assertIn('const addButton = recipientGrid.querySelector(".task-notice-add");', page)
        self.assertIn('if (addButton) addButton.hidden = false;', page)
        self.assertIn('notificationsHead.append(notificationsTitle);', page)
        self.assertIn('min-height:168px;', page)
        self.assertIn('manualNoticeRecipients: [...previousManual, name]', page)
        self.assertIn("void lookupPersonNumbers(noticeRecipients)", page)
        self.assertIn("Подтверждённых адресатов:", page)
        self.assertIn("Круг адресатов — нужно уточнить конкретных лиц", page)
        self.assertIn("Персональные карточки для этой группы не создаются", page)
        self.assertIn("if (!instructionAnalysisReady && !manualNoticeRecipients.length)", page)
        self.assertNotIn("result.recipients.forEach((name,index) =>", page)
        self.assertNotIn("void lookupPersonNumbers(result.recipients)", page)

    def test_task_notice_cards_accept_verified_general_prosecutor_discord_role_contact(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('String(item.role || "") === "discord_role_contact"', page)
        self.assertIn('String(item.contactKey || "") === "general_prosecutor"', page)
        self.assertIn('String(item.contactNumber || "") === "27913542"', page)
        self.assertIn('<@!?893205281050353704>', page)
        self.assertIn('String(item.role || "") === "discord_user_mention"', page)
        self.assertIn('String(item.discordUserId || "") === "1127294398816862318"', page)
        self.assertIn('roleContact || discordUserMention || explicitTaskField || primaryDiscordInstruction', page)

    def test_task_notice_cards_restore_known_discord_addressees_from_original_instruction(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("function getExplicitDiscordNoticeRecipientCandidates(result)", page)
        self.assertIn("result?.instructionAnalysis?.originalInstruction", page)
        self.assertIn('id: "893205281050353704"', page)
        self.assertIn('name: "Kez Orlov"', page)
        self.assertIn('id: "1127294398816862318"', page)
        self.assertIn('name: "Turik Cardero"', page)
        self.assertIn("...getExplicitDiscordNoticeRecipientCandidates(result)", page)
        self.assertIn("обжалование|примечание|дополнительно", page)
        self.assertIn(r'(?<![\w])', page)
        self.assertIn(r'\s*[:：=—–-]?\s*', page)
        self.assertIn(r'\n\s*(?:обжалование|примечание|дополнительно)\b', page)
        self.assertNotIn(r'(?<![\\w])', page)

    def test_task_notice_cards_reject_unqualified_names_from_discord_and_documents(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('const primaryDiscordInstruction = String(item.role || "") === "discord_instruction"', page)
        self.assertNotIn('"discord_instruction_party"', page)
        self.assertNotIn('"discord_instruction_name"', page)
        self.assertNotIn('fullDocumentName', page)
        self.assertIn('explicitTaskField || primaryDiscordInstruction ||', page)

    def test_personal_task_description_collapses_and_can_expand(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn(".task-card-description.is-collapsed", page)
        self.assertIn(".task-card-description.is-expanded", page)
        self.assertIn(".task-card-description-toggle", page)
        self.assertIn('descriptionToggle.textContent = "Развернуть";', page)
        self.assertIn('descriptionToggle.textContent = expanded ? "Свернуть" : "Развернуть";', page)
        self.assertIn('descriptionToggle.setAttribute("aria-expanded", String(expanded));', page)
        self.assertIn("card.append(cardOverview,discordInstructionPanel,description,descriptionToggle,meta,taskMain,cardActions);", page)

    def test_task_notifications_stay_visible_and_discord_source_expands_separately(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn(".task-notice-content{display:grid;gap:9px}", page)
        self.assertNotIn(".task-notice-content.is-collapsed", page)
        self.assertNotIn(".task-notice-content.is-expanded", page)
        self.assertNotIn("task-notice-expand-toggle", page)
        self.assertNotIn("task-notice-analysis-bar", page)
        self.assertNotIn("syncTaskNoticeExpansion", page)
        self.assertIn('const discordInstruction = String(task.discord_instruction || "").trim();', page)
        self.assertIn('instructionToggle.textContent = "Показать всё";', page)
        self.assertIn("discordInstructionPanel.hidden = true;", page)
        self.assertNotIn("discordInstructionPanel.hidden = !discordInstruction;", page)
        self.assertIn("discordInstructionPanel.hidden = !expanded;", page)
        self.assertIn("discordInstructionText.textContent = discordInstruction;", page)
        self.assertIn("card.append(cardOverview,discordInstructionPanel,description,descriptionToggle,meta,taskMain,cardActions);", page)
        self.assertIn("noticePanel.append(noticeHeading,noticeStatus,noticeContent);", page)
        self.assertNotIn("noticePanel.hidden = completed;", page)

    def test_task_notice_analysis_omits_usss_orders_block(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertNotIn('[["Поручения USSS", parsed.usssInstructions],', page)
        self.assertIn('["Разъяснения участникам", parsed.participantClarifications]', page)


    def test_site_uses_majestic_navy_glass_theme_and_keeps_notification_surfaces(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("--bg: #0b1421;", page)
        self.assertIn("--page-ink: #edf3fa;", page)
        self.assertNotIn("body::before", page)
        self.assertNotIn("background-size: 64px 64px;", page)
        self.assertIn(".member-nav button .nav-icon", page)
        self.assertIn("background: #1b2030;", page)
        self.assertIn("data-view=\"tasks\"", page)
        self.assertIn("MAJESTIC GOVERNMENT visual reference", page)
        self.assertIn("body {", page)
        self.assertIn("var(--bg);", page)

    def test_task_instruction_summary_has_dark_shell_white_inner_cards_and_pink_toggle_buttons(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("body.has-session #view-tasks .task-instruction-summary {", page)
        self.assertIn("background: #1b2030;", page)
        self.assertIn("border: 1px solid #343b4d;", page)
        self.assertIn("body.has-session #view-tasks .task-instruction-item {", page)
        self.assertIn("background: #fff;", page)
        self.assertIn("color: #302833;", page)
        self.assertIn("body.has-session #view-tasks .task-instruction-summary-toggle,", page)
        self.assertIn("background: linear-gradient(110deg,#ff2a73,#d9004b);", page)
        self.assertIn("color: #fff;", page)
        self.assertIn("body.has-session #view-tasks .task-source-label {", page)
        self.assertIn("body.has-session #view-tasks .task-source-link {", page)
        self.assertIn("font-size: 12px;", page)
        self.assertIn("body.has-session #view-tasks .task-instruction-summary-text {", page)


    def test_task_case_metadata_is_horizontal_and_precedes_notification_cards(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn(".task-notice-summary{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));", page)
        self.assertIn("content.insertBefore(summary,notificationsBlock);", page)
        self.assertNotIn("analysisDetails.append(summary);", page)
        self.assertIn('["Номер дела", parsed.caseNumber || "Не найден"],', page)
        self.assertIn('["Суд", parsed.court || "Не найден"],', page)
        self.assertIn('["Дата акта", parsed.actDate ? formatDate(parsed.actDate) : "Не найдена"],', page)
        self.assertIn('["Номер акта", parsed.actNumber || "Не найден"],', page)
        self.assertIn('["Документ", parsed.documentType || "Не определён"]', page)
        self.assertIn(".task-notice-summary { grid-template-columns: 1fr 1fr; }", page)


    def test_task_document_attachment_sender_label_is_d_usss(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('receivedMeta.textContent = (receivedDate ? "Получили " + receivedDate : "Получили") +', page)
        self.assertIn('" · D.USSS";', page)
        self.assertNotIn('" · " + (task.created_by_name || "USSS")', page)


    def test_task_rows_include_the_original_discord_instruction(self):
        source = (pathlib.Path(__file__).resolve().parents[1]
                  / "deploy" / "majestic-government" / "api.py").read_text(encoding="utf-8")
        self.assertEqual(source.count("AS discord_instruction"), 2)
        self.assertIn("SELECT di.instruction_text FROM discord_intake_events di", source)
        self.assertIn("WHERE di.task_id = t.id AND di.instruction_text <> ''", source)
        self.assertIn("ORDER BY di.created_at DESC LIMIT 1", source)

    def test_task_completion_uses_pink_button_and_refreshes_for_all_assignees(self):
        page = (pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("task-complete-button", page)
        self.assertNotIn("task-complete-label", page)
        self.assertIn("setInterval(refreshTaskBadge, 5000);", page)
        self.assertIn("taskBadgeRefreshInFlight", page)
        self.assertIn('"/api/tasks/" + encodeURIComponent(task.id) + "/complete"', page)
        self.assertIn("await window.__majesticAnalyzeTaskCard(task, noticePanel)", page)
        self.assertIn("if (typeof window.__majesticAnalyzeTaskCard === \"function\") {", page)
        self.assertIn("analysisBootstrapTimer = window.setTimeout", page)
        self.assertIn("Модуль анализа документов не запустился", page)
        self.assertIn("updateTaskCompletionSummary(task,panel,displayedResult)", page)

    def test_first_assignee_completes_shared_task_and_it_disappears_for_others(self):
        employee_one, _ = self.seed_pending_user()
        employee_two, _ = self.seed_pending_user()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        admin_cookie = self.cookies.get("mg_admin_session")
        one_id = self.approve_registered_user(employee_one)
        self.approve_registered_user(employee_two)

        source = b"%PDF-1.4\n% Shared task completion test\n%%EOF"
        status, created = self.call("/api/admin/tasks", {
            "title": "Общее поручение для двух сотрудников",
            "description": "Достаточно одного выполнения.",
            "documentName": "shared-task.pdf",
            "fileBase64": base64.b64encode(source).decode("ascii"),
            "assignToAll": True,
            "userIds": [],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]
        self.assertEqual(created["task"]["assigned_count"], 2)
        with service.connect_db() as db:
            db.execute(
                """INSERT INTO staff_task_notice_analyses
                   (task_id, analysis_json, created_at, created_by)
                   VALUES (?, ?, ?, ?)""",
                (task_id, json.dumps({
                    "parsed": {"actNumber": "DC-829"},
                    "recipients": ["Alex Cobalt", "Daniil Cobalt", "Jane Smith", "John Smith", "Max Stone"]
                }), 1234567890, one_id),
            )

        self.cookies = {}
        status, login_one = self.call("/api/auth/login", {
            "username": employee_one["username"], "password": employee_one["password"]
        })
        self.assertEqual(status, 200, login_one)
        status, inbox_one = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_one)
        self.assertEqual(inbox_one["pending_count"], 1)

        status, completed = self.call(f"/api/tasks/{task_id}/complete", {})
        self.assertEqual(status, 200, completed)
        self.assertEqual(completed["completed_count"], 1)
        status, inbox_one_after = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_one_after)
        self.assertEqual(inbox_one_after["pending_count"], 0)
        self.assertEqual(len(inbox_one_after["tasks"]), 1)
        self.assertIsNotNone(inbox_one_after["tasks"][0]["completed_at"])
        self.assertEqual(inbox_one_after["tasks"][0]["notice_number"], "DC-829")
        self.assertEqual(inbox_one_after["tasks"][0]["notice_count"], 5)
        first_week_from = int(service.time.time()) - 3600
        first_week_to = int(service.time.time()) + 3600
        status, first_stats = self.call(
            f"/api/statistics?from={first_week_from}&to={first_week_to}"
        )
        self.assertEqual(status, 200, first_stats)
        self.assertEqual(len(first_stats["tasks"]), 1)
        self.assertEqual(first_stats["tasks"][0]["notice_number"], "DC-829")
        self.assertEqual(first_stats["tasks"][0]["notice_count"], 5)

        self.cookies = {"mg_admin_session": admin_cookie}
        status, admin_tasks = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, admin_tasks)
        self.assertEqual(admin_tasks["tasks"][0]["assigned_count"], 2)
        self.assertEqual(admin_tasks["tasks"][0]["completed_count"], 1)
        self.assertTrue(admin_tasks["tasks"][0]["is_closed"])
        self.assertEqual(admin_tasks["tasks"][0]["notice_number"], "DC-829")
        self.assertEqual(admin_tasks["tasks"][0]["notice_count"], 5)
        self.assertEqual(admin_tasks["tasks"][0]["completed_by_name"], employee_one["rpName"])
        self.assertIsNotNone(admin_tasks["tasks"][0]["completed_at"])

        self.cookies = {}
        status, login_two = self.call("/api/auth/login", {
            "username": employee_two["username"], "password": employee_two["password"]
        })
        self.assertEqual(status, 200, login_two)
        status, inbox_two = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_two)
        self.assertEqual(inbox_two["pending_count"], 0)
        self.assertEqual(len(inbox_two["tasks"]), 0)

        # The task is removed from other assignees' view, without entering their history.
        status, completed_two = self.call(f"/api/tasks/{task_id}/complete", {})
        self.assertEqual(status, 409, completed_two)
        status, inbox_two_after = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_two_after)
        self.assertEqual(inbox_two_after["pending_count"], 0)
        self.assertEqual(len(inbox_two_after["tasks"]), 0)
        second_week_from = int(service.time.time()) - 3600
        second_week_to = int(service.time.time()) + 3600
        status, second_stats = self.call(
            f"/api/statistics?from={second_week_from}&to={second_week_to}"
        )
        self.assertEqual(status, 200, second_stats)
        self.assertEqual(len(second_stats["tasks"]), 0)
        status, hidden_analysis = self.call(f"/api/tasks/{task_id}/analysis")
        self.assertEqual(status, 404, hidden_analysis)

    def test_grounded_notice_fallback_resolves_generic_party_roles_from_caption_and_claim_text(self):
        documents = [
            {
                "name": "SC-813-02_01.png",
                "text": (
                    "SC/813/02 (Rev. 23/12/2026) / Order / Sheet 1 UNITED STATES SUPREME COURT "
                    "State of San Andreas ITTO DIVINE ) has, oS У. ) Case No. SC/813/02 "
                    "MICHAEL IMMORTAL ) Defendant ) "
                    "Верховный судья штата San Andreas Mikhail Cobra с номером паспорта №34137, "
                    "рассмотрев ходатайство Itto Divine с номером паспорта №206724 об отказе "
                    "от исковых требований в связи с примирением сторон и прекращении "
                    "производства по административному делу №813 по исковому заявлению "
                    "Itto Divine к заместителю Шефа Полицейского департамента Лос-Сантоса "
                    "Michael Immortal с номером паспорта №258655."
                ),
            },
            {
                "name": "SC-813-02_06.png",
                "text": (
                    "SC/813/02 (Rev. 23/12/2026) / Order / Sheet 6 "
                    "Обязать судебных приставов в лице агентов Секретной службы "
                    "Соединенных Штатов Америки (USSS) в течение 24 (двадцати четырех) "
                    "часов с момента официального опубликования настоящего определения "
                    "уведомить истца и ответчика о прекращении производства по делу "
                    "и содержании настоящего определения."
                ),
            },
        ]

        recipients = service._extract_grounded_task_notice_recipients(documents)
        by_name = {item["name"]: item for item in recipients}

        self.assertEqual(set(by_name), {"Itto Divine", "Michael Immortal"})
        self.assertEqual(by_name["Itto Divine"]["kind"], "person")
        self.assertIn("истца", by_name["Itto Divine"]["evidence"].lower())
        self.assertIn("искoвому заявлению".replace("o", "о"), by_name["Itto Divine"]["identityEvidence"].lower())
        self.assertEqual(by_name["Michael Immortal"]["kind"], "person")
        self.assertIn("ответчика", by_name["Michael Immortal"]["evidence"].lower())
        self.assertIn("defendant", by_name["Michael Immortal"]["identityEvidence"].lower())
        self.assertNotIn("Mikhail Cobra", by_name, "The judge is not a notice recipient")


    def test_document_full_text_mentions_do_not_become_notice_recipients_without_directive(self):
        documents = [
            {
                "name": "DC-900-01_page_1.png",
                "text": (
                    "ОПРЕДЕЛЕНИЕ № DC-900-01. UNITED STATES DISTRICT COURT. "
                    "Plaintiff Lin Fox (211225) против Defendant Jared Orlov (249239). "
                    "Окружной судья Mikhail Cobra рассмотрел ходатайство прокурора "
                    "Nero Cardero и вынес настоящее определение."
                ),
            },
            {
                "name": "DC-900-01_page_2.png",
                "text": (
                    "Дополнительные участники и должностные лица: "
                    "Governor Sergi Cardero, Director Nik Morn. "
                    "Ходатайство Nero Cardero приобщено к материалам дела."
                ),
            },
            {
                "name": "Служебные сведения и описание задания",
                "text": "Переслал: Forwarder Name. Источник: Discord.",
            },
        ]
        self.assertEqual(service._extract_grounded_task_notice_recipients(documents), [])

    def test_grounded_notice_resolves_generic_applicant_and_opposing_party_from_case_caption(self):
        documents = [
            {
                "name": "document-BA9DC8.jpeg",
                "text": (
                    "3.1 Указанные материалы приобщены к ходатайству и подлежат оценке судом "
                    "в совокупности с изложенными в нём доводами и иными обстоятельствами дела. "
                    "Представленные документы подтверждают сведения о заявителе и его участии "
                    "в исполнении поручения суда, а контактная информация позволяет обеспечить "
                    "направление ему судебных извещений и процессуальных документов."
                ),
            },
            {
                "name": "document-EA9CC1.jpeg",
                "text": (
                    "UNITED STATES OF AMERICA SAN-ANDREAS DISTRICT COURT "
                    "ОКРУЖНОЙ СУД ШТАТА САН-АНДРЕАС ОПРЕДЕЛЕНИЕ от 21.12.2026 DC-828-03. "
                    "Окружной суд штата San Andreas в лице Окружного судьи Dobrynya Hatred, "
                    "удостоверение №231112, рассмотрев ходатайство ответственного Прокурора "
                    "Nero Cardero по делу № 828 Исковое заявление в Окружной суд №828 "
                    "Lin Fox (211225) против (VS) Jared Orlov (249239). "
                    "ОПРЕДЕЛИЛ: 1. Ходатайство ответственного Прокурора Nero Cardero "
                    "удовлетворить. 2. Продлить срок проведения проверки по делу №828. "
                    "3. Обязать сотрудников USSS уведомить об настоящем ходатайстве, "
                    "о настоящем определении и о дальнейших процессуальных действиях "
                    "всех участников, указанных в настоящем определении, включая заявителя, "
                    "противоположную сторону, а также иных лиц, если их уведомление необходимо "
                    "для исполнения настоящего определения и дальнейшего движения дела. "
                    "Dobrynya Hatred Окружной Судья D. Hatred."
                ),
            },
        ]

        validation_inputs = []
        validate_original = service._validate_task_instruction_analysis

        def capture_validation(raw, source):
            validation_inputs.append(raw)
            return validate_original(raw, source)

        with mock.patch.object(
            service, "_validate_task_instruction_analysis", side_effect=capture_validation
        ):
            recipients = service._extract_grounded_task_notice_recipients(documents)
        by_name = {item["name"]: item for item in recipients}

        self.assertTrue(
            validation_inputs,
            "The document-wide generic notice fallback did not identify a grounded applicant/opposing-party caption.",
        )
        self.assertEqual(set(by_name), {"Lin Fox", "Jared Orlov"}, validation_inputs[0]["recipients"])
        self.assertIn("заявителя", by_name["Lin Fox"]["evidence"].lower())
        self.assertIn("противоположную сторону", by_name["Jared Orlov"]["evidence"].lower())
        self.assertIn("Исковое заявление", by_name["Lin Fox"]["identityEvidence"])
        self.assertIn("Lin Fox", by_name["Jared Orlov"]["identityEvidence"])
        self.assertIn("против", by_name["Jared Orlov"]["identityEvidence"])
        self.assertNotIn("Nero Cardero", by_name, "A prosecutor merely mentioned in the motion is not a notice recipient")
        self.assertNotIn("Dobrynya Hatred", by_name, "An explicitly labelled judge is excluded")

    def test_generic_applicant_and_opposing_party_order_requires_a_grounded_case_caption(self):
        documents = [{
            "name": "notice-without-case-caption.jpeg",
            "text": (
                "Обязать сотрудников USSS уведомить всех участников дела, "
                "включая заявителя, противоположную сторону и иных лиц."
            ),
        }]
        self.assertEqual(service._extract_grounded_task_notice_recipients(documents), [])

    def test_grounded_notice_recovers_defendant_from_claim_party_order_when_caption_ocr_is_missing(self):
        documents = [
            {
                "name": "SC-813-02_01-reocr.png",
                "text": (
                    "SC/813/02 Order Sheet 1 Верховный суд штата San Andreas. "
                    "Верховный судья Mikhail Cobra рассмотрел ходатайство Itto Divine "
                    "по административному делу №813 по исковому заявлению Itto Divine "
                    "к заместителю Шефа Полицейского департамента Лос-Сантоса "
                    "Michael Immortal с номером паспорта №258655. "
                    "Далее следуют реквизиты паспорта и предмет административного спора."
                ),
            },
            {
                "name": "SC-813-02_06.png",
                "text": (
                    "Обязать судебных приставов в лице агентов Секретной службы "
                    "Соединенных Штатов Америки (USSS) уведомить истца и ответчика "
                    "о прекращении производства по делу и содержании настоящего определения."
                ),
            },
        ]

        recipients = service._extract_grounded_task_notice_recipients(documents)
        by_name = {item["name"]: item for item in recipients}

        self.assertEqual(set(by_name), {"Itto Divine", "Michael Immortal"})
        self.assertIn("уведомить", by_name["Michael Immortal"]["evidence"].lower())
        self.assertIn("по исковому заявлению", by_name["Michael Immortal"]["identityEvidence"].lower())
        self.assertIn("к заместителю", by_name["Michael Immortal"]["identityEvidence"].lower())
        self.assertNotIn("Mikhail Cobra", by_name)

    def test_cached_task_instruction_replaces_unconfirmed_party_duplicate_with_grounded_identity(self):
        existing = [
            {
                "name": "Itto Divine",
                "kind": "person",
                "evidence": "уведомить истца и ответчика о прекращении производства",
                "identityEvidence": "Itto Divine Plaintiff",
            },
            {
                "name": "Michael Immortal",
                "kind": "person",
                "reason": "Старый ответ модели без подтверждённой цитаты.",
                "evidence": "уведомить истца и ответчика о прекращении производства",
            },
        ]
        grounded = [
            {
                "name": "Itto Divine",
                "kind": "person",
                "evidence": "уведомить истца и ответчика о прекращении производства",
                "identityEvidence": "Itto Divine Plaintiff",
            },
            {
                "name": "Michael Immortal",
                "kind": "person",
                "evidence": "уведомить истца и ответчика о прекращении производства",
                "identityEvidence": "MICHAEL IMMORTAL ) Defendant",
            },
        ]

        merged = service._merge_grounded_task_notice_recipients(existing, grounded)
        self.assertEqual(len(merged), 2)
        michael = next(item for item in merged if item["name"] == "Michael Immortal")
        self.assertEqual(michael["identityEvidence"], "MICHAEL IMMORTAL ) Defendant")
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(michael))

    def test_instruction_analysis_endpoint_enriches_one_recipient_cache_from_both_saved_ocr_pages(self):
        employee, _ = self.seed_pending_user()
        bootstrap_status, _ = self.bootstrap()
        self.assertEqual(bootstrap_status, 201)
        user_id = self.approve_registered_user(employee)
        description = "Дополнительных инструкций нет. Ознакомьтесь с приложенными документами."
        status, created = self.call("/api/admin/tasks", {
            "title": "SC 813/02",
            "description": description,
            "files": [{
                "documentName": "SC-813-02.txt",
                "fileBase64": base64.b64encode(b"SC 813/02").decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        first_page = (
            "SC/813/02 (Rev. 23/12/2026) / Order / Sheet 1 UNITED STATES SUPREME COURT "
            "State of San Andreas ITTO DIVINE ) has, oS У. ) Case No. SC/813/02 "
            "MICHAEL IMMORTAL ) Defendant ) "
            "Верховный судья штата San Andreas Mikhail Cobra с номером паспорта №34137, "
            "рассмотрев ходатайство Itto Divine с номером паспорта №206724 об отказе "
            "от исковых требований в связи с примирением сторон и прекращении "
            "производства по административному делу №813 по исковому заявлению "
            "Itto Divine к заместителю Шефа Полицейского департамента Лос-Сантоса "
            "Michael Immortal с номером паспорта №258655 о признании незаконными "
            "решения и действий должностного лица."
        )
        sixth_page = (
            "SC/813/02 (Rev. 23/12/2026) / Order / Sheet 6 "
            "Обязать судебных приставов в лице агентов Секретной службы "
            "Соединенных Штатов Америки (USSS) в течение 24 (двадцати четырех) "
            "часов с момента официального опубликования настоящего определения "
            "уведомить истца и ответчика о прекращении производства по делу "
            "и содержании настоящего определения."
        )
        source_documents = [
            {"name": "SC-813-02_01.png", "text": first_page},
            {"name": "SC-813-02_06.png", "text": sixth_page},
        ]

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(login_status, 200, login)
        save_status, saved = self.call(f"/api/tasks/{task_id}/analysis", {
            "analysis": {
                "documentsRead": 2,
                "documentsTotal": 2,
                "parsed": {
                    "caseNumber": "SC 813",
                    "actNumber": "SC 813/02",
                    "actDate": "23.12.2026",
                    "court": "Верховный",
                    "documentType": "определение",
                },
                "recipients": [],
                "officeContacts": [],
                "sourceDocuments": source_documents,
                "ocrVersion": "integration-test",
            }
        })
        self.assertEqual(save_status, 200, saved)

        with service.connect_db() as db:
            task_row = db.execute(
                "SELECT title, description FROM staff_tasks WHERE id = ?", (task_id,)
            ).fetchone()
            source_row = db.execute(
                "SELECT analysis_json FROM staff_task_notice_analyses WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            archived = json.loads(source_row["analysis_json"])
            archived_sources = archived["sourceDocuments"]
            source_identity = {
                "title": str(task_row["title"] or ""),
                "description": str(task_row["description"] or ""),
                "sourceDocuments": archived_sources,
            }
            source_hash = hashlib.sha256(
                json.dumps(source_identity, ensure_ascii=False, sort_keys=True).encode("utf-8")
            ).hexdigest()
            cached_analysis = {
                "summary": "Уведомить истца и ответчика о прекращении производства.",
                "actions": [],
                "recipients": [{
                    "name": "Itto Divine",
                    "kind": "person",
                    "reason": "Имя подтверждено OCR.",
                    "evidence": "уведомить истца и ответчика о прекращении производства по делу",
                    "identityEvidence": "по исковому заявлению Itto Divine",
                }],
                "uncertainties": [],
            }
            db.execute(
                """INSERT INTO staff_task_instruction_analyses
                   (task_id, source_hash, analysis_json, created_at, created_by)
                   VALUES (?, ?, ?, ?, ?)""",
                (
                    task_id,
                    source_hash,
                    json.dumps(cached_analysis, ensure_ascii=False, separators=(",", ":")),
                    1234567890,
                    user_id,
                ),
            )

        result_status, result = self.call(
            f"/api/tasks/{task_id}/instruction-analysis", {"refresh": False}
        )
        self.assertEqual(result_status, 200, result)
        self.assertTrue(result.get("cached"))
        names = [item["name"] for item in result["analysis"]["recipients"]]
        self.assertEqual(names, ["Itto Divine", "Michael Immortal"])
        michael = result["analysis"]["recipients"][1]
        self.assertEqual(michael["kind"], "person")
        self.assertIn("ответчика", michael["evidence"].lower())
        self.assertIn("defendant", michael["identityEvidence"].lower())

    def test_instruction_analysis_migrates_legacy_cache_when_discord_messages_are_aggregated(self):
        employee, _ = self.seed_pending_user()
        bootstrap_status, _ = self.bootstrap()
        self.assertEqual(bootstrap_status, 201)
        user_id = self.approve_registered_user(employee)
        description = "Ознакомьтесь с приложенным судебным документом."
        status, created = self.call("/api/admin/tasks", {
            "title": "SC 811/08",
            "description": description,
            "files": [{
                "documentName": "SC-811-08.txt",
                "fileBase64": base64.b64encode(b"SC 811/08").decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(login_status, 200, login)

        source_documents = [{
            "name": "SC-811-08.png",
            "text": (
                "SUPREME COURT. SC/811/08. Определение Верховного суда "
                "от 23.12.2026. Дело SC 811/08."
            ),
        }]
        save_status, saved = self.call(f"/api/tasks/{task_id}/analysis", {
            "analysis": {
                "documentsRead": 1,
                "documentsTotal": 1,
                "parsed": {"caseNumber": "SC 811/08", "actNumber": "SC-811-08"},
                "recipients": [],
                "officeContacts": [],
                "sourceDocuments": source_documents,
                "ocrVersion": "integration-test",
            }
        })
        self.assertEqual(save_status, 200, saved)

        earlier_instruction = "Кому направлено: Генеральному прокурору."
        latest_instruction = "Дополнение к тому же заданию: судебный документ приложен."
        with service.connect_db() as db:
            db.execute(
                """INSERT INTO discord_intake_events
                   (channel_id, message_id, task_id, wanted_case_id, instruction_text,
                    status, error_message, created_at, updated_at)
                   VALUES (?, ?, ?, NULL, ?, 'completed', '', ?, ?)""",
                ("1585660264290717726", "700000000000001", task_id,
                 earlier_instruction, 100, 100),
            )
            db.execute(
                """INSERT INTO discord_intake_events
                   (channel_id, message_id, task_id, wanted_case_id, instruction_text,
                    status, error_message, created_at, updated_at)
                   VALUES (?, ?, ?, NULL, ?, 'completed', '', ?, ?)""",
                ("1585660264290717726", "700000000000002", task_id,
                 latest_instruction, 200, 200),
            )
            task_row = db.execute(
                "SELECT title, description FROM staff_tasks WHERE id = ?", (task_id,)
            ).fetchone()
            ocr_row = db.execute(
                "SELECT analysis_json FROM staff_task_notice_analyses WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            archived_sources = json.loads(ocr_row["analysis_json"])["sourceDocuments"]
            # This is the exact hash contract used by the old single-message code.
            legacy_identity = {
                "title": str(task_row["title"] or ""),
                "description": str(task_row["description"] or ""),
                "sourceDocuments": archived_sources,
                "discordInstruction": latest_instruction,
            }
            legacy_hash = hashlib.sha256(
                json.dumps(legacy_identity, ensure_ascii=False, sort_keys=True).encode("utf-8")
            ).hexdigest()
            old_analysis = {
                "summary": "Проверенный ранее разбор поручения USSS.",
                "actions": [],
                "recipients": [],
                "uncertainties": [],
            }
            db.execute(
                """INSERT INTO staff_task_instruction_analyses
                   (task_id, source_hash, analysis_json, created_at, created_by)
                   VALUES (?, ?, ?, ?, ?)""",
                (task_id, legacy_hash,
                 json.dumps(old_analysis, ensure_ascii=False, separators=(",", ":")),
                 1234567890, user_id),
            )

        # A legacy cache must be repaired and migrated deterministically even
        # when every live model provider is unavailable/rate-limited.
        with mock.patch.object(
            service, "_call_task_instruction_model",
            side_effect=AssertionError("The compatible legacy cache should be reused."),
        ):
            result_status, result = self.call(
                f"/api/tasks/{task_id}/instruction-analysis", {"refresh": False}
            )
        self.assertEqual(result_status, 200, result)
        self.assertTrue(result.get("cached"))
        kez = next(
            item for item in result["analysis"]["recipients"]
            if item["name"] == "Kez Orlov"
        )
        self.assertEqual(kez["role"], "discord_role_contact")
        self.assertEqual(kez["contactKey"], "general_prosecutor")
        self.assertEqual(kez["contactNumber"], "27913542")

        with service.connect_db() as db:
            migrated = db.execute(
                "SELECT source_hash FROM staff_task_instruction_analyses WHERE task_id = ?",
                (task_id,),
            ).fetchone()
        self.assertNotEqual(migrated["source_hash"], legacy_hash)

    def test_dc828_04_does_not_notify_a_prosecutor_merely_mentioned_in_the_order(self):
        source_text = (
            "ОПРЕДЕЛЕНИЕ № DC-828-04. Дело № DC-828. "
            "Ходатайство федерального прокурора Nero Cardero от 23 декабря 2026 года "
            "удовлетворить в полном объёме. "
            "Приобщить к материалам дела № DC-828 делопроизводство "
            "№ DJA-NC-127912-07 от 23 декабря 2026 года и представленные с ним "
            "материалы уголовного дела. "
            "Принять представленные документы в качестве результатов проверки. "
            "Признать судебное поручение о проведении проверки и представлении "
            "её результатов, данное определением № DC-828-01 от 19 декабря 2026 года, "
            "исполненным."
        )

        grounded = service._extract_grounded_task_notice_recipients([
            {"name": "DC-828-04.png", "text": source_text},
        ])
        self.assertEqual(grounded, [])

        # Even a model candidate with a perfectly quoted name must be rejected
        # when its evidence quote contains no explicit notice/delivery direction.
        candidate = service._validate_task_instruction_analysis(
            {
                "summary": "Суд удовлетворил ходатайство и приобщил материалы проверки.",
                "actions": [],
                "recipients": [{
                    "name": "Nero Cardero",
                    "kind": "person",
                    "explicit_notice": True,
                    "reason": "Упомянут как федеральный прокурор.",
                    "evidence": (
                        "Ходатайство федерального прокурора Nero Cardero "
                        "от 23 декабря 2026 года удовлетворить в полном объёме."
                    ),
                }],
                "uncertainties": [],
            },
            source_text,
        )
        self.assertIsNotNone(candidate)
        self.assertEqual(candidate["recipients"], [])


    def test_dc828_06_extracts_direct_notice_names_and_ignores_static_ids(self):
        discord_text = (
            "Исковое заявление в Окружной суд №828 Lin Fox (211225) "
            "против (VS) Jared Orlov (249239)."
        )
        court_text = (
            "ОКРУЖНОЙ СУД. Дело № DC-828. "
            "Обязать сотрудников USSS в течение 24 часов с момента официального "
            "опубликования судебного акта уведомить Lin Fox, Jared Orlov, Nero Cardero, "
            "участвующих в деле представителей и защитника, руководство LSPD, "
            "Офис Генерального прокурора и руководство отдела IB FIB. "
            "Руководству USSS проконтролировать уведомление и в тот же срок "
            "представить суду подтверждения."
        )
        recipients = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": discord_text,
            },
            {
                "name": "DC-828-06_1.png",
                "text": court_text,
            },
        ])
        by_name = {
            item["name"]: item for item in recipients if item["kind"] == "person"
        }
        self.assertEqual(
            set(by_name),
            {"Lin Fox", "Jared Orlov", "Nero Cardero"},
        )
        self.assertTrue(all(
            str(item.get("role") or "").startswith("discord_instruction")
            or item.get("role") == "direct_notice_list"
            for item in by_name.values()
        ))
        self.assertTrue(all(
            item["name"].casefold() in item["evidence"].casefold()
            for item in by_name.values()
        ))
        self.assertNotIn("211225", repr(recipients))
        self.assertNotIn("249239", repr(recipients))

    def test_dc829_03_includes_plaintiff_and_every_defendant_when_usss_notice_is_ordered(self):
        discord_text = (
            "Исковое заявление в Окружной суд №829 Itto Divine (206724) "
            "против (VS) Прокуратура. "
            "Истец Itto Divine 206724 "
            "Ответчик Kez Orlov 181441 "
            "Ответчик Valery Leontiev 213395 "
            "Ответчик Walis Makleon 47831. Судья Mark Stone."
        )
        court_text = (
            "Обязать судебных приставов USSS в течение 24 часов с момента "
            "опубликования настоящего определения направить его копию Itto Divine "
            "по адресу itt0sh@sa.com, вручить копию руководству Офиса Генеральной "
            "прокуратуры и уведомить Walis Makleon, Valery Leontiev и нового "
            "представителя ответчика, если он назначен. "
            "Судья Mark Stone подписал настоящее определение."
        )
        recipients = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": discord_text,
            },
            {
                "name": "DC-829-03_2.png",
                "text": court_text,
            },
        ])
        personal = [
            item for item in recipients if item.get("kind") == "person"
        ]
        names = [item["name"] for item in personal]
        self.assertEqual(
            set(names),
            {"Itto Divine", "Valery Leontiev", "Walis Makleon"},
        )
        self.assertEqual(len(names), len(set(name.casefold() for name in names)))
        self.assertNotIn("Kez Orlov", names, "A party named in the Discord case caption is not automatically a recipient")
        self.assertNotIn("Mark Stone", names)
        self.assertTrue(all(not any(ch.isdigit() for ch in name) for name in names))
        self.assertTrue(
            all(
                str(item.get("role") or "") == "direct_notice_list"
                for item in personal
            )
        )

    def test_ocr_document_names_are_not_recipients_without_a_notification_order(self):
        discord_text = (
            "Задание по делу №829. Изучить приложенный судебный акт и подготовить отчёт."
        )
        recipients = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": discord_text,
            },
            {
                "name": "claim.png",
                "text": (
                    "Окружной суд рассматривает иск Itto Divine против Прокуратуры. "
                    "Ответчик Kez Orlov. Ответчик Valery Leontiev. "
                    "USSS должна изучить материалы дела и подготовить отчёт. "
                    "Судья Mark Stone."
                ),
            },
        ])
        self.assertEqual(recipients, [])

    def test_trailing_ocr_dash_on_person_name_is_punctuation_across_documents(self):
        documents = [
            {
                "name": "SC-811-06_page_1.png",
                "text": "SUPREME COURT. Director FIB Nik Morn.",
            },
            {
                "name": "SC-811-06_page_2.png",
                "text": (
                    "Поручить USSS уведомить директора FIB Nik Morn- "
                    "о настоящем определении."
                ),
            },
        ]
        grounded = service._extract_grounded_task_notice_recipients(documents)
        people = [item for item in grounded if item.get("kind") == "person"]
        self.assertEqual([item["name"] for item in people], ["Nik Morn"])
        self.assertIn("Nik Morn-", people[0]["evidence"])
        self.assertIn("Nik Morn", people[0]["identityEvidence"])
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(people[0]))

        # A previously cached/model result with the OCR dash is merged into the
        # same identity and emitted with the clean spelling, not as a second notice.
        cached = [{
            "name": "Nik Morn-",
            "kind": "person",
            "explicit_notice": True,
            "evidence": "Поручить USSS уведомить директора FIB Nik Morn- о настоящем определении.",
            "identityEvidence": "SUPREME COURT. Director FIB Nik Morn.",
        }]
        repaired = service._merge_grounded_task_notice_recipients(cached, grounded)
        self.assertEqual([item["name"] for item in repaired], ["Nik Morn"])

    def test_discord_explicit_addressee_field_maps_general_prosecutor_to_kez_orlov(self):
        for message_text in (
            "Задача 811-08. Кому направлено: Генеральному прокурору.",
            "Задача 811-08. Кому: Генеральному прокурору.",
            "Задача 811-03. Уведы: Генеральному прокурору.",
            "Задача 811-03. Уведы:\nГенеральному прокурору.",
        ):
            with self.subTest(message_text=message_text):
                grounded = service._extract_grounded_task_notice_recipients([
                    {
                        "name": "Основное поручение сотруднику из Discord",
                        "text": message_text,
                    },
                ])
                recipient = next(
                    item for item in grounded
                    if item["name"] == "Kez Orlov"
                )
                self.assertEqual(recipient["role"], "discord_role_contact")
                self.assertEqual(recipient["contactKey"], "general_prosecutor")
                self.assertEqual(recipient["contactNumber"], "27913542")
                self.assertIn("Генеральному прокурору", recipient["evidence"])
                self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(recipient))


    def test_general_prosecutor_discord_user_mention_maps_to_kez_orlov(self):
        mention = "<@893205281050353704>"
        instruction = "Кому направлено: " + mention
        grounded = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": instruction,
            },
        ])
        self.assertEqual(len(grounded), 1)
        self.assertEqual(grounded[0]["name"], "Kez Orlov")
        self.assertEqual(grounded[0]["role"], "discord_role_contact")
        self.assertEqual(grounded[0]["contactKey"], "general_prosecutor")
        self.assertEqual(grounded[0]["contactNumber"], "27913542")
        self.assertIn(mention, grounded[0]["evidence"])
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(grounded[0]))

        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "test-gemini-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", "test-groq-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(
                service,
                "_open_provider_request",
                side_effect=RuntimeError("provider unavailable"),
            ) as provider_request,
        ):
            result = service._call_task_instruction_model(
                "Тестовое поручение",
                "",
                [],
                primary_instruction=instruction,
            )

        self.assertEqual(provider_request.call_count, 2)
        self.assertEqual(result["provider"], "source-rule")
        self.assertEqual([item["name"] for item in result["recipients"]], ["Kez Orlov"])
        self.assertEqual(result["recipients"][0]["contactKey"], "general_prosecutor")
        self.assertEqual(result["recipients"][0]["contactNumber"], "27913542")
        self.assertIn(mention, result["recipients"][0]["evidence"])


    def test_instruction_source_rule_fallback_preserves_general_prosecutor_after_revalidation(self):
        instruction = "Кому направлено: Генеральному прокурору."
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "test-gemini-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", "test-groq-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(
                service,
                "_open_provider_request",
                side_effect=RuntimeError("provider unavailable"),
            ) as provider_request,
        ):
            result = service._call_task_instruction_model(
                "Тестовое поручение",
                "",
                [],
                primary_instruction=instruction,
            )

        self.assertIsNotNone(result)
        self.assertEqual(result["provider"], "source-rule")
        self.assertEqual(provider_request.call_count, 2)
        self.assertEqual(len(result["recipients"]), 1)
        recipient = result["recipients"][0]
        self.assertEqual(recipient["name"], "Kez Orlov")
        self.assertEqual(recipient["role"], "discord_role_contact")
        self.assertEqual(recipient["contactKey"], "general_prosecutor")
        self.assertEqual(recipient["contactNumber"], "27913542")
        self.assertIn("Кому направлено", recipient["evidence"])
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(recipient))


        # A same-name model/Discord recipient without directory metadata must
        # never suppress the authoritative mapped role contact.
        mapped = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "Кому направлено: Генеральному прокурору.",
            },
        ])
        model_recipient = {
            "name": "Kez Orlov",
            "kind": "person",
            "explicit_notice": True,
            "evidence": "Уведомить Kez Orlov.",
            "role": "discord_instruction",
        }
        merged = service._merge_grounded_task_notice_recipients(model_recipient and [model_recipient], mapped)
        kez = next(item for item in merged if item["name"] == "Kez Orlov")
        self.assertEqual(kez["role"], "discord_role_contact")
        self.assertEqual(kez["contactKey"], "general_prosecutor")
        self.assertEqual(kez["contactNumber"], "27913542")
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(kez))

        # A passing mention in ordinary prose is not an addressee field.
        unrelated = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "В документе упоминается Генеральный прокурор.",
            },
        ])
        self.assertNotIn("Kez Orlov", {item["name"] for item in unrelated})

        # Real Discord embed fields are flattened as "field name: value".
        # Multi-line and markdown-quoted values must resolve identically.
        formatted = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": (
                    "Судебное поручение\n\n"
                    "**Кому направлено**\n"
                    "> Генеральному прокурору штата"
                ),
            },
        ])
        formatted_contact = next(item for item in formatted if item["name"] == "Kez Orlov")
        self.assertEqual(formatted_contact["role"], "discord_role_contact")
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(formatted_contact))

        # A later Discord message must not erase the explicit addressee in an
        # earlier message for the same task.
        combined = (
            "Основное сообщение: Кому направлено: Генеральному прокурору.\n\n"
            "Дополнение к тому же заданию: Документ приложен повторно."
        )
        combined_result = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": combined,
            },
        ])
        self.assertIn("Kez Orlov", {item["name"] for item in combined_result})

        excluded = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "Кому: кроме Генерального прокурора.",
            },
        ])
        self.assertNotIn("Kez Orlov", {item["name"] for item in excluded})

    def test_discord_user_mention_maps_turik_cardero_only_for_explicit_notice(self):
        user_id = "1127294398816862318"
        field_result = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "Кому направлено: <@" + user_id + ">",
            },
        ])
        turik = next(item for item in field_result if item["name"] == "Turik Cardero")
        self.assertEqual(turik["role"], "discord_user_mention")
        self.assertEqual(turik["discordUserId"], user_id)
        self.assertIn("<@" + user_id + ">", turik["evidence"])
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(turik))

        direct_notice = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "Оповестить <@" + user_id + "> о результате рассмотрения.",
            },
        ])
        self.assertIn("Turik Cardero", {item["name"] for item in direct_notice})

        unrelated_mention = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "В исходном сообщении упоминается <@" + user_id + ">.",
            },
        ])
        self.assertNotIn("Turik Cardero", {item["name"] for item in unrelated_mention})

        excluded_mention = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "Кому: кроме <@" + user_id + ">.",
            },
        ])
        self.assertNotIn("Turik Cardero", {item["name"] for item in excluded_mention})


    def test_instruction_source_rule_fallback_preserves_turik_discord_mention(self):
        user_id = "1127294398816862318"
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "test-gemini-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", "test-groq-key"),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(
                service,
                "_open_provider_request",
                side_effect=RuntimeError("provider unavailable"),
            ) as provider_request,
        ):
            result = service._call_task_instruction_model(
                "Тестовое поручение",
                "",
                [],
                primary_instruction="Кому направлено: <@" + user_id + ">",
            )

        self.assertIsNotNone(result)
        self.assertEqual(result["provider"], "source-rule")
        self.assertEqual(provider_request.call_count, 2)
        self.assertEqual([item["name"] for item in result["recipients"]], ["Turik Cardero"])
        recipient = result["recipients"][0]
        self.assertEqual(recipient["role"], "discord_user_mention")
        self.assertEqual(recipient["discordUserId"], user_id)
        self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(recipient))



    def test_sc811_08_full_addressee_field_keeps_kez_and_turik_but_not_usss_leadership_roles(self):
        discord_text = (
            "Верховный суд уведомляет участников дела о вынесении итогового решения "
            "по делу №811.\n"
            "Кому направлено\n"
            "Истцу Itto Divine -соо\n"
            "Ответчикам Walis Makleon и Ismail Immortal "
            "<@368770151736279041> <@727666041504923738>\n"
            "Генеральному прокурору (Офису Генерального прокурора) "
            "<@893205281050353704>\n"
            "Губернатору Sergi Cardero <@437892739007381504> "
            "<@1127294398816862318>\n"
            "Директору FIB Nik Morn -соо\n"
            "Руководству Секретной службы США "
            "(Директору USSS и его заместителям) "
            "<@1409192239611252859> <@767052247837573161>\n"
            "Обжалование: решение может быть обжаловано."
        )
        recipients = service._extract_grounded_task_notice_recipients([{
            "name": "Основное поручение сотруднику из Discord",
            "text": discord_text,
        }])
        people = {item["name"]: item for item in recipients if item["kind"] == "person"}
        self.assertFalse(any(
            item.get("role") == "discord_role_mention" for item in recipients
        ))
        self.assertNotIn("Директор USSS", {item["name"] for item in recipients})
        self.assertNotIn("Заместитель директора USSS", {item["name"] for item in recipients})


        unrelated = service._extract_grounded_task_notice_recipients([{
            "name": "Основное поручение сотруднику из Discord",
            "text": "В тексте упоминаются <@1409192239611252859> и <@767052247837573161>.",
        }])
        self.assertEqual(unrelated, [])

    def test_sc811_03_discord_short_uwedy_includes_director_and_governor_names(self):
        discord_text = (
            "Исковое заявление в Верховный суд: №811 Itto Divine против (VS) "
            "Walis Makleon, Ismail Immortal. "
            "SC-811-03 уведы: Генеральному прокурору "
            "(руководству Офиса Генерального прокурора) "
            "<@&1334854392263741522> <@&1334975899279298591> "
            "Ответчику Ismail Immortal <@727666041504923738> "
            "Истцу Itto Divine - соо Ответчику Walis Makleon "
            "<@368770151736279041> Губернатору штата San-Andreas "
            "Sergi Cardero <@&1334978630291292200> "
            "<@&1334976328927154238> Директору FIB Nik Morn - соо "
            "на руководство ОГП."
        )
        grounded = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": discord_text,
            },
            {
                "name": "SC-811-03.png",
                "text": (
                    "Верховный суд. Определение SC 811/03. "
                    "Директор FIB Nik Moen."
                ),
            },
        ])
        by_name = {
            item["name"]: item for item in grounded if item["kind"] == "person"
        }
        self.assertEqual(
            set(by_name),
            {
                "Ismail Immortal",
                "Itto Divine",
                "Walis Makleon",
                "Sergi Cardero",
                "Nik Morn",
                "Kez Orlov",
            },
        )
        self.assertTrue(all(
            str(item.get("role") or "").startswith("discord_instruction")
            or str(item.get("role") or "") == "discord_role_contact"
            for item in by_name.values()
        ))
        self.assertEqual(by_name["Kez Orlov"]["contactKey"], "general_prosecutor")
        self.assertTrue(all(
            item["name"].casefold() in item["evidence"].casefold()
            for item in by_name.values()
            if item["name"] != "Kez Orlov"
        ))
        self.assertNotIn("FIB Nik", by_name)
        self.assertNotIn("San-Andreas Sergi", by_name)

        source_documents = [
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": discord_text,
            },
            {
                "name": "SC-811-03.png",
                "text": (
                    "Поручить судебным приставам (агентам Секретной службы США / USSS) "
                    "незамедлительно под фиксацию факта уведомления довести настоящее "
                    "определение до Генерального прокурора штата San-Andreas "
                    "(руководства Офиса Генерального прокурора), Советника Губернатора "
                    "Ismail Immortal, истца Itso Divine, ответчика №1 Walis Makleen, "
                    "Губернатора Sergi Cardoso и Директора FIB Nik Moen."
                ),
            },
        ]
        repaired = service._repair_task_instruction_analysis(
            {
                "summary": "Уведомить адресатов из судебного документа.",
                "actions": [],
                "recipients": [
                    {
                        "name": "Itso Divine",
                        "kind": "person",
                        "evidence": "уведомления довести определение до истца Itso Divine",
                    },
                    {
                        "name": "Walis Makleen",
                        "kind": "person",
                        "evidence": "уведомления довести определение до ответчика №1 Walis Makleen",
                    },
                    {
                        "name": "Sergi Cardoso",
                        "kind": "person",
                        "evidence": "уведомления довести определение до Губернатора Sergi Cardoso",
                    },
                    {
                        "name": "Nik Moen",
                        "kind": "person",
                        "evidence": "уведомления довести определение до Директора FIB Nik Moen",
                    },
                    {
                        "name": "Ismail Immortal",
                        "kind": "person",
                        "evidence": "уведомления довести до Советника Губернатора Ismail Immortal",
                    },
                ],
                "uncertainties": [],
            },
            source_documents,
        )
        repaired_names = {
            item["name"] for item in repaired["recipients"] if item.get("kind") == "person"
        }
        self.assertEqual(
            repaired_names,
            {
                "Ismail Immortal",
                "Itto Divine",
                "Walis Makleon",
                "Sergi Cardero",
                "Nik Morn",
                "Kez Orlov",
            },
        )
        self.assertNotIn("Itso Divine", repaired_names)
        self.assertNotIn("Walis Makleen", repaired_names)
        self.assertNotIn("Sergi Cardoso", repaired_names)
        self.assertNotIn("Nik Moen", repaired_names)

    def test_discord_primary_instruction_extracts_notice_names_without_usss_acronym(self):
        message_text = (
            "Оповестить John Smith, Michael Brown и остальных участников "
            "о вынесенном постановлении."
        )
        grounded = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": message_text,
            },
            {
                "name": "court-order.jpg",
                "text": "SUPREME COURT. Case No. SC 811/03. Order dated 24.12.2026.",
            },
        ])
        self.assertEqual(
            [item["name"] for item in grounded],
            ["John Smith", "Michael Brown"],
        )
        self.assertTrue(all(str(item.get("role") or "").startswith("discord_instruction") for item in grounded))
        self.assertTrue(all("Оповестить" in item["evidence"] for item in grounded))

        repaired = service._repair_task_instruction_analysis(
            {
                "summary": "В основном тексте нет прямого указания, кого оповестить.",
                "actions": [],
                "recipients": [],
                "uncertainties": ["Не указано, кого уведомлять."],
            },
            [{"name": "Основное поручение сотруднику из Discord", "text": message_text}],
        )
        self.assertEqual(
            [item["name"] for item in repaired["recipients"]],
            ["John Smith", "Michael Brown"],
        )
        self.assertIn("John Smith", repaired["summary"])
        self.assertIn("Michael Brown", repaired["summary"])
        self.assertEqual(repaired["uncertainties"], [])
        self.assertEqual(repaired["actions"][0]["responsible"], "USSS")
        self.assertEqual(repaired["actions"][0]["timing"], "")
        self.assertNotIn("Незамедлительно", repaired["actions"][0]["title"])

        # The same notification wording in an attachment does not become a
        # staff assignment unless its context expressly assigns it to USSS.
        document_roster = service._extract_grounded_task_notice_recipients([
            {"name": "court-order.jpg", "text": message_text},
        ])
        self.assertEqual(document_roster, [])

        negative_instruction = service._extract_grounded_task_notice_recipients([
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": "Не оповещать John Smith о вынесенном постановлении.",
            },
        ])
        self.assertEqual(negative_instruction, [])

    def test_discord_case_caption_names_do_not_become_recipients_without_addressee_field(self):
        documents = [{
            "name": "Основное поручение сотруднику из Discord",
            "text": (
                "1. Исковое заявление в Окружной суд №829 Itto Divine (206724) против (VS) Прокуратура\n"
                "2. https://forum.example/case/829\n"
                "<@&1334978630291292200> <@&1334976245984657509> <@&1334976328927154238>\n"
                "Истец Itto Divine 206724\n"
                "Ответчик Kez Orlov 181441\n"
                "Ответчик Valery Leontiev 213395\n"
                "Ответчик Walis Makleon 47831"
            ),
        }]
        recipients = service._extract_grounded_task_notice_recipients(documents)
        self.assertEqual(recipients, [])

    def test_discord_message_is_saved_as_the_primary_instruction_for_task_analysis(self):
        employee, _ = self.seed_pending_user()
        bootstrap_status, _ = self.bootstrap()
        self.assertEqual(bootstrap_status, 201)
        user_id = self.approve_registered_user(employee)
        instruction_text = (
            "ПРОВЕРКА ИНТЕГРАЦИИ. Что требуется выполнить: "
            "прочитать приложенную фотографию, определить номер дела и выделить "
            "только прямые поручения сотруднику USSS."
        )
        status, created = self.call("/api/admin/tasks", {
            "title": "ТЕСТ — Discord: сообщение и фотография",
            "description": "Источник: Discord. Сообщение принято для тестирования.",
            "files": [{
                "documentName": "test-court-photo.jpg",
                "fileBase64": base64.b64encode(b"test-image-bytes").decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]
        now = 1234567890
        with service.connect_db() as db:
            db.execute(
                """INSERT INTO discord_intake_events
                   (channel_id, message_id, task_id, instruction_text, status,
                    error_message, created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'ready', '', ?, ?)""",
                ("1585660264290717726", "111111111111111111", task_id, instruction_text, now, now),
            )
            db.execute(
                """INSERT INTO staff_task_notice_analyses
                   (task_id, analysis_json, created_at, created_by)
                   VALUES (?, ?, ?, ?)""",
                (task_id, json.dumps({
                    "sourceDocuments": [{
                        "name": "test-court-photo.jpg",
                        "text": "SUPREME COURT. Case No. SC 811/03. Order dated 24.12.2026.",
                    }],
                }, ensure_ascii=False), now, user_id),
            )

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(login_status, 200, login)
        model_result = {
            "summary": "Проверить реквизиты судебного документа и определить поручения USSS.",
            "actions": [{
                "title": "Проверить документ",
                "detail": "Определить номер дела и прямые поручения.",
                "responsible": "Сотрудник USSS",
                "timing": "",
                "evidence": "определить номер дела и выделить только прямые поручения сотруднику USSS",
            }],
            "recipients": [],
            "uncertainties": [],
        }
        with mock.patch.object(
            service, "_call_task_instruction_model", return_value=model_result
        ) as model:
            result_status, result = self.call(
                f"/api/tasks/{task_id}/instruction-analysis", {"refresh": True}
            )
        self.assertEqual(result_status, 200, result)
        self.assertEqual(result["analysis"]["originalInstruction"], instruction_text)
        self.assertEqual(model.call_args.kwargs["primary_instruction"], instruction_text)
        self.assertEqual(
            model.call_args.args[2][0]["name"],
            "test-court-photo.jpg",
        )

    def test_discord_instruction_is_rendered_from_the_task_card_source_toggle(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('title.textContent = "Что требуется выполнить";', page)
        self.assertIn('const discordInstruction = String(task.discord_instruction || "").trim();', page)
        self.assertIn('discordInstructionText.textContent = discordInstruction;', page)
        self.assertIn('instructionToggle.textContent = "Показать всё";', page)
        self.assertIn('instructionField.value.replaceWith(instructionToggle);', page)
        self.assertNotIn('analysis.originalInstruction', page)
        self.assertIn('summaryHeading.textContent = "Как ИИ понял поручение";', page)
        self.assertIn('toggle.textContent = "Показать всё";', page)
        self.assertIn('body.hidden = true;', page)
        self.assertIn('body.hidden = !expanded;', page)
        self.assertIn('toggle.textContent = expanded ? "Свернуть" : "Показать всё";', page)
        self.assertIn('toggle.setAttribute("aria-expanded", String(expanded));', page)
        self.assertIn('section.append(head, body);', page)
        self.assertIn('body.append(summaryHeading, summary);', page)

    def test_primary_discord_mentions_are_not_recipients_without_a_notice_direction(self):
        documents = [
            {
                "name": "Основное поручение сотруднику из Discord",
                "text": (
                    "Задание по делу №811/08. В переписке упоминается Jared Orlov, "
                    "а также другие участники процесса. Нужно изучить документ и подготовить отчёт."
                ),
            },
            {
                "name": "SC-811-08.png",
                "text": "SUPREME COURT. Судебное определение по делу №811/08.",
            },
        ]
        self.assertEqual(service._extract_grounded_task_notice_recipients(documents), [])

    def test_explicit_names_in_task_field_are_recipients_without_document_notice_clause(self):
        employee, _ = self.seed_pending_user()
        bootstrap_status, _ = self.bootstrap()
        self.assertEqual(bootstrap_status, 201)
        user_id = self.approve_registered_user(employee)
        description = "Lin Fox  Jared Orlov Nero Cardero"
        status, created = self.call("/api/admin/tasks", {
            "title": "DC-828-04",
            "description": description,
            "files": [{
                "documentName": "DC-828-04.txt",
                "fileBase64": base64.b64encode(b"court order without a notice clause").decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(login_status, 200, login)

        model_result = {
            "summary": "Судебное определение по делу DC-828.",
            "actions": [],
            "recipients": [],
            "uncertainties": [],
        }
        with mock.patch.object(service, "_call_task_instruction_model", return_value=model_result):
            result_status, result = self.call(
                f"/api/tasks/{task_id}/instruction-analysis", {"refresh": True}
            )
        self.assertEqual(result_status, 200, result)
        self.assertEqual(
            [item["name"] for item in result["analysis"]["recipients"]],
            ["Lin Fox", "Jared Orlov", "Nero Cardero"],
        )
        for item in result["analysis"]["recipients"]:
            self.assertTrue(item.get("explicitTaskField"))
            self.assertTrue(service._task_instruction_recipient_has_confirmed_identity(item))

        cached_status, cached = self.call(
            f"/api/tasks/{task_id}/instruction-analysis", {"refresh": False}
        )
        self.assertEqual(cached_status, 200, cached)
        self.assertTrue(cached.get("cached"))
        self.assertEqual(
            [item["name"] for item in cached["analysis"]["recipients"]],
            ["Lin Fox", "Jared Orlov", "Nero Cardero"],
        )

    def test_instruction_analysis_repairs_false_negative_when_operative_notice_order_is_present(self):
        source_text = (
            "Поручить судебным приставам (агентам Секретной службы США) незамедлительно "
            "уведомить о вынесении настоящего определения истца Itio Divine, "
            "ответчиков Walis Makleon и Ismail Immortal, Заместителя Генерального "
            "прокурора Valery Loontiev, Федерального прокурора Nero Cardero, "
            "Генерального прокурора Офиса Генерального прокурора, Губернатора "
            "Sergi Cardero и Директора FIB Nik Mora."
        )
        model_result = {
            "summary": "В тексте документа отсутствуют прямые поручения о направлении уведомлений.",
            "actions": [],
            "recipients": [],
            "uncertainties": [
                "В тексте документа отсутствуют прямые поручения о направлении уведомлений, извещений или копий."
            ],
        }
        repaired = service._repair_task_instruction_analysis(
            model_result, [{"name": "zjbfdzP.jpeg", "text": source_text}]
        )
        self.assertIn("прямое поручение", repaired["summary"].lower())
        self.assertEqual(repaired["uncertainties"], [])
        self.assertTrue(repaired["actions"])
        self.assertIn("уведомить", repaired["actions"][0]["evidence"].lower())
        self.assertTrue(repaired["recipients"])

    def test_shared_task_analysis_cannot_be_downgraded_by_a_stale_browser_parser(self):
        employee_one, _ = self.seed_pending_user()
        employee_two, _ = self.seed_pending_user()
        bootstrap_status, _ = self.bootstrap()
        self.assertEqual(bootstrap_status, 201)
        user_one_id = self.approve_registered_user(employee_one)
        user_two_id = self.approve_registered_user(employee_two)
        source_text = (
            "SC/811/03 / Order SUPREME COURT for the State of San Andreas. "
            "Case No. SC/811/03. Определение Верховного суда от 23.12.2026."
        )
        status, created = self.call("/api/admin/tasks", {
            "title": "SC 811/03",
            "description": "Ismail Immortal  Itto Divine  Walis Makleon "
                           "Sergi Cardero Turik Cardero  Nik Morn",
            "files": [{
                "documentName": "zjbfdzP.jpeg",
                "fileBase64": base64.b64encode(source_text.encode("utf-8")).decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_one_id, user_two_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]
        canonical = {
            "documentsRead": 1,
            "documentsTotal": 1,
            "parsed": {
                "caseNumber": "SC 811",
                "court": "Верховный",
                "actDate": "23.12.2026",
                "actNumber": "SC 811/03",
                "documentType": "определение",
            },
            "recipients": [],
            "officeContacts": [],
            "sourceDocuments": [{"name": "zjbfdzP.jpeg", "text": source_text}],
            "ocrVersion": "integration-test",
            "parserVersion": service.TASK_NOTICE_PARSER_VERSION,
        }

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee_one["username"], "password": employee_one["password"]
        })
        self.assertEqual(login_status, 200, login)
        save_status, saved = self.call(
            f"/api/tasks/{task_id}/analysis", {"analysis": canonical}
        )
        self.assertEqual(save_status, 200, saved)
        self.assertEqual(saved["analysis"]["parsed"]["actNumber"], "SC 811/03")

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee_two["username"], "password": employee_two["password"]
        })
        self.assertEqual(login_status, 200, login)
        stale = {
            **canonical,
            "parsed": {**canonical["parsed"], "actNumber": "SK-103"},
            "parserVersion": "",
            "rebuildFromSources": True,
        }
        stale_status, stale_saved = self.call(
            f"/api/tasks/{task_id}/analysis", {"analysis": stale}
        )
        self.assertEqual(stale_status, 200, stale_saved)
        self.assertEqual(stale_saved["analysis"]["parsed"]["actNumber"], "SC 811/03")
        self.assertEqual(stale_saved["analysis"]["parserVersion"], service.TASK_NOTICE_PARSER_VERSION)

        first_get_status, first_get = self.call(f"/api/tasks/{task_id}/analysis")
        self.assertEqual(first_get_status, 200, first_get)
        self.assertEqual(first_get["analysis"]["parsed"]["actNumber"], "SC 811/03")


    def test_wanted_document_expiry_uses_source_date_plus_fifteen_calendar_days(self):
        self.assertEqual(service.wanted_document_expiry("2026-12-25"), ("2026-12-25", "2027-01-09"))
        self.assertEqual(service.wanted_document_expiry("25.12.2026"), ("2026-12-25", "2027-01-09"))
        self.assertEqual(service.wanted_document_expiry("дата не читается"), ("", ""))

    def test_wanted_card_title_removes_legacy_discord_routing_header(self):
        routing_header = (
            "## Розыск — <@486441916091858965> <@1409192239611252859> "
            "<@533986702667153418> <@523877918204755968>"
        )
        self.assertEqual(
            service.wanted_card_display_title(routing_header, {}, ["DC-830-01.pdf"], 17),
            "DC-830-01.pdf",
        )
        self.assertEqual(
            service.wanted_card_display_title(
                routing_header,
                {"persons": [{"fullName": "Floyd Midnight", "staticId": "215267"}]},
                [],
                17,
            ),
            "Floyd Midnight · Статик 215267",
        )
        self.assertEqual(
            service.wanted_card_display_title("Розыск — Floyd Midnight 73519", {}, [], 17),
            "Floyd Midnight",
        )
        self.assertEqual(
            service.wanted_card_display_title("Ориентировка DC-830-01", {}, [], 17),
            "Ориентировка DC-830-01",
        )

    def test_wanted_source_fallback_extracts_only_explicit_discord_fields(self):
        source_text = (
            "Дело: SC-830-01\n"
            "Постановление № DC-830-01\n"
            "Дата документа: 25.12.2026\n"
            "Суд: Superior Court\n"
            "ФИО разыскиваемого: John Smith\n"
            "Срок розыска: 30 дней\n"
            "Статьи: УК SA ст. 15.2 ч. 1\n"
            "Основание розыска: Не явился на слушание\n"
            "Приметы: Чёрная куртка, рост 180 см\n"
            "Действия для USSS: Установить местонахождение"
        )
        fallback = service.wanted_source_fallback_analysis(source_text, "Gemini HTTP 503")
        self.assertIsNotNone(fallback)
        analysis, document_date, expires_on = fallback
        self.assertEqual(document_date, "2026-12-25")
        self.assertEqual(expires_on, "2027-01-09")
        self.assertEqual(analysis["case"]["caseNumber"], "SC-830-01")
        self.assertEqual(analysis["case"]["documentNumber"], "DC-830-01")
        self.assertEqual(analysis["persons"][0]["fullName"], "John Smith")
        self.assertEqual(analysis["persons"][0]["wantedTerm"], "30 дней")
        self.assertEqual(analysis["sourceFacts"]["articles"][0]["article"], "15.2")
        self.assertEqual(analysis["sourceFacts"]["articles"][0]["part"], "1")
        self.assertEqual(analysis["sourceFacts"]["reason"], "Не явился на слушание")
        self.assertIn("John Smith", analysis["sourceMessageText"])
        self.assertEqual(analysis["sourceProvider"], "discord-message-fallback")
        self.assertIsNone(service.wanted_source_fallback_analysis("", "Gemini HTTP 503"))

    def test_wanted_source_fallback_keeps_static_id_and_ignores_discord_mention(self):
        source_text = (
            "## Розыск — <@486441916091858965> <@1409192239611252859> "
            "<@533986702667153418> <@523877918204755968>\n"
            "ФИО разыскиваемого: Floyd Midnight 73519\n"
            "ID карта номер: 215267\n"
            "Срок розыска: 15 дней"
        )
        fallback = service.wanted_source_fallback_analysis(source_text, "Gemini HTTP 503")
        self.assertIsNotNone(fallback)
        analysis, _, _ = fallback
        self.assertEqual(len(analysis["persons"]), 1)
        self.assertEqual(analysis["persons"][0]["fullName"], "Floyd Midnight")
        self.assertEqual(analysis["persons"][0]["staticId"], "215267")
        self.assertNotIn("@486", analysis["persons"][0]["fullName"])
        self.assertNotIn("<@", analysis["sourceMessageText"])

        # A routing-only Discord heading is not a wanted person and carries no Static ID.
        routing_only = (
            "## Розыск — <@486441916091858965> <@1409192239611252859> "
            "<@533986702667153418> <@523877918204755968>"
        )
        self.assertEqual(service.strip_wanted_routing_mentions(routing_only), "")
        self.assertIsNone(service.wanted_source_fallback_analysis(routing_only, "Gemini HTTP 503"))
        self.assertEqual(
            service.normalize_wanted_person_identity(routing_only, "486441916091858965"),
            ("", ""),
        )

        # A Discord mention returned by the model is stripped, not stored as a person or static ID.
        clean_name, clean_static = service.normalize_wanted_person_identity("Floyd Midnight <@486>")
        self.assertEqual(clean_name, "Floyd Midnight")
        self.assertEqual(clean_static, "")

        # A bare suffix is ignored, but an explicitly labelled Static field in Discord is trusted.
        no_identity_number = service.wanted_source_fallback_analysis(
            "ФИО разыскиваемого: Floyd Midnight 73519", "Gemini HTTP 503"
        )
        self.assertEqual(no_identity_number[0]["persons"][0]["fullName"], "Floyd Midnight")
        self.assertEqual(no_identity_number[0]["persons"][0]["staticId"], "")

        explicit_static = service.wanted_source_fallback_analysis(
            "ФИО разыскиваемого: Floyd Midnight 73519\nСтатик: 73519", "Gemini HTTP 503"
        )
        self.assertEqual(explicit_static[0]["persons"][0]["fullName"], "Floyd Midnight")
        self.assertEqual(explicit_static[0]["persons"][0]["staticId"], "73519")
        self.assertEqual(service.extract_wanted_message_static_ids("Static ID: 73519"), ["73519"])
        self.assertEqual(service.extract_wanted_message_static_ids("Static\n73519"), ["73519"])
        self.assertEqual(service.extract_wanted_message_static_ids("Floyd Midnight 73519"), [])
        self.assertEqual(
            service.extract_wanted_message_static_ids("**Static ID:** 73519"),
            ["73519"],
        )
        self.assertEqual(
            service.extract_wanted_message_static_ids("Статик игрока — #73519"),
            ["73519"],
        )
        staff_and_wanted = (
            "ФИО разыскиваемого: Floyd Midnight\n"
            "Статик: 73519\n"
            "Статик агента: 11111"
        )
        self.assertEqual(
            service.extract_wanted_message_static_ids(staff_and_wanted),
            ["73519"],
        )
        multi_person_message = (
            "ФИО разыскиваемого: Floyd Midnight\n"
            "Статик: 73519\n"
            "ФИО разыскиваемого: John Smith\n"
            "Статик: 82461"
        )
        self.assertEqual(
            service.extract_wanted_message_static_ids_for_person(multi_person_message, "Floyd Midnight"),
            ["73519"],
        )
        self.assertEqual(
            service.extract_wanted_message_static_ids_for_person(multi_person_message, "John Smith"),
            ["82461"],
        )
        self.assertEqual(
            service.extract_wanted_source_static_ids("Static: 73519", "ID карта № 215267"),
            ["73519"],
        )
        self.assertEqual(
            service.extract_wanted_source_static_ids("Static: 73519\nStatic: 73520", "ID карта № 215267"),
            ["73519", "73520"],
        )

        id_card = service.wanted_source_fallback_analysis(
            "ФИО разыскиваемого: Floyd Midnight\nID карта номер 215267", "Gemini HTTP 503"
        )
        self.assertEqual(id_card[0]["persons"][0]["staticId"], "215267")

        passport = service.wanted_source_fallback_analysis(
            "ФИО разыскиваемого: Floyd Midnight\nНомер паспорта: 215267", "Gemini HTTP 503"
        )
        self.assertEqual(passport[0]["persons"][0]["staticId"], "215267")

        self.assertEqual(service.extract_wanted_document_static_ids("Floyd Midnight 73519"), [])
        self.assertEqual(service.extract_wanted_document_static_ids("ID карта № 215267"), ["215267"])
        self.assertEqual(service.extract_wanted_document_static_ids("Passport No. 215267"), ["215267"])

    def test_wanted_id_card_number_is_static_for_the_named_person_not_the_order_author(self):
        source_text = (
            "УВЕДОМЛЕНИЕ УПОЛНОМОЧЕННЫМ СОТРУДНИКАМ FIB, LSPD, LSCSD И USSS. "
            "Довожу до Вашего сведения, что по материалам уголовного дела DJA-WM-47831-025 "
            "издан ордер DJA-AS-WM-10 от 24.12.2026 в отношении: Floyd Might — ID-карта №215267. "
            "Ордер предусматривает задержание указанного лица с последующим арестом сроком на пять лет, "
            "с записью о судимости, по статьям 15.1, 15.7 и 17.3 УК, со сложением приоритетов до V. "
            "Заместитель Генерального прокурора штата San-Andreas Walis Makleon — ID-карта №47831"
        )
        self.assertEqual(
            service.extract_wanted_document_static_ids_for_person(source_text, "Floyd Might"),
            ["215267"],
        )
        self.assertEqual(
            service.extract_wanted_document_static_ids_for_person(source_text, "Walis Makleon"),
            ["47831"],
        )
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(source_text, "", "Floyd Might"),
            ["215267"],
        )
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(source_text, "", "Walis Makleon"),
            ["47831"],
        )

        fallback = service.wanted_source_fallback_analysis(source_text, "Gemini HTTP 503")
        self.assertIsNotNone(fallback)
        analysis, _, _ = fallback
        self.assertEqual(
            [(person["fullName"], person["staticId"]) for person in analysis["persons"]],
            [("Floyd Might", "215267")],
        )


    def test_single_wanted_person_uses_detached_passport_number_not_case_number(self):
        document_text = (
            "По материалам дела № 827 в отношении гражданина ранее известного как "
            "Chika Markovkina с паспортом\n"
            "№ 265510, о возмещении вреда."
        )
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(
                "", document_text, "Chika Markovkina",
                allow_single_global_static=True,
            ),
            ["265510"],
        )
        self.assertEqual(
            service.extract_wanted_document_static_ids(document_text),
            ["265510"],
        )

    def test_wanted_person_passport_survives_split_lines_and_other_ids(self):
        document_text = (
            "Дело № 827\n"
            "Chika Markovkina\n"
            "с паспортом\n"
            "№ 265510.\n"
            "Представитель стороны: Jane Doe с паспортом № 771122."
        )
        self.assertEqual(
            service.extract_wanted_document_static_ids_for_person(
                document_text, "Chika Markovkina"
            ),
            ["265510"],
        )
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(
                "", document_text, "Chika Markovkina"
            ),
            ["265510"],
        )

    def test_wanted_discord_id_card_static_takes_priority_over_conflicting_ocr_id(self):
        discord_text = (
            "По материалам дела выдан ордер в отношении: Floyd Might — ID-карта №215267. "
            "Заместитель Генерального прокурора Walis Makleon — ID-карта №47831."
        )
        ocr_text = (
            "Копия паспорта Floyd Might. Номер паспорта 999999. "
            "В другом поле документа указан дополнительный номер."
        )
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(
                discord_text, ocr_text, "Floyd Might"
            ),
            ["215267"],
        )
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(
                discord_text, ocr_text, "Walis Makleon"
            ),
            ["47831"],
        )

    def test_wanted_reanalysis_shows_discord_source_when_gemini_returns_503(self):
        staff, _ = self.seed_pending_user()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        self.approve_registered_user(staff)
        self.cookies = {}
        login_status, logged = self.call("/api/auth/login", {
            "username": staff["username"], "password": staff["password"]
        })
        self.assertEqual(login_status, 200, logged)

        source_text = (
            "Дело: SC-830-01\n"
            "ФИО разыскиваемого: John Smith\n"
            "Срок розыска: 30 дней\n"
            "Статьи: УК SA ст. 15.2 ч. 1"
        )
        now = int(service.time.time())
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO wanted_cases
                   (title, description, source_channel_id, source_message_id, status, created_at)
                   VALUES (?, ?, ?, ?, 'gemini_failed', ?)""",
                ("Розыск — DC-830-01", source_text, "1585955545276485633",
                 "100000000000000211", now),
            )
            case_id = int(cursor.lastrowid)

        with mock.patch.object(
            service.Handler,
            "get_or_create_wanted_analysis",
            autospec=True,
            side_effect=RuntimeError("Gemini API HTTP 503 UNAVAILABLE: high demand"),
        ):
            status, result = self.call(f"/api/wanted/{case_id}/reanalyze", {})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["status"], "source_fallback")
        self.assertEqual(result["person_count"], 1)

        list_status, listed = self.call("/api/wanted")
        self.assertEqual(list_status, 200, listed)
        case = next(item for item in listed["cases"] if item["id"] == case_id)
        self.assertEqual(case["status"], "source_fallback")
        self.assertEqual(case["analysis"]["persons"][0]["fullName"], "John Smith")
        self.assertIn("Дело: SC-830-01", case["analysis"]["sourceMessageText"])
        self.assertIn("HTTP 503", case["error_message"])

    def test_wanted_gemini_overload_retries_same_model_before_success(self):
        overload = urllib.error.HTTPError(
            "https://generativelanguage.googleapis.com/v1beta/models/test:generateContent",
            503, "Service Unavailable", {}, io.BytesIO(b'{"error":{"status":"UNAVAILABLE","message":"high demand"}}'),
        )
        with mock.patch.object(service, "GEMINI_MODEL", "gemini-3.5-flash-lite"), \
             mock.patch.object(service, "GEMINI_WANTED_FALLBACK_MODEL", "gemini-3.8-flash"), \
             mock.patch.object(service, "GEMINI_API_KEY", "test-key"), \
             mock.patch.object(service, "_open_provider_request",
                               side_effect=[overload, io.BytesIO(b'{"candidates":[]}')]) as opener, \
             mock.patch.object(service.time, "sleep") as sleep:
            envelope, model = service.gemini_wanted_generate_content({"contents": []})
        self.assertEqual(model, "gemini-3.5-flash-lite")
        self.assertEqual(envelope, {"candidates": []})
        self.assertEqual(opener.call_count, 2)
        self.assertIn("/gemini-3.5-flash-lite:generateContent", opener.call_args_list[0].args[0].full_url)
        self.assertEqual(sleep.call_count, 1)

    def test_wanted_gemini_overload_falls_back_to_second_gemini_model(self):
        def overload():
            return urllib.error.HTTPError(
                "https://generativelanguage.googleapis.com/v1beta/models/test:generateContent",
                503, "Service Unavailable", {}, io.BytesIO(b'{"error":{"status":"UNAVAILABLE","message":"high demand"}}'),
            )
        with mock.patch.object(service, "GEMINI_MODEL", "gemini-3.5-flash-lite"), \
             mock.patch.object(service, "GEMINI_WANTED_FALLBACK_MODEL", "gemini-3.8-flash"), \
             mock.patch.object(service, "GEMINI_API_KEY", "test-key"), \
             mock.patch.object(service, "_open_provider_request",
                               side_effect=[overload(), overload(), overload(), io.BytesIO(b'{"candidates":[]}')]) as opener, \
             mock.patch.object(service.time, "sleep"):
            envelope, model = service.gemini_wanted_generate_content({"contents": []})
        self.assertEqual(model, "gemini-3.8-flash")
        self.assertEqual(opener.call_count, 4)
        self.assertIn("/gemini-3.8-flash:generateContent", opener.call_args_list[-1].args[0].full_url)
        self.assertEqual(envelope, {"candidates": []})

    def test_wanted_gemini_quota_error_does_not_retry_or_switch_models(self):
        quota_error = urllib.error.HTTPError(
            "https://generativelanguage.googleapis.com/v1beta/models/test:generateContent",
            429, "Too Many Requests", {}, io.BytesIO(b'{"error":{"status":"RESOURCE_EXHAUSTED","message":"quota exceeded"}}'),
        )
        with mock.patch.object(service, "GEMINI_API_KEY", "test-key"), \
             mock.patch.object(service, "_open_provider_request", side_effect=quota_error) as opener, \
             mock.patch.object(service.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "HTTP 429"):
                service.gemini_wanted_generate_content({"contents": []})
        self.assertEqual(opener.call_count, 1)
        sleep.assert_not_called()

    def test_wanted_gemini_error_detail_preserves_provider_http_reason(self):
        body = json.dumps({
            "error": {
                "code": 429,
                "status": "RESOURCE_EXHAUSTED",
                "message": "Gemini request quota exceeded"
            }
        }).encode("utf-8")
        error = urllib.error.HTTPError(
            "https://generativelanguage.googleapis.com/v1beta/models/test:generateContent",
            429,
            "Too Many Requests",
            {},
            io.BytesIO(body),
        )
        detail = service.wanted_gemini_error_detail(error)
        self.assertIn("HTTP 429", detail)
        self.assertIn("RESOURCE_EXHAUSTED", detail)
        self.assertIn("quota exceeded", detail)

    def test_wanted_reanalysis_reuses_vds_files_and_returns_person_cards(self):
        staff, _ = self.seed_pending_user()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        self.approve_registered_user(staff)
        self.cookies = {}
        login_status, logged = self.call("/api/auth/login", {
            "username": staff["username"], "password": staff["password"]
        })
        self.assertEqual(login_status, 200, logged)

        service.TASK_DOCUMENTS_PATH.mkdir(parents=True, exist_ok=True)
        storage_name = "wanted-" + uuid.uuid4().hex + ".pdf"
        stored_file = service.TASK_DOCUMENTS_PATH / storage_name
        stored_file.write_bytes(b"%PDF-1.7 saved source")
        now = int(service.time.time())
        source_date, expiry = service.wanted_document_expiry(service.date.today().isoformat())
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO wanted_cases
                   (title, description, source_channel_id, source_message_id, source_url,
                    forwarded_by, source_timestamp, document_date, expires_on, status, created_at)
                   VALUES (?, '', ?, ?, ?, ?, '', ?, ?, 'gemini_failed', ?)""",
                ("Розыск — тест", "1585955545276485633", "100000000000000111",
                 "https://discord.com/channels/1/2/3", "Officer One", source_date, expiry, now),
            )
            case_id = int(cursor.lastrowid)
            db.execute(
                """INSERT INTO wanted_case_documents
                   (wanted_case_id, document_name, document_storage_name,
                    document_mime_type, document_size, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (case_id, "court-order.pdf", storage_name, "application/pdf", stored_file.stat().st_size, now),
            )

        analysis = {
            "case": {"documentDate": source_date, "documentNumber": "DC-830-01"},
            "persons": [{"fullName": "John Smith", "status": "Прямо объявлен в розыск"}],
            "reviewNotes": [],
            "sourceDocuments": [{"name": "court-order.pdf", "text": "Полный исходный текст"}],
        }
        def persist_test_analysis(handler, requested_case_id, force=False):
            with service.connect_db() as db:
                db.execute(
                    """UPDATE wanted_cases
                       SET analysis_json = ?, source_files_hash = ?, document_date = ?,
                           expires_on = ?, status = 'ready', error_message = '', analyzed_at = ?
                       WHERE id = ?""",
                    (json.dumps(analysis, ensure_ascii=False), "test-source-hash",
                     source_date, expiry, now, requested_case_id),
                )
            return {"analysis": analysis, "cached": False, "source_provider": "gemini"}

        with mock.patch.object(
            service.Handler,
            "get_or_create_wanted_analysis",
            autospec=True,
            side_effect=persist_test_analysis,
        ) as analyze:
            status, result = self.call(f"/api/wanted/{case_id}/reanalyze", {})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["person_count"], 1)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(analyze.call_args.args[1], case_id)
        self.assertTrue(analyze.call_args.kwargs["force"])
        self.assertTrue(stored_file.is_file())

        list_status, listed = self.call("/api/wanted")
        self.assertEqual(list_status, 200, listed)
        self.assertEqual(listed["cases"][0]["analysis"]["persons"][0]["fullName"], "John Smith")
        self.assertEqual(listed["cases"][0]["status"], "ready")

    def test_wanted_case_list_requires_approved_staff_and_returns_structured_gemini_analysis(self):
        status, _ = self.call("/api/wanted")
        self.assertEqual(status, 401)

        staff, _ = self.seed_pending_user()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        self.approve_registered_user(staff)
        self.cookies = {}
        status, logged = self.call("/api/auth/login", {
            "username": staff["username"], "password": staff["password"]
        })
        self.assertEqual(status, 200, logged)

        analysis = {
            "case": {"caseNumber": "SC/811/03", "documentNumber": "DC-811", "summary": "Проверка дела."},
            "persons": [{
                "fullName": "John Smith 73519",
                "staticId": "73519",
                "status": "объявлен в розыск",
                "requestedPunishment": "",
                "imposedPunishment": "5 лет",
                "maximumPenalty": "10 лет",
                "articles": []
            }],
            "reviewNotes": ["Сверить точное основание розыска."],
            "sourceDocuments": [{
                "name": "order.pdf",
                "text": "ФИО разыскиваемого: John Smith 73519\nID-карта номер: 215267"
            }],
            "sourceMessageText": (
                "## Розыск — <@486441916091858965> <@1409192239611252859> "
                "<@533986702667153418> <@523877918204755968>\n"
                "ФИО разыскиваемого: John Smith 73519"
            ),
        }
        now = int(service.time.time())
        today = service.date.today()
        active_expiry = (today + service.timedelta(days=15)).isoformat()
        expired_source_date = (today - service.timedelta(days=16)).isoformat()
        expired_on = (today - service.timedelta(days=1)).isoformat()
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO wanted_cases
                   (title, description, source_channel_id, source_message_id, source_url,
                    forwarded_by, source_timestamp, document_date, expires_on, status,
                    source_files_hash, analysis_json, error_message, created_at, analyzed_at)
                   VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, 'ready', 'hash', ?, '', ?, ?)""",
                (
                    "## Розыск — <@486441916091858965> <@1409192239611252859> <@533986702667153418> <@523877918204755968>",
                    "Статик: 73519",
                    "1585955545276485633",
                    "100000000000000001",
                    "https://discord.com/channels/1/2/3",
                    "Officer One",
                    today.isoformat(),
                    active_expiry,
                    json.dumps(analysis, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            case_id = int(cursor.lastrowid)

        with service.connect_db() as db:
            db.execute(
                """INSERT INTO wanted_cases
                   (title, description, source_channel_id, source_message_id,
                    source_timestamp, document_date, expires_on, status,
                    source_files_hash, analysis_json, created_at)
                   VALUES ('Устаревший розыск', '', ?, ?, '', ?, ?, 'ready', 'old-hash', '{}', ?)""",
                ("1585955545276485633", "100000000000000002", expired_source_date, expired_on, now),
            )
        status, result = self.call("/api/wanted")
        self.assertEqual(status, 200, result)
        self.assertEqual(len(result["cases"]), 1)
        self.assertEqual(result["cases"][0]["id"], case_id)
        self.assertEqual(result["cases"][0]["analysis"]["persons"][0]["fullName"], "John Smith")
        self.assertEqual(result["cases"][0]["analysis"]["persons"][0]["staticId"], "73519")
        self.assertEqual(result["cases"][0]["title"], "John Smith · Статик 73519")
        self.assertNotIn("<@", result["cases"][0]["analysis"]["sourceMessageText"])
        self.assertNotIn("Розыск", result["cases"][0]["analysis"]["sourceMessageText"])
        with service.connect_db() as db:
            saved_title = db.execute(
                "SELECT title FROM wanted_cases WHERE id = ?", (case_id,)
            ).fetchone()["title"]
        self.assertEqual(saved_title, "John Smith · Статик 73519")
        self.assertEqual(result["cases"][0]["expires_on"], active_expiry)
        self.assertNotIn("sourceDocuments", result["cases"][0]["analysis"])



    def test_wanted_cards_recover_id_card_static_from_original_discord_intake_text(self):
        staff, _ = self.seed_pending_user()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        self.approve_registered_user(staff)
        self.cookies = {}
        login_status, logged = self.call("/api/auth/login", {
            "username": staff["username"], "password": staff["password"]
        })
        self.assertEqual(login_status, 200, logged)

        now = int(service.time.time())
        today = service.date.today()
        expires = (today + service.timedelta(days=15)).isoformat()
        source_text = (
            "УВЕДОМЛЕНИЕ УПОЛНОМОЧЕННЫМ СОТРУДНИКАМ FIB, LSPD, LSCSD И USSS. "
            "По материалам дела DJA-WM-47831-025 издан ордер DJA-AS-WM-10 "
            "от 24.12.2026 в отношении: Floyd Might — ID-карта №215267. "
            "Ордер предусматривает задержание. "
            "Заместитель Генерального прокурора Walis Makleon — ID-карта №47831."
        )
        analysis = {
            "case": {"documentDate": today.isoformat(), "documentNumber": "DJA-AS-WM-10"},
            "persons": [{
                "fullName": "Floyd Might",
                "staticId": "",
                "status": "объявлен в розыск",
                "articles": [],
            }],
            "reviewNotes": [],
            "sourceDocuments": [],
        }
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO wanted_cases
                   (title, description, source_channel_id, source_message_id,
                    source_timestamp, document_date, expires_on, status,
                    source_files_hash, analysis_json, created_at, analyzed_at)
                   VALUES (?, ?, ?, ?, '', ?, ?, 'ready', '', ?, ?, ?)""",
                (
                    "Floyd Might", "Источник: Discord; исходный текст хранится в событии приёма.",
                    "1585955545276485633", str(now) + "101",
                    today.isoformat(), expires,
                    json.dumps(analysis, ensure_ascii=False), now, now,
                ),
            )
            case_id = int(cursor.lastrowid)
            db.execute(
                """INSERT INTO discord_intake_events
                   (channel_id, message_id, task_id, wanted_case_id, instruction_text,
                    status, error_message, created_at, updated_at)
                   VALUES (?, ?, NULL, ?, ?, 'completed', '', ?, ?)""",
                (
                    "1585955545276485633", str(now) + "101", case_id, source_text, now, now
                ),
            )

        with service.connect_db() as db:
            saved_event = db.execute(
                """SELECT instruction_text FROM discord_intake_events
                   WHERE wanted_case_id = ? AND instruction_text <> ''""",
                (case_id,),
            ).fetchone()
        self.assertIsNotNone(saved_event)
        self.assertEqual(saved_event["instruction_text"], source_text)
        self.assertEqual(
            service.extract_wanted_static_ids_for_person(source_text, "", "Floyd Might"),
            ["215267"],
        )

        extraction_calls = []
        original_extractor = service.extract_wanted_static_ids_for_person

        def capture_extraction(*args, **kwargs):
            extracted = original_extractor(*args, **kwargs)
            extraction_calls.append((args, kwargs, extracted))
            return extracted

        with mock.patch.object(
            service, "extract_wanted_static_ids_for_person", side_effect=capture_extraction
        ):
            status, result = self.call("/api/wanted")
        self.assertEqual(status, 200, result)
        card = next(item for item in result["cases"] if int(item["id"]) == case_id)
        self.assertEqual(card["analysis"]["persons"][0]["fullName"], "Floyd Might")
        matching_calls = [
            entry for entry in extraction_calls
            if len(entry[0]) >= 3 and entry[0][2] == "Floyd Might"
        ]
        self.assertTrue(matching_calls, extraction_calls)
        self.assertEqual(matching_calls[-1][2], ["215267"], matching_calls[-1])
        self.assertEqual(card["analysis"]["persons"][0]["staticId"], "215267")


class TestMajesticEagleWatermark(unittest.TestCase):
    def test_task_header_uses_supplied_eagle_emblem_as_transparent_visual_watermark(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn("background-image: url(\"data:image/webp;base64,", page)
        self.assertIn("mix-blend-mode: screen;", page)
        self.assertIn("background-size: auto 148%;", page)
        self.assertIn("body.has-session #view-tasks .task-page-head::after", page)


    def test_wanted_person_card_shows_static_and_grounded_sentence_beside_name(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn(".wanted-person-heading", page)
        self.assertIn(".wanted-person-inline-meta", page)
        self.assertIn('addWantedMeta("Static", String(person.staticId || "").trim() || "не указан");', page)
        self.assertIn('addWantedMeta("Срок", sentenceValue || "Не указан в документе", sentenceKind);', page)
        self.assertIn('const sentenceValue = String(person.imposedPunishment || person.requestedPunishment || person.maximumPenalty || "").trim();', page)
        self.assertIn('"назначено судом"', page)
        self.assertIn('"запрошено"', page)
        self.assertIn('"максимальная санкция"', page)
        self.assertNotIn('addField(fields, "Статик", person.staticId);', page)


    def test_wanted_gemini_analysis_maps_discord_static_per_person(self):
        source_text = (
            "ФИО разыскиваемого: Floyd Midnight\n"
            "Статик: 73519\n"
            "Статик агента: 11111"
        )
        self.assertEqual(
            service.extract_wanted_message_static_ids_for_person(source_text, "Floyd Midnight"),
            ["73519"],
        )
        self.assertEqual(
            service.extract_wanted_message_static_ids(source_text),
            ["73519"],
        )

    def test_global_wanted_alerts_match_reference_and_render_one_card_per_person_on_all_staff_views(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="wantedAlertStack"', page)
        self.assertIn("position: fixed;", page)
        self.assertIn("left: clamp(12px, 1.4vw, 22px);", page)
        self.assertIn("grid-template-columns: 76px minmax(0, 1fr) 252px;", page)
        self.assertIn('"В РОЗЫСКЕ"', page)
        self.assertIn('"СТАТИК: "', page)
        self.assertIn('"Ордер № "', page)
        self.assertNotIn('"СТАТЬИ:"', page)
        self.assertNotIn('articles.className = "wanted-alert-pill wanted-alert-pill--articles";', page)
        self.assertNotIn('siren.className = "wanted-alert-siren";', page)
        self.assertIn('card.append(main, side);', page)
        self.assertIn('"СРОК:"', page)
        self.assertIn('"ОСТАЛОСЬ "', page)
        self.assertIn('openButton.textContent = "▣  ОТКРЫТЬ ДЕЛО";', page)
        self.assertIn("function wantedAlertModels(cases)", page)
        self.assertIn("persons.forEach((person, personIndex)", page)
        self.assertIn("function renderWantedAlerts(cases)", page)
        self.assertIn('await api("/api/wanted")', page)
        self.assertIn("void refreshWantedAlerts();", page)
        self.assertIn("async function openWantedAlertCase(caseId, personIndex)", page)
        self.assertIn("return loadWantedCases();", page)
        self.assertIn('card.dataset.wantedCaseId = String(item.id || "");', page)
        self.assertIn("width: min(260px, calc(100vw - 24px));", page)
        self.assertIn("grid-template-columns: minmax(0, 1fr);", page)
        self.assertIn("width: min(1536px, calc(100% - 64px));", page)
        self.assertIn("margin-left: auto;", page)
        self.assertIn("margin-right: auto;", page)
        self.assertIn("width: min(220px, max(0px, calc((100vw - 1536px) / 2 - 32px)));", page)
        self.assertIn("@media (min-width: 1600px)", page)
        self.assertIn(".wanted-alert-name { font-size: clamp(7px, .65vw, 11px); }", page)
        self.assertIn('function wantedAlertDayWord(days)', page)
        self.assertIn('"ОСТАЛОСЬ " + daysLeft + " " + wantedAlertDayWord(daysLeft)', page)
        self.assertIn('"ИСТЕКАЕТ СЕГОДНЯ"', page)
        self.assertIn('"СРОК НЕ УКАЗАН"', page)
        self.assertNotIn('text: "АКТИВЕН"', page)
        self.assertIn("personCard.dataset.wantedPersonIndex", page)
        self.assertIn('"СРОК НЕ УКАЗАН"', page)
        self.assertIn("30 * 1000", page)
        self.assertIn("clearWantedAlerts();", page)


    def test_manual_task_notice_recipients_survive_source_rebuilds_and_exceed_ai_recipient_limit(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        old_db_path = service.DB_PATH
        old_documents_path = service.TASK_DOCUMENTS_PATH
        self.addCleanup(setattr, service, "DB_PATH", old_db_path)
        self.addCleanup(setattr, service, "TASK_DOCUMENTS_PATH", old_documents_path)
        service.DB_PATH = pathlib.Path(temporary.name) / "manual-notices.sqlite3"
        service.TASK_DOCUMENTS_PATH = pathlib.Path(temporary.name) / "documents"
        service.init_db()
        now = int(service.time.time())
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO users
                   (username, display_name, password_hash, created_at, first_name, last_name,
                    rp_name, static_id, status, role, reviewed_at, reviewed_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', 'admin', ?, NULL)""",
                ("manual_notice_test", "Manual Notice Test", service.password_hash("ManualNotice-Test-Password"),
                 now, "Manual", "Notice", "Manual Notice", "MANUAL-TEST", now),
            )
            user_id = int(cursor.lastrowid)
        storage_name = "manual-notice-" + uuid.uuid4().hex + ".txt"
        with service.connect_db() as db:
            cursor = db.execute(
                """INSERT INTO staff_tasks
                   (title, description, document_name, document_storage_name,
                    document_mime_type, document_size, created_by, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                ("Manual recipients test", "", "case.txt", storage_name,
                 "text/plain", 0, user_id, now),
            )
            task_id = int(cursor.lastrowid)
            db.execute(
                """INSERT INTO staff_task_assignments (task_id, user_id, assigned_at)
                   VALUES (?, ?, ?)""",
                (task_id, user_id, now),
            )

        def alpha_suffix(value):
            result = ""
            value += 1
            while value:
                value, remainder = divmod(value - 1, 26)
                result = chr(97 + remainder) + result
            return result

        manual_names = [
            "Person" + alpha_suffix(index) + " Name" + alpha_suffix(index)
            for index in range(105)
        ]
        analysis = {
            "documentsRead": 1,
            "documentsTotal": 1,
            "parsed": {"caseNumber": "SC 811", "actNumber": "SC 811/08"},
            "recipients": ["Itto Divine"],
            "officeContacts": [],
            "sourceDocuments": [{"name": "case.txt", "text": "Decision SC 811"}],
            "parserVersion": service.TASK_NOTICE_PARSER_VERSION,
        }
        handler = service.Handler.__new__(service.Handler)
        first = handler.save_task_notice_analysis(
            task_id, user_id,
            {**analysis, "manualNoticeRecipients": manual_names, "rebuildFromSources": True},
        )
        self.assertEqual(len(first["analysis"]["manualNoticeRecipients"]), 105)

        rebuilt = handler.save_task_notice_analysis(
            task_id, user_id,
            {**analysis, "manualNoticeRecipients": [], "rebuildFromSources": True},
        )
        self.assertEqual(rebuilt["analysis"]["manualNoticeRecipients"], manual_names)

        loaded = handler.get_task_notice_analysis(task_id, user_id)
        self.assertEqual(loaded["analysis"]["manualNoticeRecipients"], manual_names)
        with service.connect_db() as db:
            summary = handler.task_notice_summaries(db, [task_id])[task_id]
        self.assertEqual(summary["notice_count"], 106)

    def test_manual_task_notice_names_are_normalized_and_invalid_names_are_rejected(self):
        normalized = service.Handler.normalize_task_notice_analysis({
            "documentsRead": 1,
            "documentsTotal": 1,
            "parsed": {},
            "recipients": [],
            "manualNoticeRecipients": [
                "  Daniil   Cobalt  ",
                "Turik Cardero",
                "single",
                "Secret Service",
                "Daniil Cobalt",
            ],
        })
        self.assertEqual(
            normalized["manualNoticeRecipients"],
            ["Daniil Cobalt", "Turik Cardero"],
        )


class SeattleAssistantRetrievalTests(unittest.TestCase):
    def test_every_assistant_request_uses_seattle_as_sole_source(self):
        self.assertEqual(service._seattle_source_scope("По игровым законам Seattle — какие полномочия USSS?"), "primary")
        self.assertEqual(service._seattle_source_scope("Сравни два порядка действий."), "primary")
        self.assertEqual(service._seattle_source_scope("Сотрудник USSS сопровождает губернатора."), "primary")
        self.assertEqual(service._seattle_source_scope("Как оформить задержание?"), "primary")

    def documents(self):
        return [
            {
                "document_id": 2044093,
                "title": "Закон о деятельности Секретной Службы Соединенных Штатов Америки",
                "source_url": "https://docossum.com/legal/seattle/document/2044093",
                "content": (
                    "Глава III. Полномочия Секретной Службы\n"
                    "Статья 6. Права Секретной Службы\n"
                    "ч. 1 Секретная Служба вправе требовать от граждан и сотрудников государственных структур "
                    "держать дистанцию в 5 метров от объекта защитной миссии.\n"
                    "Статья 7. Обязанности Секретной Службы\n"
                    "ч. 1 Секретная Служба обязана обеспечивать безопасность объектов государственной охраны."
                ),
            },
            {
                "document_id": 2044102,
                "title": "Закон о деятельности Экстренной Медицинской Службы",
                "source_url": "https://docossum.com/legal/seattle/document/2044102",
                "content": (
                    "Глава I. Общие положения\n"
                    "Статья 1. Основные положения\n"
                    "Экстренная медицинская служба оказывает медицинскую помощь гражданам."
                ),
            },
        ]

    def test_seattle_retrieval_returns_exact_article_and_source_metadata(self):
        matches = service.seattle_legal_matches(
            "Какие полномочия USSS требовать от граждан держать дистанцию 5 метров от объекта охраны?",
            documents=self.documents(),
            limit=4,
        )
        self.assertTrue(matches)
        first = matches[0]
        self.assertEqual(first["document_id"], 2044093)
        self.assertEqual(first["article"], "Статья 6")
        self.assertEqual(first["chapter"], "Глава III. Полномочия Секретной Службы")
        self.assertIn("дистанцию в 5 метров", first["excerpt"])
        self.assertEqual(first["source_url"], "https://docossum.com/legal/seattle/document/2044093")

    def test_seattle_chunks_are_separate_from_existing_majestic_article_matches(self):
        matches = service.seattle_legal_matches(
            "Полномочия Секретной Службы требовать дистанцию 5 метров",
            documents=self.documents(),
        )
        self.assertTrue(matches)
        self.assertNotIn("category", matches[0])
        self.assertIn("citation_id", matches[0])
        self.assertEqual(matches[0]["document_id"], 2044093)

    def test_model_cannot_cite_a_seattle_source_that_was_not_retrieved(self):
        sources = service.seattle_legal_matches(
            "Полномочия USSS дистанция 5 метров",
            documents=self.documents(),
        )
        result = service._validate_local_model_result(
            {
                "quick_reply": "Сначала проверь границы охраняемого объекта.",
                "steps": [{"title": "Проверь", "detail": "Убедись, что место относится к объекту защитной миссии."}],
                "selected_references": [],
                "selected_seattle_sources": [
                    {"citation_id": sources[0]["citation_id"], "reason": "Найденное игровое правило."},
                    {"citation_id": "2044112:article:999", "reason": "Вымышленная статья."},
                ],
            },
            [],
            situation="Полномочия USSS дистанция 5 метров",
            seattle_sources=sources,
        )
        self.assertIsNotNone(result)
        self.assertEqual(len(result["selected_seattle_sources"]), 1)
        self.assertEqual(result["selected_seattle_sources"][0]["citation_id"], sources[0]["citation_id"])

    def test_gemini_receives_seattle_candidates_as_a_separate_source_collection(self):
        sources = service.seattle_legal_matches(
            "Полномочия USSS дистанция 5 метров",
            documents=self.documents(),
        )
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            "choices": [{
                "message": {
                    "content": json.dumps({
                        "quick_reply": "Сначала проверь границы охраняемого объекта.",
                        "steps": [{"title": "Проверь объект", "detail": "Уточни, относится ли место к объекту защитной миссии."}],
                        "selected_references": [],
                        "selected_seattle_sources": [
                            {"citation_id": sources[0]["citation_id"], "reason": "Источник прямо описывает дистанцию 5 метров."}
                        ],
                    })
                }
            }]
        }).encode("utf-8")
        with (
            mock.patch.object(service, "GEMINI_ENABLED", True),
            mock.patch.object(service, "GEMINI_API_KEY", "gemini-test-key"),
            mock.patch.object(service, "SAMBANOVA_API_KEY", ""),
            mock.patch.object(service, "GROQ_API_KEY", ""),
            mock.patch.object(service, "LOCAL_LLM_ENABLED", False),
            mock.patch.object(service, "_open_provider_request", return_value=response) as open_request,
        ):
            validated = service._call_local_language_model(
                "Полномочия USSS дистанция 5 метров",
                {},
                [],
                seattle_sources=sources,
                seattle_scope="primary",
            )
        self.assertIsNotNone(validated)
        self.assertEqual(validated["selected_seattle_sources"][0]["citation_id"], sources[0]["citation_id"])
        request = open_request.call_args.args[0]
        payload = json.loads(request.data.decode("utf-8"))
        user_payload = json.loads(payload["messages"][1]["content"])
        self.assertIn("candidate_legal_articles", user_payload)
        self.assertEqual(user_payload["candidate_legal_articles"], [])
        self.assertIn("candidate_seattle_sources", user_payload)
        self.assertNotIn("Миранду", payload["messages"][0]["content"])
        self.assertEqual(user_payload["candidate_seattle_sources"][0]["citation_id"], sources[0]["citation_id"])
        self.assertEqual(user_payload["seattle_source_scope"], "primary")
        self.assertEqual(user_payload["active_legal_relationships"], [])
        self.assertIn("source_url", user_payload["candidate_seattle_sources"][0])


if __name__ == "__main__":
    unittest.main()
