import importlib.util
import pathlib
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "majestic-government" / "fetch_seattle_legal.py"
SPEC = importlib.util.spec_from_file_location("fetch_seattle_legal", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class SeattleLegalArchiveTests(unittest.TestCase):
    def test_inventory_contains_all_35_unique_source_documents(self):
        self.assertEqual(len(MODULE.DOCUMENTS), 35)
        ids = [row[0] for row in MODULE.DOCUMENTS]
        self.assertEqual(len(set(ids)), 35)
        self.assertEqual(ids, list(range(2044078, 2044113)))

    def test_secret_service_document_is_included(self):
        document = next(row for row in MODULE.DOCUMENTS if row[0] == 2044093)
        self.assertEqual(document[1], "16-secret-service-usss")
        self.assertIn("Секретной службы", document[2])

    def test_html_extraction_preserves_visible_text_and_skips_script_noise(self):
        source = """
          <!doctype html><html><head><title>Тест</title>
          <style>.hidden{display:none}</style><script>SECRET_SCRIPT_TOKEN</script></head>
          <body><nav>Главное меню</nav><main><h1>Заголовок</h1>
          <p>Статья 1. Текст&nbsp;закона.</p><p>Статья 2.<br>Вторая строка.</p>
          </main></body></html>
        """
        extracted = MODULE.extract_visible_text(source)
        self.assertIn("Главное меню", extracted)
        self.assertIn("Заголовок", extracted)
        self.assertIn("Статья 1. Текст закона.", extracted)
        self.assertIn("Статья 2.\nВторая строка.", extracted)
        self.assertNotIn("SECRET_SCRIPT_TOKEN", extracted)
        self.assertNotIn(".hidden", extracted)

    def test_titles_are_extracted_from_source_html(self):
        self.assertEqual(
            MODULE.extract_html_title("<html><head><title> Закон  USSS </title></head></html>"),
            "Закон USSS",
        )


if __name__ == "__main__":
    unittest.main()
