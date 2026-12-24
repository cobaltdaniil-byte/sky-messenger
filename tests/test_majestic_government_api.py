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
        staff, _ = self.register()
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
        with mock.patch.object(service, "LOCAL_LLM_ENABLED", False):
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

    def test_notice_builder_refreshes_sender_profile_after_each_login(self):
        page = (pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn('window.dispatchEvent(new CustomEvent("majestic:staff-session-ready"', page)
        self.assertIn('window.addEventListener("majestic:staff-session-ready"', page)
        self.assertIn('window.addEventListener("majestic:staff-session-cleared"', page)
        self.assertIn("applyStaffProfile(existingProfile)", page)
        self.assertIn("const senderName = rpName || fullName || displayName;", page)
        self.assertIn('const staticId = String(profile.staticId || "").trim();', page)
        self.assertIn("if (id === 'agent' || id === 'staticId') return;", page)

    def test_registration_password_confirmation_and_local_assistant(self):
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
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["engine"], "local-legal-rules-v4-lexicon-context")
        self.assertTrue(answer["quick_reply"])
        self.assertLessEqual(len(answer["references"]), 2)
        self.assertLessEqual(len(answer["legal_window"]["articles"]), 2)
        self.assertEqual(answer["scenario"]["key"], "violence_or_threat")
        self.assertGreaterEqual(len(answer["employee_plan"]), 5)
        self.assertIn("Представься и покажи удостоверение", [step["title"] for step in answer["employee_plan"]])
        self.assertIn("checks_to_verify", answer)
        self.assertNotIn("follow_up_question", answer)
        self.assertIn("локальный правовой модуль не нашёл достаточно точного совпадения", answer["answer"].lower())
        self.assertIn("ПРОВЕРЬ НА МЕСТЕ", answer["answer"])
        self.assertNotIn("РЕЖИМ РАБОТЫ", answer["answer"])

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
        employee, registration = self.register()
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



    def test_task_history_uses_case_number_and_minimal_admin_summary(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        staff_page = (root / "index.html").read_text(encoding="utf-8")
        admin_page = (root / "admin.html").read_text(encoding="utf-8")

        self.assertIn('title.textContent = task.notice_number || "НОМЕР НЕ РАСПОЗНАН";', staff_page)
        self.assertIn("cardTitle.textContent = parsed.actNumber;", staff_page)
        self.assertIn("noticePanel.hidden = completed;", staff_page)
        self.assertIn("if (!task.completed_at) return;", staff_page)
        self.assertNotIn("taskDate(task.completed_at)", staff_page)
        self.assertIn('title.textContent = task.notice_number || "НОМЕР НЕ РАСПОЗНАН";', admin_page)
        self.assertIn("card.append(title,meta,actions);", admin_page)
        self.assertNotIn("card.append(title,meta,description,attachments,actions);", admin_page)
        self.assertIn("ЗАКРЫТО ДЛЯ ВСЕХ ПОСЛЕ ПЕРВОГО ВЫПОЛНЕНИЯ", admin_page)

    def test_completed_staff_history_hides_ocr_details_and_admin_tasks_keep_edit_button(self):
        root = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"
        staff_page = (root / "index.html").read_text(encoding="utf-8")
        admin_page = (root / "admin.html").read_text(encoding="utf-8")

        self.assertIn("noticePanel.hidden = completed;", staff_page)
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
        self.assertIn('String(item.kind || "").toLowerCase() !== "person"', page)
        self.assertIn("const noticeRecipients = getConfirmedTaskNoticeRecipients(result);", page)
        self.assertIn("noticeRecipients.forEach((name,index) =>", page)
        self.assertIn("void lookupPersonNumbers(noticeRecipients)", page)
        self.assertIn("Подтверждённых адресатов:", page)
        self.assertIn("Круг адресатов — нужно уточнить конкретных лиц", page)
        self.assertIn("Персональные карточки для этой группы не создаются", page)
        self.assertIn("if (!instructionAnalysisReady)", page)
        self.assertNotIn("result.recipients.forEach((name,index) =>", page)
        self.assertNotIn("void lookupPersonNumbers(result.recipients)", page)

    def test_personal_task_description_collapses_and_can_expand(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn(".task-card-description.is-collapsed", page)
        self.assertIn(".task-card-description.is-expanded", page)
        self.assertIn(".task-card-description-toggle", page)
        self.assertIn('descriptionToggle.textContent = "Развернуть";', page)
        self.assertIn('descriptionToggle.textContent = expanded ? "Свернуть" : "Развернуть";', page)
        self.assertIn('descriptionToggle.setAttribute("aria-expanded", String(expanded));', page)
        self.assertIn("card.append(head,description,descriptionToggle,meta,taskMain,cardActions);", page)

    def test_task_analysis_collapses_but_notifications_remain_a_separate_visible_block(self):
        page = (pathlib.Path(__file__).resolve().parents[1]
                / "deploy" / "majestic-government" / "index.html").read_text(encoding="utf-8")
        self.assertIn(".task-notice-analysis-details.is-collapsed", page)
        self.assertIn(".task-notice-analysis-details.is-expanded", page)
        self.assertNotIn(".task-notice-content.is-collapsed", page)
        self.assertIn(".task-notice-generated-block", page)
        self.assertIn('notificationsTitle.textContent = "Подготовленные уведомления";', page)
        self.assertIn('noticeExpandToggle.textContent = "Показать всё";', page)
        self.assertIn('noticeExpandToggle.textContent = expanded ? "Свернуть" : "Показать всё";', page)
        self.assertIn('noticeExpandToggle.setAttribute("aria-controls", noticeContent.id);', page)
        self.assertIn('const details = noticeContent.querySelector(".task-notice-analysis-details");', page)
        self.assertIn('toggle.setAttribute("aria-controls", content.id);', page)
        self.assertIn("content.append(analysisDetails, toggle, notificationsBlock);", page)
        self.assertIn('noticeExpandToggle.hidden = true;', page)
        self.assertIn("syncTaskNoticeExpansion(panel, analysisDetails);", page)
        self.assertIn('const needsToggle = content.scrollHeight > 222;', page)
        self.assertIn("notificationsBlock.append(copyAll, recipientGrid);", page)
        self.assertIn('noticeExpandToggle.setAttribute("aria-expanded", String(expanded));', page)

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

    def test_one_assignee_completes_shared_task_for_all_assignees(self):
        employee_one, _ = self.register()
        employee_two, _ = self.register()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        admin_cookie = self.cookies.get("mg_admin_session")
        one_id = self.approve_registered_user(employee_one)
        self.approve_registered_user(employee_two)

        source = b"%PDF-1.4\\n% Shared task completion test\\n%%EOF"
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
        self.assertEqual(completed["completed_count"], 2)
        status, inbox_one_after = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_one_after)
        self.assertEqual(inbox_one_after["pending_count"], 0)
        self.assertEqual(len(inbox_one_after["tasks"]), 1)
        self.assertIsNotNone(inbox_one_after["tasks"][0]["completed_at"])
        self.assertEqual(inbox_one_after["tasks"][0]["notice_number"], "DC-829")
        self.assertEqual(inbox_one_after["tasks"][0]["notice_count"], 5)

        self.cookies = {"mg_admin_session": admin_cookie}
        status, admin_tasks = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, admin_tasks)
        self.assertEqual(admin_tasks["tasks"][0]["assigned_count"], 2)
        self.assertEqual(admin_tasks["tasks"][0]["completed_count"], 2)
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
        self.assertEqual(len(inbox_two["tasks"]), 1)
        self.assertIsNotNone(inbox_two["tasks"][0]["completed_at"])

        # A second click is safe and cannot reopen or duplicate the shared task.
        status, repeated = self.call(f"/api/tasks/{task_id}/complete", {})
        self.assertEqual(status, 200, repeated)
        self.assertEqual(repeated["completed_count"], 2)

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

if __name__ == "__main__":
    unittest.main()

    def test_admin_task_upload_assigns_to_staff_and_completion_moves_to_history(self):
        employee_one, _ = self.register()
        employee_two, _ = self.register()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        admin_cookie = self.cookies.get("mg_admin_session")
        self.assertTrue(admin_cookie)

        one_id = self.approve_registered_user(employee_one)
        two_id = self.approve_registered_user(employee_two)
        source = b"%PDF-1.4\n% Majestic task test document\n%%EOF"
        status, created = self.call("/api/admin/tasks", {
            "title": "Ознакомиться с определением SC 811/01",
            "description": "Изучить приложенный документ и выполнить поручение.",
            "documentName": "SC-811-01.pdf",
            "fileBase64": base64.b64encode(source).decode("ascii"),
            "assignToAll": True,
            "userIds": [],
        })
        self.assertEqual(status, 201, created)
        self.assertEqual(created["task"]["assigned_count"], 2)

        self.cookies = {"mg_admin_session": admin_cookie}
        status, admin_tasks = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, admin_tasks)
        self.assertEqual(len(admin_tasks["tasks"]), 1)
        self.assertEqual(admin_tasks["tasks"][0]["assigned_count"], 2)
        self.assertEqual(admin_tasks["tasks"][0]["completed_count"], 0)

        self.cookies.clear()
        status, login = self.call("/api/auth/login", {
            "username": employee_one["username"], "password": employee_one["password"]
        })
        self.assertEqual(status, 200, login)
        status, inbox = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox)
        self.assertEqual(inbox["pending_count"], 1)
        self.assertEqual(inbox["tasks"][0]["title"], "Ознакомиться с определением SC 811/01")
        self.assertIsNone(inbox["tasks"][0]["completed_at"])

        file_status, headers, downloaded = self.call_binary(
            f"/api/tasks/{created['task']['id']}/document"
        )
        self.assertEqual(file_status, 200)
        self.assertEqual(headers.get_content_type(), "application/pdf")
        self.assertEqual(downloaded, source)

        # Simulate the legacy state: only the first assignee has a completion timestamp.
        # Reading the admin history must reconcile the old row and close the task for everyone.
        first_done_at = 1234567890
        with service.connect_db() as db:
            db.execute(
                "UPDATE staff_task_assignments SET completed_at = ? WHERE task_id = ? AND user_id = ?",
                (first_done_at, created["task"]["id"], one_id),
            )

        # The task stays in history, but the admin must see it as closed for all.
        self.cookies = {"mg_admin_session": admin_cookie}
        status, admin_after = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, admin_after)
        self.assertEqual(admin_after["tasks"][0]["assigned_count"], 2)
        self.assertEqual(admin_after["tasks"][0]["completed_count"], 2)
        self.assertTrue(admin_after["tasks"][0]["is_closed"])
        self.assertEqual(admin_after["tasks"][0]["completed_by_name"], employee_one["rpName"])

        self.cookies.clear()
        status, login_two = self.call("/api/auth/login", {
            "username": employee_two["username"], "password": employee_two["password"]
        })
        self.assertEqual(status, 200, login_two)
        status, second_inbox = self.call("/api/tasks")
        self.assertEqual(status, 200, second_inbox)
        self.assertEqual(second_inbox["pending_count"], 0)
        self.assertIsNotNone(second_inbox["tasks"][0]["completed_at"])

    def test_admin_can_assign_task_to_selected_staff_only(self):
        employee_one, _ = self.register()
        employee_two, _ = self.register()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        admin_cookie = self.cookies.get("mg_admin_session")
        one_id = self.approve_registered_user(employee_one)
        two_id = self.approve_registered_user(employee_two)

        status, created = self.call("/api/admin/tasks", {
            "title": "Только выбранному сотруднику",
            "description": "Индивидуальное поручение.",
            "documentName": "task.txt",
            "fileBase64": base64.b64encode("Прочитать документ".encode()).decode("ascii"),
            "assignToAll": False,
            "userIds": [one_id],
        })
        self.assertEqual(status, 201, created)
        self.assertEqual(created["task"]["assigned_count"], 1)

        self.cookies.clear()
        self.assertEqual(self.call("/api/auth/login", {
            "username": employee_two["username"], "password": employee_two["password"]
        })[0], 200)
        status, inbox_two = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_two)
        self.assertEqual(inbox_two["tasks"], [])
        self.assertEqual(inbox_two["pending_count"], 0)
        file_status, _, _ = self.call_binary(
            f"/api/tasks/{created['task']['id']}/document"
        )
        self.assertEqual(file_status, 404)
        status, denied_complete = self.call(f"/api/tasks/{created['task']['id']}/complete", {})
        self.assertEqual(status, 404, denied_complete)

        self.cookies.clear()
        self.assertEqual(self.call("/api/auth/login", {
            "username": employee_one["username"], "password": employee_one["password"]
        })[0], 200)
        status, inbox_one = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_one)
        self.assertEqual(inbox_one["pending_count"], 1)

        self.cookies = {"mg_admin_session": admin_cookie}
        status, history = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, history)
        self.assertEqual(history["tasks"][0]["assigned_count"], 1)

    def test_task_routes_require_the_correct_authenticated_role(self):
        self.assertEqual(self.call("/api/tasks")[0], 401)
        self.assertEqual(self.call("/api/admin/tasks")[0], 401)
        self.assertEqual(self.call("/api/admin/tasks/999/delete", {})[0], 401)
        self.assertEqual(self.call("/api/admin/tasks", {
            "title": "Denied", "description": "", "documentName": "x.txt",
            "fileBase64": base64.b64encode(b"x").decode(), "assignToAll": True, "userIds": []
        })[0], 401)
        employee, _ = self.register()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        self.approve_registered_user(employee)
        self.cookies.clear()
        self.assertEqual(self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })[0], 200)
        self.assertEqual(self.call("/api/admin/tasks")[0], 401)
        self.assertEqual(self.call("/api/admin/tasks/999/delete", {})[0], 401)
        self.assertEqual(self.call("/api/admin/tasks", {
            "title": "Denied", "description": "", "documentName": "x.txt",
            "fileBase64": base64.b64encode(b"x").decode(), "assignToAll": True, "userIds": []
        })[0], 401)

    def test_task_upload_rejects_unsupported_extensions_and_oversized_files(self):
        self.assertEqual(self.bootstrap()[0], 201)
        status, rejected = self.call("/api/admin/tasks", {
            "title": "Не разрешённый формат", "description": "", "documentName": "payload.exe",
            "fileBase64": base64.b64encode(b"x").decode(), "assignToAll": True, "userIds": []
        })
        self.assertEqual(status, 400, rejected)
        self.assertIn("Поддерживаются только PDF", rejected["error"])


    def test_staff_task_supports_multiple_private_attachments(self):
        employee, _ = self.register()
        admin_status, admin = self.bootstrap()
        self.assertEqual(admin_status, 201, admin)
        admin_cookie = self.cookies.get("mg_admin_session")
        user_id = self.approve_registered_user(employee)

        sources = [
            ("SC-811-01.pdf", b"%PDF-1.4\nfirst document\n%%EOF"),
            ("court-page.png", b"\x89PNG\r\n\x1a\nsecond image"),
            ("instructions.txt", "Третье вложение задания.".encode("utf-8")),
        ]
        status, created = self.call("/api/admin/tasks", {
            "title": "Задание с тремя документами",
            "description": "Изучить все три вложения.",
            "files": [
                {"documentName": name, "fileBase64": base64.b64encode(raw).decode("ascii")}
                for name, raw in sources
            ],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        self.assertEqual(created["task"]["document_count"], 3)
        self.assertEqual(
            [item["name"] for item in created["task"]["documents"]],
            [name for name, _ in sources]
        )

        self.cookies = {"mg_admin_session": admin_cookie}
        status, admin_history = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, admin_history)
        task = admin_history["tasks"][0]
        self.assertEqual([item["document_name"] for item in task["documents"]], [name for name, _ in sources])

        self.cookies.clear()
        status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, login)
        status, inbox = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox)
        task = inbox["tasks"][0]
        self.assertEqual(len(task["documents"]), 3)
        self.assertEqual(
            [item["document_name"] for item in task["documents"]],
            [name for name, _ in sources]
        )

        # Every attachment can be fetched separately; the old /document URL remains
        # compatible and serves the first file.
        for document, (expected_name, expected_bytes) in zip(task["documents"], sources):
            file_status, headers, payload = self.call_binary(
                f"/api/tasks/{task['id']}/documents/{document['id']}"
            )
            self.assertEqual(file_status, 200)
            self.assertEqual(payload, expected_bytes)
            self.assertTrue(headers.get("Content-Disposition").endswith(
                urllib.parse.quote(expected_name, safe="")
            ))
        first_status, _, first_payload = self.call_binary(f"/api/tasks/{task['id']}/document")
        self.assertEqual(first_status, 200)
        self.assertEqual(first_payload, sources[0][1])

    def test_admin_can_edit_task_and_preserve_staff_assignments_and_completion(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        admin_cookie = self.cookies.get("mg_admin_session")
        user_id = self.approve_registered_user(employee)

        sources = [
            ("keep.txt", b"Keep this original file."),
            ("remove.txt", b"Remove this old file."),
        ]
        status, created = self.call("/api/admin/tasks", {
            "title": "Первоначальное задание",
            "description": "Старое описание",
            "files": [
                {"documentName": name, "fileBase64": base64.b64encode(raw).decode("ascii")}
                for name, raw in sources
            ],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        self.cookies = {}
        status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, login)
        status, completed = self.call(f"/api/tasks/{task_id}/complete", {})
        self.assertEqual(status, 200, completed)

        status, forbidden = self.call(f"/api/admin/tasks/{task_id}/edit", {
            "title": "Чужое изменение", "description": "", "files": [],
            "removeDocumentIds": [],
        })
        self.assertEqual(status, 403, forbidden)

        self.cookies = {"mg_admin_session": admin_cookie}
        status, history = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, history)
        original_docs = history["tasks"][0]["documents"]
        removed_document_id = original_docs[1]["id"]
        new_file = b"New task attachment."
        status, edited = self.call(f"/api/admin/tasks/{task_id}/edit", {
            "title": "Обновлённое задание",
            "description": "Новое описание и уточнённые действия.",
            "removeDocumentIds": [removed_document_id],
            "files": [{
                "documentName": "added.txt",
                "fileBase64": base64.b64encode(new_file).decode("ascii"),
            }],
        })
        self.assertEqual(status, 200, edited)
        self.assertEqual(edited["task"]["title"], "Обновлённое задание")
        self.assertEqual(edited["task"]["description"], "Новое описание и уточнённые действия.")
        self.assertEqual([item["document_name"] for item in edited["task"]["documents"]],
                         ["keep.txt", "added.txt"])
        self.assertEqual(edited["task"]["assigned_count"], 1)
        self.assertEqual(edited["task"]["completed_count"], 1)

        self.cookies = {}
        status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, login)
        status, inbox = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox)
        employee_task = next(item for item in inbox["tasks"] if item["id"] == task_id)
        self.assertEqual(employee_task["title"], "Обновлённое задание")
        self.assertEqual(employee_task["description"], "Новое описание и уточнённые действия.")
        self.assertIsNotNone(employee_task["completed_at"])
        self.assertEqual([item["document_name"] for item in employee_task["documents"]],
                         ["keep.txt", "added.txt"])
        file_status, _, payload = self.call_binary(
            f"/api/tasks/{task_id}/documents/{employee_task['documents'][1]['id']}"
        )
        self.assertEqual(file_status, 200)
        self.assertEqual(payload, new_file)

    def test_admin_task_edit_rejects_missing_or_foreign_document_ids(self):
        self.assertEqual(self.bootstrap()[0], 201)
        source = b"Edit me."
        status, created = self.call("/api/admin/tasks", {
            "title": "Задание",
            "description": "",
            "files": [{
                "documentName": "task.txt",
                "fileBase64": base64.b64encode(source).decode("ascii"),
            }],
            "assignToAll": True,
            "userIds": [],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        status, rejected = self.call(f"/api/admin/tasks/{task_id}/edit", {
            "title": "Попытка", "description": "",
            "removeDocumentIds": [999999], "files": [],
        })
        self.assertEqual(status, 400, rejected)
        self.assertIn("не относится к этому заданию", rejected["error"])

        status, rejected = self.call(f"/api/admin/tasks/{task_id}/edit", {
            "title": "Попытка удалить всё", "description": "",
            "removeDocumentIds": [created["task"]["documents"][0]["id"]],
            "files": [],
        })
        self.assertEqual(status, 400, rejected)
        self.assertIn("хотя бы один", rejected["error"])

    def test_admin_can_delete_task_and_remove_assignments_documents_and_analysis(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        admin_cookie = self.cookies.get("mg_admin_session")
        user_id = self.approve_registered_user(employee)

        first_file = b"First private attachment."
        second_file = b"Second private attachment."
        status, created = self.call("/api/admin/tasks", {
            "title": "Удаляемое задание DC-828-05",
            "description": "Проверка полного удаления задания.",
            "files": [
                {"documentName": "first.txt", "fileBase64": base64.b64encode(first_file).decode("ascii")},
                {"documentName": "second.txt", "fileBase64": base64.b64encode(second_file).decode("ascii")},
            ],
            "assignToAll": True,
            "userIds": [],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        with service.connect_db() as db:
            storage_names = [
                row["document_storage_name"]
                for row in db.execute(
                    "SELECT document_storage_name FROM staff_task_documents WHERE task_id = ?",
                    (task_id,),
                ).fetchall()
            ]
            self.assertEqual(db.execute(
                "SELECT COUNT(*) FROM staff_task_assignments WHERE task_id = ?", (task_id,)
            ).fetchone()[0], 1)
            db.execute(
                """INSERT INTO staff_task_notice_analyses
                   (task_id, analysis_json, created_at, created_by)
                   VALUES (?, ?, ?, ?)""",
                (task_id, json.dumps({"parsed": {"actNumber": "DC-828-05"}, "recipients": ["John Smith"]}),
                 1234567890, user_id),
            )
        stored_paths = [service.TASK_DOCUMENTS_PATH / name for name in storage_names]
        self.assertEqual(len(stored_paths), 2)
        self.assertTrue(all(path.is_file() for path in stored_paths))

        self.cookies = {}
        self.assertEqual(self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })[0], 200)
        employee_cookie = dict(self.cookies)
        status, inbox_before = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_before)
        self.assertEqual([task["id"] for task in inbox_before["tasks"]], [task_id])

        self.cookies = {"mg_admin_session": admin_cookie}
        status, deleted = self.call(f"/api/admin/tasks/{task_id}/delete", {})
        self.assertEqual(status, 200, deleted)
        self.assertTrue(deleted["ok"])
        self.assertEqual(deleted["task"]["files_removed"], 2)
        self.assertEqual(deleted["task"]["files_cleanup_failed"], 0)
        self.assertTrue(all(not path.exists() for path in stored_paths))

        with service.connect_db() as db:
            for table in ("staff_tasks", "staff_task_assignments", "staff_task_documents", "staff_task_notice_analyses"):
                count = db.execute(
                    f"SELECT COUNT(*) FROM {table} WHERE " +
                    ("id = ?" if table == "staff_tasks" else "task_id = ?"),
                    (task_id,),
                ).fetchone()[0]
                self.assertEqual(count, 0, table + " rows should cascade on task deletion")

        self.cookies = employee_cookie
        status, inbox_after = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox_after)
        self.assertEqual(inbox_after["tasks"], [])
        self.assertEqual(inbox_after["pending_count"], 0)
        self.assertEqual(self.call(f"/api/tasks/{task_id}/analysis")[0], 404)
        self.assertEqual(self.call_binary(f"/api/tasks/{task_id}/documents/1")[0], 404)

        self.cookies = {"mg_admin_session": admin_cookie}
        self.assertEqual(self.call("/api/admin/tasks")[1]["tasks"], [])
        self.assertEqual(self.call(f"/api/admin/tasks/{task_id}/delete", {})[0], 404)


    def test_grounded_notice_fallback_recovers_named_recipients_across_two_ocr_pages(self):
        documents = [
            {
                "name": "Скриншот-20261224-062935.jpg",
                "text": (
                    "8. Поручить судебным приставам (агентам Секретной службы США) незамедлительно "
                    "уведомить © вынесении настоящего определения истца Мю Divine, ответчиков "
                    "Walis Makleon и Ismail Immortal, Губернатора штата San-Andreas Sergi Cardero, "
                    "Директора FIB Nik Mom и Офис Генерального прокурора "
                    "(статьи 1.7.4, 1.7.18 Судебного кодекса)."
                ),
            },
            {
                "name": "Скриншот-20261224-062916.jpg",
                "text": (
                    "SC/811/02 (Rev. 23/12/2026) / Order SUPREME COURT State of San Andreas. "
                    "Itto Divine ) ко i =” Plaintiff ) v ) Case No. SC/811/02. "
                    "Walis Makleon, Ismail Immortal ) Defendants ). "
                    "Верховный суд штата San-Andreas в лице Верховного судьи Cosmo Sirius, "
                    "рассмотрев письменные объяснения Губернатора штата San-Andreas Sergi Cardero "
                    "и материалы Директора Federal Investigation Bureau Nik Morn "
                    "по исковому заявлению №811."
                ),
            },
        ]

        recipients = service._extract_grounded_task_notice_recipients(documents)
        by_name = {item["name"]: item for item in recipients}

        self.assertTrue({
            "Itto Divine",
            "Walis Makleon",
            "Ismail Immortal",
            "Sergi Cardero",
            "Nik Morn",
        }.issubset(by_name))
        self.assertEqual(by_name["Itto Divine"]["kind"], "person")
        self.assertIn("Plaintiff", by_name["Itto Divine"]["identityEvidence"])
        self.assertIn("Директора Federal Investigation Bureau Nik Morn", by_name["Nik Morn"]["identityEvidence"])
        self.assertIn("Nik Mom", by_name["Nik Morn"]["evidence"])
        self.assertNotIn("Nik Mom", by_name, "OCR spelling must not become a separate recipient")
        self.assertIn("Офис Генерального прокурора", by_name)
        self.assertEqual(by_name["Офис Генерального прокурора"]["kind"], "department")
        for name in ("Itto Divine", "Walis Makleon", "Ismail Immortal", "Sergi Cardero", "Nik Morn"):
            self.assertIn("уведомить", by_name[name]["evidence"].lower(), name)



    def test_task_instruction_analysis_only_accepts_recipients_with_explicit_notice_quotes(self):
        source = (
            "Описание и инструкция:\n"
            "USSS обязан уведомить Nero Cardero о заседании. "
            "обязан уведомить о заседании истца Мю Divine. "
            "Судья John Smith подписал определение. "
            "Шапка дела: Itto Divine Plaintiff; Jane Doe Defendant."
        )
        result = service._validate_task_instruction_analysis({
            "summary": "Уведомить адресата о заседании.",
            "actions": [
                {
                    "title": "Уведомить Nero Cardero",
                    "detail": "Направить извещение о заседании.",
                    "evidence": "обязан уведомить Nero Cardero о заседании",
                },
                {
                    "title": "Придуманное действие",
                    "detail": "Не подтверждено исходным текстом.",
                    "evidence": "сотрудник обязан составить рапорт",
                },
            ],
            "recipients": [
                {
                    "name": "Nero Cardero",
                    "kind": "person",
                    "explicit_notice": True,
                    "reason": "Прямо указан адресатом уведомления.",
                    "evidence": "обязан уведомить Nero Cardero о заседании",
                },
                {
                    "name": "John Smith",
                    "kind": "person",
                    "explicit_notice": True,
                    "reason": "Упомянут в документе.",
                    "evidence": "Судья John Smith подписал определение",
                },
                {
                    "name": "Itto Divine",
                    "kind": "person",
                    "explicit_notice": True,
                    "reason": "Имя истца подтверждено в шапке, а поручение прямо требует уведомить истца.",
                    "evidence": "обязан уведомить о заседании истца Мю Divine",
                    "identity_evidence": "Itto Divine Plaintiff",
                },
                {
                    "name": "Jane Doe",
                    "kind": "person",
                    "explicit_notice": True,
                    "reason": "Роль в шапке не совпадает с ролью в поручении.",
                    "evidence": "обязан уведомить о заседании истца Мю Divine",
                    "identity_evidence": "Jane Doe Defendant",
                },
                {
                    "name": "Мария Иванова",
                    "kind": "person",
                    "explicit_notice": True,
                    "reason": "Неверный язык имени.",
                    "evidence": "уведомить Марию Иванову",
                },
            ],
            "uncertainties": [],
        }, source)
        self.assertIsNotNone(result)
        self.assertEqual([item["title"] for item in result["actions"]], ["Уведомить Nero Cardero"])
        self.assertEqual([item["name"] for item in result["recipients"]], ["Nero Cardero", "Itto Divine"])
        self.assertEqual(result["recipients"][1]["identityEvidence"], "Itto Divine Plaintiff")

    def test_task_instruction_analysis_is_authenticated_shared_cached_and_rebuilt_after_description_edit(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        admin_cookie = self.cookies.get("mg_admin_session")
        user_id = self.approve_registered_user(employee)

        description = (
            "USSS обязан уведомить Nero Cardero о заседании. "
            "Сотрудник USSS должен подготовить копию решения. "
            "Судья John Smith подписал определение."
        )
        status, created = self.call("/api/admin/tasks", {
            "title": "Анализ описания и инструкции",
            "description": description,
            "files": [{
                "documentName": "task-instruction.txt",
                "fileBase64": base64.b64encode(b"Source attachment for task instruction test.").decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]
        endpoint = f"/api/tasks/{task_id}/instruction-analysis"

        # Anonymous users cannot retrieve the analysis.
        self.cookies = {}
        self.assertEqual(self.call(endpoint, {})[0], 401)

        # A logged-in employee who was not assigned this task cannot retrieve it.
        other, _ = self.register()
        other_id = self.approve_registered_user(other)
        self.cookies = {}
        status, _ = self.call("/api/auth/login", {
            "username": other["username"], "password": other["password"]
        })
        self.assertEqual(status, 200)
        self.assertEqual(self.call(endpoint, {})[0], 404)

        self.cookies = {}
        status, _ = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200)
        valid_model_result = service._validate_task_instruction_analysis({
            "summary": "Уведомить Nero Cardero о заседании и подготовить копию решения.",
            "actions": [{
                "title": "Подготовить копию решения",
                "detail": "Подготовить копию решения для исполнения поручения.",
                "responsible": "Сотрудник USSS",
                "timing": "",
                "evidence": "Сотрудник USSS должен подготовить копию решения",
            }],
            "recipients": [{
                "name": "Nero Cardero",
                "kind": "person",
                "reason": "Текст прямо поручает USSS уведомить этого человека.",
                "evidence": "USSS обязан уведомить Nero Cardero о заседании",
                "explicit_notice": True,
            }, {
                "name": "John Smith",
                "kind": "person",
                "reason": "Упомянут как судья, но не адресат уведомления.",
                "evidence": "Судья John Smith подписал определение",
                "explicit_notice": True,
            }],
            "uncertainties": [],
        }, "Описание и инструкция:\n" + description)
        refreshed_model_result = service._validate_task_instruction_analysis({
            "summary": "Уведомить Nero Cardero и передать ему копию решения.",
            "actions": [{
                "title": "Передать копию решения",
                "detail": "Передать копию решения после подготовки.",
                "responsible": "Сотрудник USSS",
                "timing": "",
                "evidence": "Сотрудник USSS обязан передать копию решения",
            }],
            "recipients": [{
                "name": "Nero Cardero",
                "kind": "person",
                "reason": "Текст прямо поручает USSS уведомить этого человека.",
                "evidence": "USSS обязан уведомить Nero Cardero о заседании",
                "explicit_notice": True,
            }],
            "uncertainties": [],
        }, "Описание и инструкция:\n" + updated_description)
        with mock.patch.object(
            service,
            "_call_task_instruction_model",
            side_effect=[valid_model_result, refreshed_model_result],
        ) as model:
            status, first = self.call(endpoint, {})
            self.assertEqual(status, 200, first)
            self.assertEqual(first["analysis"]["summary"], valid_model_result["summary"])
            self.assertEqual([item["name"] for item in first["analysis"]["recipients"]], ["Nero Cardero"])
            self.assertEqual(len(first["analysis"]["actions"]), 1)
            self.assertFalse(first["cached"])

            with mock.patch.object(service, "limited", return_value=False) as rate_limit:
                status, cached = self.call(endpoint, {})
                self.assertEqual(status, 200, cached)
                self.assertTrue(cached["cached"])
                rate_limit.assert_not_called()
            self.assertEqual(model.call_count, 1)

            # A forced model refresh is still protected, but a cached read above
            # must never consume the retry budget.
            with mock.patch.object(service, "limited", return_value=False) as rate_limit:
                status, throttled = self.call(endpoint, {"refresh": True})
                self.assertEqual(status, 429, throttled)
                rate_limit.assert_called_once_with(
                    f"task-instruction-analysis:{user_id}:{task_id}", 4, 300
                )

            # Description changes produce a different source hash and a new analysis.
            self.cookies = {"mg_admin_session": admin_cookie}
            updated_description = (
                "USSS обязан уведомить Nero Cardero о заседании. "
                "Сотрудник USSS обязан передать копию решения. "
                "Судья John Smith подписал определение."
            )
            status, edited = self.call(f"/api/admin/tasks/{task_id}/edit", {
                "title": "Анализ описания и инструкции",
                "description": updated_description,
            })
            self.assertEqual(status, 200, edited)

            self.cookies = {}
            status, _ = self.call("/api/auth/login", {
                "username": employee["username"], "password": employee["password"]
            })
            self.assertEqual(status, 200)
            status, rebuilt = self.call(endpoint, {})
            self.assertEqual(status, 200, rebuilt)
            self.assertFalse(rebuilt["cached"])
            self.assertEqual(rebuilt["analysis"]["summary"], refreshed_model_result["summary"])
            self.assertEqual(model.call_count, 2)

    def test_task_analysis_get_route_is_registered_and_requires_staff_session(self):
        status, response = self.call("/api/tasks/0/analysis")
        self.assertEqual(status, 401, response)
        self.assertIn("необходимо войти", response.get("error", "").lower())

    def test_task_analysis_deployment_smoke_checks_local_and_public_routes(self):
        installer = (pathlib.Path(__file__).resolve().parents[1]
                     / "deploy" / "majestic-government" / "install-nginx.sh").read_text(encoding="utf-8")
        self.assertIn("http://127.0.0.1:8765/api/tasks/0/analysis", installer)
        self.assertIn('https://$GOV_DOMAIN/api/tasks/0/analysis', installer)
        self.assertIn("for attempt in $(seq 1 60)", installer)
        self.assertIn("TASK_ANALYSIS_LOCAL_READY", installer)
        self.assertIn("TASK_ANALYSIS_LOCAL_STATUS", installer)
        self.assertIn("TASK_ANALYSIS_PUBLIC_STATUS", installer)
        self.assertIn('SWAP_FILE="$SWAP_DIR/majestic-government.swap"', installer)
        self.assertIn("SWAP_SIZE_BYTES=$((2 * 1024 * 1024 * 1024))", installer)
        self.assertIn('swapon "$SWAP_FILE"', installer)
        self.assertIn('FSTAB_SWAP_ENTRY="$SWAP_FILE none swap sw,nofail 0 0"', installer)
        self.assertIn('kept = [line for line in existing if not line.startswith(swap_file + " ")]', installer)
        self.assertIn('fstab_path.write_text("\\n".join(kept).rstrip("\\n") + "\\n", encoding="utf-8")', installer)
        self.assertIn('echo "MAJESTIC_PERSISTENT_SWAP=2G"', installer)
        self.assertIn('https://$GOV_DOMAIN/api/admin/auth/me', installer)
        self.assertIn('ADMIN_AUTH_STATUS', installer)
        self.assertIn('test "$ADMIN_AUTH_STATUS" = "401"', installer)
        self.assertIn('echo "UNAUTHENTICATED_ADMIN_SESSION_STATUS=$ADMIN_AUTH_STATUS"', installer)

    def test_task_analysis_save_db_lock_returns_json_instead_of_dropping_upstream_connection(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        user_id = self.approve_registered_user(employee)
        status, created = self.call("/api/admin/tasks", {
            "title": "Сбой базы анализа",
            "description": "Проверка безопасной ошибки.",
            "files": [{
                "documentName": "court.txt",
                "fileBase64": base64.b64encode("ОПРЕДЕЛЕНИЕ SC 811/02".encode()).decode("ascii"),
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
        analysis = {
            "documentsRead": 1, "documentsTotal": 1,
            "parsed": {"caseNumber": "SC 811", "actNumber": "SC 811/02"},
            "recipients": [], "officeContacts": [], "sourceDocuments": [],
        }
        with mock.patch.object(service.Handler, "save_task_notice_analysis",
                               side_effect=sqlite3.OperationalError("database is locked")):
            status, failed = self.call(f"/api/tasks/{task_id}/analysis", {"analysis": analysis})
        self.assertEqual(status, 503, failed)
        self.assertIn("База данных", failed.get("error", ""))

    def test_task_analysis_save_unexpected_error_returns_json_500(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        user_id = self.approve_registered_user(employee)
        status, created = self.call("/api/admin/tasks", {
            "title": "Сбой обработчика анализа",
            "description": "Проверка JSON ошибки.",
            "files": [{
                "documentName": "court.txt",
                "fileBase64": base64.b64encode("ОПРЕДЕЛЕНИЕ SC 811/02".encode()).decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(login_status, 200, login)
        analysis = {
            "documentsRead": 1, "documentsTotal": 1,
            "parsed": {"caseNumber": "SC 811", "actNumber": "SC 811/02"},
            "recipients": [], "officeContacts": [], "sourceDocuments": [],
        }
        with mock.patch.object(service.Handler, "save_task_notice_analysis",
                               side_effect=RuntimeError("test-only failure")):
            status, failed = self.call(f"/api/tasks/{created['task']['id']}/analysis", {"analysis": analysis})
        self.assertEqual(status, 500, failed)
        self.assertIn("Внутренняя ошибка", failed.get("error", ""))

    def test_task_notice_analysis_is_saved_reused_and_invalidated_on_file_edit(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        admin_cookie = self.cookies.get("mg_admin_session")
        user_id = self.approve_registered_user(employee)

        status, created = self.call("/api/admin/tasks", {
            "title": "Сохранённый анализ",
            "description": "Распознать один раз.",
            "files": [{
                "documentName": "court.txt",
                "fileBase64": base64.b64encode("ОПРЕДЕЛЕНИЕ SC 811/02".encode()).decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]
        document_id = created["task"]["documents"][0]["id"]

        self.cookies = {}
        status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, login)
        user_cookie = self.cookies.get("mg_session")
        endpoint = f"/api/tasks/{task_id}/analysis"

        status, empty = self.call(endpoint)
        self.assertEqual(status, 200, empty)
        self.assertIsNone(empty["analysis"])

        analysis = {
            "documentsRead": 1,
            "documentsTotal": 1,
            "failures": [],
            "parsed": {
                "caseType": "иск",
                "documentType": "определение",
                "usssInstructions": "Обязать USSS уведомить Nero Cardero.",
                "participantClarifications": "",
                "caseNumber": "SC 811",
                "court": "Окружной",
                "actDate": "2026-12-22",
                "actNumber": "SC 811/02",
                "instructionRecipients": [
                    "Nero Cardero", "Соединенных Штатов Америки",
                    "Секретной Соединенных", "Соединенных Штатов",
                ],
            },
            "officeContacts": [],
            "recipients": [
                "Nero Cardero", "Соединенных Штатов Америки",
                "Секретной Соединенных", "Соединенных Штатов",
            ],
        }
        status, saved = self.call(endpoint, {"analysis": analysis})
        self.assertEqual(status, 200, saved)
        self.assertTrue(saved["saved"])
        self.assertEqual(saved["analysis"]["recipients"], ["Nero Cardero"])
        self.assertEqual(saved["analysis"]["parsed"]["instructionRecipients"], ["Nero Cardero"])

        changed_analysis = {**analysis, "parsed": {**analysis["parsed"], "caseNumber": "SHOULD-NOT-OVERWRITE"}}
        status, repeated = self.call(endpoint, {"analysis": changed_analysis})
        self.assertEqual(status, 200, repeated)
        self.assertFalse(repeated["saved"])
        self.assertEqual(repeated["analysis"]["parsed"]["caseNumber"], "SC 811")

        status, loaded = self.call(endpoint)
        self.assertEqual(status, 200, loaded)
        self.assertEqual(loaded["analysis"]["parsed"]["actNumber"], "SC 811/02")

        # A second employee not assigned to the task cannot read or save its analysis.
        second, _ = self.register()
        second_id = self.approve_registered_user(second)
        self.cookies = {}
        status, second_login = self.call("/api/auth/login", {
            "username": second["username"], "password": second["password"]
        })
        self.assertEqual(status, 200, second_login)
        status, forbidden_read = self.call(endpoint)
        self.assertEqual(status, 404, forbidden_read)
        status, forbidden_save = self.call(endpoint, {"analysis": analysis})
        self.assertEqual(status, 404, forbidden_save)

        # Editing any attachment clears the shared analysis so the replacement is read once.
        self.cookies = {"mg_admin_session": admin_cookie}
        status, history = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, history)
        new_bytes = b"replacement court page"
        status, edited = self.call(f"/api/admin/tasks/{task_id}/edit", {
            "title": "Сохранённый анализ",
            "description": "Распознать обновлённый документ.",
            "removeDocumentIds": [document_id],
            "files": [{
                "documentName": "replacement.txt",
                "fileBase64": base64.b64encode(new_bytes).decode("ascii"),
            }],
        })
        self.assertEqual(status, 200, edited)

        self.cookies = {"mg_session": user_cookie}
        status, invalidated = self.call(endpoint)
        self.assertEqual(status, 200, invalidated)
        self.assertIsNone(invalidated["analysis"])

    def test_completed_task_history_backfills_missing_decree_number_and_recipient_count(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        admin_cookie = self.cookies.get("mg_admin_session")
        user_id = self.approve_registered_user(employee)

        status, created = self.call("/api/admin/tasks", {
            "title": "Старое выполненное поручение",
            "description": "Восстановить реквизиты постановления и число уведомлений.",
            "files": [{
                "documentName": "old-court.txt",
                "fileBase64": base64.b64encode("old court text".encode()).decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]

        self.cookies = {}
        status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(status, 200, login)
        endpoint = f"/api/tasks/{task_id}/analysis"

        incomplete = {
            "documentsRead": 1,
            "documentsTotal": 1,
            "failures": [],
            "parsed": {
                "caseType": "", "documentType": "", "usssInstructions": "",
                "participantClarifications": "", "caseNumber": "", "court": "",
                "actDate": "", "actNumber": "", "instructionRecipients": [],
            },
            "officeContacts": [],
            "recipients": [],
            "sourceDocuments": [],
        }
        status, first = self.call(endpoint, {"analysis": incomplete})
        self.assertEqual(status, 200, first)
        self.assertTrue(first["saved"])

        recovered = {
            **incomplete,
            "parsed": {
                **incomplete["parsed"],
                "caseNumber": "DC-830",
                "court": "Окружной",
                "actDate": "2026-12-22",
                "actNumber": "DC-830/12",
            },
            "recipients": ["Alex Cobalt", "Jane Smith", "John Smith"],
        }
        status, repaired = self.call(endpoint, {"analysis": recovered})
        self.assertEqual(status, 200, repaired)
        self.assertTrue(repaired["saved"])
        self.assertEqual(repaired["analysis"]["parsed"]["actNumber"], "DC-830/12")
        self.assertEqual(repaired["analysis"]["recipients"], ["Alex Cobalt", "Jane Smith", "John Smith"])

        status, completed = self.call(f"/api/tasks/{task_id}/complete", {})
        self.assertEqual(status, 200, completed)
        status, inbox = self.call("/api/tasks")
        self.assertEqual(status, 200, inbox)
        self.assertEqual(inbox["tasks"][0]["notice_number"], "DC-830/12")
        self.assertEqual(inbox["tasks"][0]["notice_count"], 3)
        self.assertIsNotNone(inbox["tasks"][0]["completed_at"])

        self.cookies = {"mg_admin_session": admin_cookie}
        status, admin_tasks = self.call("/api/admin/tasks")
        self.assertEqual(status, 200, admin_tasks)
        self.assertEqual(admin_tasks["tasks"][0]["notice_number"], "DC-830/12")
        self.assertEqual(admin_tasks["tasks"][0]["notice_count"], 3)
        self.assertEqual(admin_tasks["tasks"][0]["completed_by_name"], employee["rpName"])
        self.assertTrue(admin_tasks["tasks"][0]["is_closed"])


    def test_task_notice_analysis_rebuild_replaces_stale_ocr_recipients_and_fields(self):
        employee, _ = self.register()
        self.assertEqual(self.bootstrap()[0], 201)
        user_id = self.approve_registered_user(employee)

        status, created = self.call("/api/admin/tasks", {
            "title": "Пересборка OCR",
            "description": "Проверить обновление адресатов.",
            "files": [{
                "documentName": "court.txt",
                "fileBase64": base64.b64encode("court source".encode()).decode("ascii"),
            }],
            "assignToAll": False,
            "userIds": [user_id],
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["id"]
        endpoint = f"/api/tasks/{task_id}/analysis"

        self.cookies = {}
        login_status, login = self.call("/api/auth/login", {
            "username": employee["username"], "password": employee["password"]
        })
        self.assertEqual(login_status, 200, login)

        original = {
            "documentsRead": 1,
            "documentsTotal": 1,
            "failures": [],
            "parsed": {
                "caseType": "иск", "documentType": "решение",
                "usssInstructions": "", "participantClarifications": "",
                "caseNumber": "1", "court": "Окружной",
                "actDate": "2026-12-22", "actNumber": "1",
                "instructionRecipients": [],
            },
            "officeContacts": [],
            "recipients": ["Wal", "YI", "SLAG", "Rd Oly", "Walls", "TH TCT EIT", "Kez Orlov"],
            "sourceDocuments": [{"name": "court.txt", "text": "old text"}],
        }
        status, saved = self.call(endpoint, {"analysis": original})
        self.assertEqual(status, 200, saved)
        # Existing GET repairs obvious legacy fragments even before browser rebuild.
        status, loaded = self.call(endpoint)
        self.assertEqual(status, 200, loaded)
        self.assertEqual(loaded["analysis"]["recipients"], ["Kez Orlov"])

        rebuilt = {
            "rebuildFromSources": True,
            "documentsRead": 1,
            "documentsTotal": 1,
            "failures": [],
            "parsed": {
                "caseType": "иск", "documentType": "определение",
                "usssInstructions": "Обязать USSS уведомить Newd Ove.",
                "participantClarifications": "",
                "caseNumber": "DC-830", "court": "Окружной",
                "actDate": "2026-12-23", "actNumber": "VS-2026-0001",
                "instructionRecipients": ["Newd Ove"],
            },
            "officeContacts": [],
            "recipients": ["Newd Ove", "Walls", "Kez Orlov"],
            "sourceDocuments": [{"name": "court.txt", "text": "new OCR source"}],
            "ocrVersion": "20261223-image-reocr-v5",
        }
        status, result = self.call(endpoint, {"analysis": rebuilt})
        self.assertEqual(status, 200, result)
        self.assertTrue(result["saved"])
        self.assertEqual(result["analysis"]["parsed"]["actNumber"], "VS-2026-0001")
        self.assertEqual(result["analysis"]["recipients"], ["Newd Ove", "Kez Orlov"])
        self.assertEqual(result["analysis"]["sourceDocuments"][0]["text"], "new OCR source")
        self.assertEqual(result["analysis"]["ocrVersion"], "20261223-image-reocr-v5")

        status, tasks = self.call("/api/tasks")
        self.assertEqual(status, 200, tasks)
        self.assertEqual(tasks["tasks"][0]["notice_number"], "VS-2026-0001")
        self.assertEqual(tasks["tasks"][0]["notice_count"], 2)

    def test_staff_task_rejects_more_than_ten_attachments(self):
        self.assertEqual(self.bootstrap()[0], 201)
        files = [
            {"documentName": f"document-{index}.txt",
             "fileBase64": base64.b64encode(f"file {index}".encode()).decode("ascii")}
            for index in range(11)
        ]
        status, rejected = self.call("/api/admin/tasks", {
            "title": "Слишком много вложений",
            "description": "",
            "files": files,
            "assignToAll": True,
            "userIds": [],
        })
        self.assertEqual(status, 400, rejected)
        self.assertIn("от 1 до 10 файлов", rejected["error"])

    def test_task_document_table_migrates_existing_single_file_tasks(self):
        self.assertEqual(self.bootstrap()[0], 201)
        source = b"existing task document"
        service.TASK_DOCUMENTS_PATH.mkdir(parents=True, exist_ok=True)
        storage_name = "pre-multi-file-existing.txt"
        (service.TASK_DOCUMENTS_PATH / storage_name).write_bytes(source)
        now = int(service.time.time())
        with service.connect_db() as db:
            admin_id = db.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1").fetchone()["id"]
            cursor = db.execute(
                """INSERT INTO staff_tasks
                   (title, description, document_name, document_storage_name,
                    document_mime_type, document_size, created_by, created_at)
                   VALUES (?, '', ?, ?, 'text/plain; charset=utf-8', ?, ?, ?)""",
                ("Старое задание", "existing.txt", storage_name, len(source), admin_id, now),
            )
            task_id = int(cursor.lastrowid)
            db.execute("DELETE FROM staff_task_documents WHERE task_id = ?", (task_id,))
        service.init_db()
        with service.connect_db() as db:
            row = db.execute(
                "SELECT document_name, document_storage_name FROM staff_task_documents WHERE task_id = ?",
                (task_id,),
            ).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row["document_name"], "existing.txt")
        self.assertEqual(row["document_storage_name"], storage_name)


