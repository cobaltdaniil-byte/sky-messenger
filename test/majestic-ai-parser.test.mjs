import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCourtDocuments, deduplicateRecipients, splitRecipientInput, extractNamedRecipients } from "../deploy/majestic-government/majestic-ai.js";

test("the task analyzer is a classic script and the browser parser bundle exposes its API", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const openTag = '<script id="majesticTaskAnalyzer">';
  const start = page.indexOf(openTag);
  const end = page.indexOf("</script>", start);
  assert.ok(start >= 0 && end > start, "the page must contain the classic task analyzer");
  assert.ok(!page.includes('<script type="module">'), "the staff page must not depend on ES-module execution");
  const directory = mkdtempSync(join(tmpdir(), "majestic-classic-analyzer-"));
  const file = join(directory, "inline-analyzer.js");
  try {
    writeFileSync(file, page.slice(start + openTag.length, end), "utf8");
    const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(checked.status, 0, checked.stderr || checked.stdout || "classic analyzer syntax check failed");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const parser = readFileSync(new URL("../deploy/majestic-government/majestic-ai.js", import.meta.url), "utf8");
  const browserParser = parser.replace(/\bexport\s+(?=(?:const|function)\b)/g, "") +
    "\n;window.MajesticAI = Object.freeze({ splitRecipientInput, deduplicateRecipients, extractNamedRecipients, parseCourtDocuments });";
  const context = { window: {} };
  runInNewContext(browserParser, context);
  assert.equal(typeof context.window.MajesticAI.parseCourtDocuments, "function");
  assert.equal(typeof context.window.MajesticAI.deduplicateRecipients, "function");
  assert.equal(context.window.MajesticAI.parseCourtDocuments("DC-829-01").actNumber, "DC-829-01");
});


test("task recognition submits a file set once to Gemini and reuses the saved response", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const api = readFileSync(new URL("../deploy/majestic-government/api.py", import.meta.url), "utf8");
  assert.ok(page.includes('const TASK_OCR_VERSION = "20261224-gemini-single-response-v1"'));
  assert.ok(page.includes("function taskGeminiDocumentsApi(taskId)"));
  assert.ok(page.includes('"/gemini-documents"'));
  assert.ok(page.includes("const sourceDocuments = Array.isArray(saved.sourceDocuments)"));
  assert.ok(page.includes("Gemini API · один запрос на комплект файлов"));
  assert.ok(api.includes("get_or_create_gemini_document_analysis"));
  assert.ok(api.includes("GEMINI_DOCUMENT_ANALYSIS_LOCK"));
  assert.ok(api.includes('":generateContent"'));
  assert.ok(api.includes('"sourceFilesHash": source_files_hash') || api.includes('"sourceFilesHash": source_files_hash'));
  assert.ok(api.includes('"sourceDocuments": source_documents'));
  assert.ok(api.includes("cached_analysis.get(\"sourceFilesHash\") == source_files_hash"));
  assert.ok(!page.includes("tesseract.js@5.1.1"));
  assert.ok(!page.includes("pdfjs-dist@3.11.174"));
  assert.ok(!api.includes("from rapidocr import"));
  assert.ok(!api.includes("onnxruntime"));
});

test("supports image, PDF and office task attachments for a single Gemini request", () => {
  const api = readFileSync(new URL("../deploy/majestic-government/api.py", import.meta.url), "utf8");
  const admin = readFileSync(new URL("../deploy/majestic-government/admin.html", import.meta.url), "utf8");
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  for (const extension of [".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".doc", ".docx", ".odt", ".rtf", ".txt"]) {
    assert.ok(api.includes('"' + extension + '"'), "API must accept " + extension);
  }
  assert.ok(admin.includes(".docx"));
  assert.ok(admin.includes(".tiff"));
  assert.ok(page.includes(".jpeg"));
  assert.ok(page.includes(".png"));
  assert.ok(api.includes('{"inlineData": {"mimeType": actual_mime') || api.includes('"inlineData": {"mimeType": actual_mime'));
  assert.ok(api.includes("_document_text_from_bytes"));
  assert.ok(api.includes("striprtf.striprtf"));
  assert.ok(!api.includes("pypdfium2"));
});

const pageOne =
  "ОКРУЖНОЙ СУД ШТАТА САН-АНДРЕАС\n" +
  "ОПРЕДЕЛЕНИЕ\n" +
  "от 21.12.2026\n" +
  "об удовлетворении ходатайства\n" +
  "DC-828-03\n" +
  "Окружной суд штата San Andreas в лице Окружного судьи Dobrynya Hatred, " +
  "удостоверение №231112, рассмотрев ходатайство ответственного Прокурора Nero Cardero " +
  "по делу № 828 Исковое заявление в Окружной суд №828 Lin Fox (211225) " +
  "против (VS) Jared Orlov (249239). " +
  "ОПРЕДЕЛИЛ: 1. Ходатайство удовлетворить. " +
  "2. Продлить срок проведения проверки до 23 декабря 2026 года, 15 часов 00 минут. " +
  "3. Обязать сотрудников USSS уведомить всех участников процесса и направить им копию настоящего определения. " +
  "4. Разъяснить участникам процесса, что дальнейшее движение дела осуществляется с учётом настоящего определения.";

test("extracts case details and three participants from the Majestic sample", () => {
  const result = parseCourtDocuments(pageOne);
  assert.equal(result.caseType, "иск");
  assert.equal(result.documentType, "определение");
  assert.match(result.usssInstructions, /направить им копию настоящего определения/i);
  assert.match(result.participantClarifications, /дальнейшее движение дела/i);
  assert.equal(result.caseNumber, "DC-828");
  assert.equal(result.court, "Окружной");
  assert.equal(result.documentType, "определение");
  assert.equal(result.actDate, "2026-12-21");
  assert.equal(result.actNumber, "DC-828-03");
  assert.deepEqual(result.recipients, ["Nero Cardero", "Lin Fox", "Jared Orlov"]);
});

test("adds named people from additional USSS assignments to notification recipients", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS обеспечить явку гражданина Nero Cardero " +
    "и уведомить его о дате заседания. 2. Направить сотрудников USSS для сопровождения Jared Orlov.";
  const result = parseCourtDocuments(source);
  assert.match(result.usssInstructions, /Nero Cardero/i);
  assert.match(result.usssInstructions, /Jared Orlov/i);
  assert.deepEqual(result.instructionRecipients, ["Nero Cardero", "Jared Orlov"]);
  assert.deepEqual(result.recipients, ["Nero Cardero", "Jared Orlov"]);
});

test("does not mistake the published act heading for the underlying case type", () => {
  const result = parseCourtDocuments("ОПРЕДЕЛЕНИЕ от 21.12.2026 DC-828-03. Дело №828. Исковое заявление №828 Lin Fox (211225) против Jared Orlov (249239). Прокурор Nero Cardero.");
  assert.equal(result.caseType, "иск");
});

test("recognizes a decision heading as a published document type", () => {
  const result = parseCourtDocuments("ОКРУЖНОЙ СУД\nРЕШЕНИЕ\nот 22.12.2026\nDC-901-01\nпо делу №901.");
  assert.equal(result.documentType, "решение");
});

test("does not copy unrelated case deadlines into USSS instructions", () => {
  const result = parseCourtDocuments("ОПРЕДЕЛИЛ: 1. Продлить срок проверки до 23 декабря 2026 года. 2. Обязать сотрудников USSS предоставить копии материалов дела.");
  assert.equal(result.usssInstructions, "Обязать сотрудников USSS предоставить копии материалов дела.");
});

test("recognizes court bailiffs as the USSS assignee in an operative notification order", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Обязать судебных приставов уведомить всех участников процесса " +
    "и направить им копию настоящего определения.";
  const result = parseCourtDocuments(source);
  assert.match(result.usssInstructions, /судебных приставов уведомить всех участников процесса/i);
});

test("recognizes Secret Service agents and inflected instruction verbs as USSS tasks", () => {
  const source = "ПОСТАНОВИЛ: 1. Поручить агентам Секретной службы осуществлять уведомление " +
    "прокурора Lin Fox о принятом постановлении. " +
    "2. Сотрудникам Секретной службы предписывается направлять гражданину Nero Cardero копию акта.";
  const result = parseCourtDocuments(source);
  assert.match(result.usssInstructions, /агентам Секретной службы осуществлять уведомление/i);
  assert.match(result.usssInstructions, /Сотрудникам Секретной службы предписывается направлять/i);
  assert.ok(result.recipients.includes("Lin Fox"));
  assert.ok(result.recipients.includes("Nero Cardero"));
});

test("does not turn a negated court-bailiff instruction into a USSS task", () => {
  const result = parseCourtDocuments(
    "ОПРЕДЕЛИЛ: 1. Судебные приставы не обязаны уведомлять участников процесса."
  );
  assert.equal(result.usssInstructions, "");
});

test("removes seal watermark and judge signature OCR noise from the last operative point", () => {
  const noisyDocument = pageOne +
    " E OF 5 AON A удк, Rt с Cg БОДЕ 2 НЫ “ME Dobrynya Hatred zE| г WW 8 М ) № 5 Окружной Судья AE И ef ND 4 ИДИ A TES";
  const result = parseCourtDocuments(noisyDocument);
  assert.match(result.participantClarifications, /дальнейшее движение дела/i);
  assert.doesNotMatch(result.participantClarifications, /E OF|AON|Dobrynya Hatred|Окружной Судья/i);
  assert.match(result.usssInstructions, /направить им копию настоящего определения/i);
  assert.doesNotMatch(result.usssInstructions, /E OF|AON|Dobrynya Hatred|Окружной Судья/i);
});

test("does not infer the issuing court from a court mention after the first ten lines", () => {
  const source = [
    "В документе упоминается Dobrynya Hatred.",
    "Строка 2", "Строка 3", "Строка 4", "Строка 5",
    "Строка 6", "Строка 7", "Строка 8", "Строка 9", "Строка 10",
    "Позже его направили в Апелляционный суд."
  ].join("\n");
  const result = parseCourtDocuments(source);
  assert.equal(result.court, "");
}); 

test("keeps per-recipient notice short and shows additional court information once below", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const start = page.indexOf("function buildMessage(recipient)");
  const end = page.indexOf("function renderSharedActions()", start);
  const builder = page.slice(start, end);
  assert.doesNotMatch(builder, /usssInstructions|participantClarifications|Дополнительные поручения|Разъяснения суда/);
  assert.match(builder, /\.join\('\\n'\)/);
  assert.doesNotMatch(builder, /caseType/);
  assert.match(builder, /по делу/);
  assert.doesNotMatch(builder, /по ' \+ caseType/);
  assert.match(page, /id="sharedActions"/);
  assert.match(page, /ОДИН РАЗ ДЛЯ ВСЕГО ДЕЛА/);
  assert.match(page, /id="copySharedActions"/);
});

test("extracts both a citizen and a prosecutor named in the same notification order", () => {
  const source = "ОКРУЖНОЙ СУД\nОПРЕДЕЛЕНИЕ\nDC-828-03\n" +
    "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS уведомить гражданина Nero Cardero (123456) " +
    "и прокурора Lin Fox (789012) о настоящем определении.";
  const result = parseCourtDocuments(source);
  assert.ok(result.recipients.includes("Nero Cardero"), "citizen must be included");
  assert.ok(result.recipients.includes("Lin Fox"), "prosecutor must be included");
  assert.equal(result.recipients.length, 2);
});

test("extracts a judge and judicial secretary named in a DC-828-05 notice order", () => {
  const source = [
    "ОКРУЖНОЙ СУД ШТАТА SAN ANDREAS",
    "ОПРЕДЕЛЕНИЕ",
    "DC-828-05",
    "Окружной судья Alex North рассмотрел материалы дела.",
    "ОПРЕДЕЛИЛ:",
    "1. Поручить USSS уведомить судью Dobrynya Hatred, судебного секретаря Mary Fox, прокурора Nero Cardero и гражданина Lin Fox о принятом определении."
  ].join("\n");
  const result = parseCourtDocuments(source);
  for (const name of ["Dobrynya Hatred", "Mary Fox", "Nero Cardero", "Lin Fox"]) {
    assert.ok(result.recipients.includes(name), name + " must be included as a notice recipient");
    assert.ok(result.instructionRecipients.includes(name), name + " must be included in the USSS notice assignment");
  }
  assert.equal(result.recipients.length, 4);
  assert.match(result.usssInstructions, /USSS уведомить судью Dobrynya Hatred, судебного секретаря Mary Fox/i);
  assert.ok(!result.recipients.includes("Alex North"), "a judge named only in the document header is not a notice recipient");
});

test("recognizes a female citizen as a notification recipient", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданку Mary Fox о принятом определении.";
  const result = parseCourtDocuments(source);
  assert.ok(result.recipients.includes("Mary Fox"));
});

test("extracts an English recipient written directly after the verb without a role", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS уведомить Nick Moon о настоящем определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nick Moon"]);
});

test("extracts an English bare name and a role-labeled prosecutor from the same clause", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить Nick Moon и прокурора Nero Cardero о принятом определении.";
  const result = parseCourtDocuments(source);
  assert.ok(result.recipients.includes("Nick Moon"));
  assert.ok(result.recipients.includes("Nero Cardero"));
});

test("never turns Russian institution fragments into recipients and canonicalizes OCR lookalikes", () => {
  const source =
    "Участник судебного дела: Соединенных Штатов Америки. " +
    "Участник судебного дела: Секретной Соединенных. " +
    "Участник судебного дела: Соединенных Штатов. " +
    "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Nеro Cardero о настоящем определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nero Cardero"]);
  assert.deepEqual(
    splitRecipientInput("Nero Cardero\nСоединенных Штатов Америки\nСекретной Соединенных"),
    ["Nero Cardero"]
  );
});

test("extracts English Case No/SC identifiers containing letters and digits", () => {
  const cases = [
    ["Case No/SC-2026-0042", "SC-2026-0042"],
    ["Case No. SC 12/2026", "SC 12/2026"],
    ["Case No 56/SC-2", "56/SC-2"],
    ["по делу № SC-12/2026", "SC-12/2026"]
  ];
  for (const [source, expected] of cases) {
    const result = parseCourtDocuments(source);
    assert.equal(result.caseNumber, expected, source);
  }
});

test("does not mistake the Case No label for the full identifier", () => {
  const result = parseCourtDocuments("Case No/SC-2026-0042. Окружной суд. Определение.");
  assert.equal(result.caseNumber, "SC-2026-0042");
});


test("splits SC 806/06 into case number and published document number", () => {
  const result = parseCourtDocuments("Case No/SC 806/06. ОПРЕДЕЛЕНИЕ от 22.12.2026.");
  assert.equal(result.caseNumber, "SC 806");
  assert.equal(result.actNumber, "SC 806/06");
});

test("corrects OCR-confused Cyrillic В to 8 inside SC identifiers only", () => {
  const result = parseCourtDocuments("Case No/SC В06/О6. ОПРЕДЕЛЕНИЕ от 22.12.2026. В отделении суда.");
  assert.equal(result.caseNumber, "SC 806");
  assert.equal(result.actNumber, "SC 806/06");
});

test("keeps a four-digit slash suffix as part of a case number", () => {
  const result = parseCourtDocuments("Case No. SC 12/2026. ОПРЕДЕЛЕНИЕ.");
  assert.equal(result.caseNumber, "SC 12/2026");
  assert.equal(result.actNumber, "");
});

test("extracts a plain SC case reference without a Case No label", () => {
  const result = parseCourtDocuments("Рассмотрев дело SC 804, суд постановил.");
  assert.equal(result.caseNumber, "SC 804");
});

test("keeps /06 only in the published document number and normalizes OCR B/В to 8", () => {
  const sources = [
    "Case No/SC/B06/06. ОПРЕДЕЛЕНИЕ от 22.12.2026.",
    "Case No/SC/В06/06. ОПРЕДЕЛЕНИЕ от 22.12.2026.",
    "Case No/SC В06/О6. ОПРЕДЕЛЕНИЕ от 22.12.2026."
  ];
  for (const source of sources) {
    const result = parseCourtDocuments(source);
    assert.equal(result.caseNumber, "SC 806", source);
    assert.equal(result.actNumber, "SC 806/06", source);
  }
});

test("does not invent a /06 suffix when the source contains only an SC case number", () => {
  const result = parseCourtDocuments("Case No/SC 806. ОПРЕДЕЛЕНИЕ от 22.12.2026.");
  assert.equal(result.caseNumber, "SC 806");
  assert.equal(result.actNumber, "");
});

test("uses the current user's RP name and static ID, without hard-coded employee buttons", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('const rpName = String(profile.rpName || "").trim();'));
  assert.ok(page.includes('const senderName = rpName || fullName || displayName;'));
  assert.ok(page.includes('const staticId = String(profile.staticId || "").trim();'));
  assert.ok(page.includes('window.addEventListener("majestic:staff-session-ready"'));
  assert.ok(page.includes('window.addEventListener("majestic:staff-session-cleared"'));
  assert.ok(page.includes('fetch("/api/auth/me"'));
  assert.doesNotMatch(page, /Cobalt Majestic|Alexa Majestic|agent-preset|data-agent-preset/);
});

test("strips attached Cyrillic 'по' from an English surname", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Nero Carderoпо делу DC-828. " +
    "2. Уведомить прокурора Lin Fox о настоящем определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nero Cardero", "Lin Fox"]);
});

test("recognizes OCR Latin 'no' as attached Cyrillic 'по' before the Russian word 'делу'", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Nero Carderono делу DC-828.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nero Cardero"]);
});

test("does not strip a real English surname ending in 'no' or 'po' without Russian continuation", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Nero Carderono. " +
    "2. Уведомить гражданина Alex Carderopo.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nero Carderono", "Alex Carderopo"]);
});

test("keeps similar-looking names as separate recipients and creates one entry per line", () => {
  assert.deepEqual(
    splitRecipientInput("Nero Carderono\\nNero Cardero\\nLin Fox\\nJared Orlov"),
    ["Nero Carderono", "Nero Cardero", "Lin Fox", "Jared Orlov"]
  );
});

test("does not merge different people solely because their surnames share a prefix", () => {
  assert.deepEqual(
    deduplicateRecipients(["Nero Carderono", "Nero Cardero"]),
    ["Nero Carderono", "Nero Cardero"]
  );
});

test("renders and copies one separate notice for every recipient line", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes("return splitRecipientInput(value('recipient'));"));
  assert.ok(page.includes("names.forEach((name, index) => {"));
  assert.ok(page.includes("body.textContent = buildMessage(name);"));
  assert.ok(page.includes("recipients().map(name => buildMessage(name))"));
  assert.ok(page.includes("copyText(all, $('copyForm'))"));
});

test("deduplicates repeated recipient names from the notification list", () => {
  assert.deepEqual(
    deduplicateRecipients(["Nari Cardero", "Nari Cardero", "  nari   cardero  "]),
    ["Nari Cardero"]
  );
});

test("deduplicates the same person when OCR attaches a trailing dash to the surname", () => {
  assert.deepEqual(
    deduplicateRecipients(["Nik Morn-", "Nik Morn"]),
    ["Nik Morn"]
  );
  const result = parseCourtDocuments(
    "ОПРЕДЕЛИЛ: 1. Уведомить директора FIB Nik Morn- о настоящем определении. " +
    "2. Уведомить гражданина Nik Morn о публикации акта."
  );
  assert.deepEqual(result.recipients, ["Nik Morn"]);
});

test("deduplicates OCR names when one occurrence loses spaces or uses Cyrillic lookalikes", () => {
  assert.deepEqual(
    deduplicateRecipients(["Nari Carderono", "NariCarderono", "Narі Carderono"]),
    ["Nari Carderono"]
  );
});

test("deduplicates repeated recipient names before generating messages", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Nari Cardero. " +
    "2. Уведомить Nari Cardero и прокурора Nari Cardero.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nari Cardero"]);
});

test("derives DC-828 as the case number from published act DC-828-03 when OCR missed the case line", () => {
  const source = "ОПРЕДЕЛЕНИЕ от 21.12.2026 DC-828-03. По делу в, которое рассматривает Окружной суд.";
  const result = parseCourtDocuments(source);
  assert.equal(result.caseNumber, "DC-828");
  assert.equal(result.actNumber, "DC-828-03");
});

test("extracts numeric hyphenated case numbers and rejects a lone OCR letter after 'по делу'", () => {
  const numeric = parseCourtDocuments("ОПРЕДЕЛЕНИЕ. По делу 10-8-2-8 рассматривает Окружной суд.");
  assert.equal(numeric.caseNumber, "10-8-2-8");
  const noise = parseCourtDocuments("ОПРЕДЕЛЕНИЕ. По делу в, которое рассматривает Окружной суд.");
  assert.equal(noise.caseNumber, "");
});

test("extracts DC-828 from an explicit case-number phrase while preserving the full document code", () => {
  const result = parseCourtDocuments("По делу DC-828. ОПРЕДЕЛЕНИЕ DC-828-03 от 21.12.2026.");
  assert.equal(result.caseNumber, "DC-828");
  assert.equal(result.actNumber, "DC-828-03");
});

test("preserves the DC- prefix in the case number when the document act is DC-828-03", () => {
  const result = parseCourtDocuments("ОПРЕДЕЛЕНИЕ от 21.12.2026. По делу №828, которое рассматривает Окружной суд. DC-828-03.");
  assert.equal(result.caseNumber, "DC-828");
  assert.equal(result.actNumber, "DC-828-03");
});


test("recognizes labelled act numbers and numbered participants in a different Supreme Court layout", () => {
  const source = [
    "SUPREME COURT OF THE STATE OF SAN ANDREAS",
    "ОПРЕДЕЛЕНИЕ",
    "Номер дела: 1",
    "В тексте далее несколько раз указано по делу №811.",
    "Дата акта: 22.02.2026",
    "Номер определения: VS-2026-0001",
    "Участники судебного дела:",
    "1. Wal",
    "2. YI",
    "3. Newd Ove",
    "4. SLAG",
    "5. Rd Oly",
    "6. Walls",
    "7. TH TCT EIT",
    "8. Kez Orlov"
  ].join("\n");
  const result = parseCourtDocuments(source);
  assert.equal(result.caseNumber, "811");
  assert.equal(result.actNumber, "VS-2026-0001");
  assert.equal(result.actDate, "2026-02-22");
  assert.equal(result.court, "Верховный");
  assert.equal(result.documentType, "определение");
  assert.deepEqual(result.recipients, ["Newd Ove", "Kez Orlov"]);
});


test("recognizes SC 811/02 and the operative Supreme Court notice template across two scanned pages", () => {
  const captionPage = [
    "SC/811/02 (Rev. 23/12/2026) / Order SUPREME COURT R= for the State of San Andreas",
    "Itto Divine ) Plaintiff ) v ) Case No. SC/811/02",
    "Walis Makleon, Ismail Immortal ) Defendants )",
    "ОПРЕДЕЛЕНИЕ О ПРИОБЩЕНИИ ОБЪЯСНЕНИЙ И МАТЕРИАЛОВ",
    "Верховный суд штата San-Andreas в лице Верховного судьи Cosmo Sirius",
    "рассмотрев письменные объяснения Губернатора штата San-Andreas Sergi Cardero",
    "и материалы Директора Federal Investigation Bureau Nik Morn."
  ].join("\n");
  const operativePage = [
    "8. Поручить судебным приставам (агентам Секретной службы США) незамедлительно",
    "уведомить о вынесении настоящего определения истца Мю Divine, ответчиков",
    "Walis Makleon и Ismail Immortal, Губернатора штата San-Andreas Sergi Cardero,",
    "Директора FIB Nik Mom и Офис Генерального прокурора (статьи 1.7.4, 1.7.18)."
  ].join("\n");
  const caption = parseCourtDocuments(captionPage);
  const operative = parseCourtDocuments(operativePage);
  assert.equal(caption.caseNumber, "SC 811");
  assert.equal(caption.actNumber, "SC 811/02");
  assert.equal(caption.actDate, "2026-12-23");
  assert.equal(caption.court, "Верховный");
  assert.equal(operative.documentType, "определение");
  assert.match(operative.usssInstructions, /уведомить о вынесении настоящего определения/i);
  assert.deepEqual(
    operative.instructionRecipients,
    ["Walis Makleon", "Ismail Immortal", "Sergi Cardero", "Nik Mom"]
  );
  assert.ok(
    !operative.instructionRecipients.some(name => name.includes("San-Andreas")),
    "state name must not be joined to the governor's personal name"
  );
});

test("rejects short OCR fragments and incomplete one-token names in participant lists", () => {
  const source = [
    "Участники дела:",
    "1. Wal",
    "2. YI",
    "3. SLAG",
    "4. Rd Oly",
    "5. Walls",
    "6. TH TCT EIT",
    "7. Kez Orlov"
  ].join("\n");
  assert.deepEqual(parseCourtDocuments(source).recipients, ["Kez Orlov"]);
});

test("supports common Russian and English act-number caption labels and excludes dates", () => {
  const cases = [
    ["Номер акта: VS-2026-0001", "VS-2026-0001"],
    ["Номер определения № 442-08", "442-08"],
    ["Act No. DC-830-01", "DC-830-01"],
    ["Document Number: 12345", "12345"]
  ];
  for (const [source, expected] of cases) {
    assert.equal(parseCourtDocuments(source).actNumber, expected, source);
  }
  assert.equal(parseCourtDocuments("Номер акта: 22.02.2026").actNumber, "");
});

test("task analysis uses Gemini document intake and preserves classic parser bootstrap", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('const TASK_OCR_VERSION = "20261224-gemini-single-response-v1"'));
  assert.ok(page.includes("window.__majesticModuleLoadError"));
  assert.ok(page.includes("Модуль анализа документов не запустился"));
  assert.ok(page.includes("majestic-ai.browser.js?v=20261225-name-edge-punctuation-v1"));
  assert.ok(page.includes("function taskGeminiDocumentsApi(taskId)"));
  assert.ok(page.includes("/gemini-documents"));
  assert.ok(!page.includes("tesseract.js@5.1.1"));
  assert.ok(!page.includes("pdfjs-dist@3.11.174"));
});
test("rejects one-token OCR fragments even when they follow a participant role", () => {
  const singleToken = parseCourtDocuments("Участник: Walis. ОПРЕДЕЛИЛ: 1. Уведомить Walis о публикации акта.");
  assert.deepEqual(singleToken.recipients, []);
  const fullName = parseCourtDocuments("Участник: Walis Makleon. ОПРЕДЕЛИЛ: 1. Уведомить Walis Makleon о публикации акта.");
  assert.deepEqual(fullName.recipients, ["Walis Makleon"]);
});


test("rebuilds cached recipients from current OCR and removes rejected legacy OCR fragments", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const start = page.indexOf("const restoredRecipients = deduplicateRecipients([");
  const end = page.indexOf("]);", start);
  assert.ok(start >= 0 && end > start, "cached recipient reconstruction must be present");
  const reconstruction = page.slice(start, end);
  assert.ok(reconstruction.includes("...restoredDocumentRecipients"));
  assert.ok(reconstruction.includes("...extraSavedNames"));
  assert.ok(reconstruction.includes("...restoredOfficeContacts.map(contact => contact.name)"));
  assert.ok(!reconstruction.includes("saved.analysis.recipients"),
    "stale cached OCR recipients must not be reintroduced");
  assert.ok(page.includes("officeContacts: restoredOfficeContacts"));
  assert.ok(page.includes("JSON.stringify(restoredOfficeContacts)"));
});


test("marks restored cached OCR analyses as authoritative rebuilds for the server", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('rebuildFromSources: sourceDocuments.some(item => String(item?.text || "").trim())'));
  assert.ok(page.includes("extractedFromPrimary.actNumber || savedParsed.actNumber"));
  assert.ok(page.includes("extractedFromPrimary.caseNumber || savedParsed.caseNumber"));
});

test("defines a pink-red M favicon matching the Majestic brand mark", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('rel="icon" type="image/svg+xml"'));
  assert.ok(page.includes("%23ff2a73"));
  assert.ok(page.includes("%23d9004b"));
  assert.ok(page.includes("%3EM%3C/text%3E"));
});

test("styles the AI recognition button with the official Majestic pink-red logo gradient", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const buttonStyle = page.match(/\.btn-ai \{[^}]+\}/)?.[0] ?? "";
  assert.ok(buttonStyle.includes("background:linear-gradient(110deg,#ff2a73,#d9004b)"));
  assert.ok(buttonStyle.includes("color:#fff"));
  assert.ok(page.includes(".btn-ai:hover { filter:brightness(1.06)"));
});


test("shows an animated person pointing at the upload control with a speech bubble", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('class="upload-guide"'));
  assert.ok(page.includes('class="upload-guide-person"'));
  assert.ok(page.includes('class="upload-guide-svg"'));
  assert.ok(page.includes('class="upload-guide-bubble" role="note">Добавьте документ</div>'));
  assert.ok(page.includes('class="upload-zone" for="documentFiles"'));
  assert.ok(page.includes("@keyframes upload-guide-enter"));
  assert.ok(page.includes("@keyframes upload-bubble-pop"));
  assert.ok(page.includes("prefers-reduced-motion: reduce"));
});



test("deduplicates the same person when the operative order and prosecutor section use different name lengths", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Ricardo Mateo Cardero " +
    "и прокурора Ricardo Cardero о принятом определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Ricardo Mateo Cardero"]);
});

test("deduplicates a mixed Latin/Cyrillic OCR spelling of the same prosecutor name", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Nero Cardero " +
    "и прокурора Nеro Cardero о принятом определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Nero Cardero"]);
});

test("does not merge different people who share first and last names but have different middle names", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина Ricardo Mateo Cardero " +
    "и прокурора Ricardo Daniel Cardero о принятом определении.";
  const result = parseCourtDocuments(source);
  assert.equal(result.recipients.length, 2);
});

test("extracts every person from a plural participant list with RP statics", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS уведомить всех участников процесса: " +
    "Walis Makleon (123456), Lin Fox (234567), Jared Orlov (345678) о настоящем определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Walis Makleon", "Lin Fox", "Jared Orlov"]);
});

test("recognizes participants listed after a plural role even without a notification verb", () => {
  const source = "Участники дела: Walis Makleon (123456), Lin Fox (234567), Jared Orlov (345678).";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Walis Makleon", "Lin Fox", "Jared Orlov"]);
});

test("does not treat an uppercase Russian OCR fragment as a person's name", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить гражданина ОЙ ПРОВЕРКИ о настоящем определении. " +
    "2. Уведомить гражданина Walis Makleon о настоящем определении.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Walis Makleon"]);
});

test("extracts both parties when the case template omits the numbered case prefix", () => {
  const source = "Дело SC 811. Walis Makleon (123456) против Lin Fox (234567).";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Walis Makleon", "Lin Fox"]);
});

test("finds direct notification names in the full document outside numbered operative points", () => {
  const source = "В тексте определения указано: уведомить Walis Makleon и Lin Fox о публикации акта. " +
    "ОПРЕДЕЛИЛ: 1. Определение направить в архив.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, ["Walis Makleon", "Lin Fox"]);
});



test("creates separate notices for the saved General Prosecutor, FIB director, and Governor's Administration contacts", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const startMarker = "// COURT_NOTICE_CONTACTS_BEGIN";
  const endMarker = "// COURT_NOTICE_CONTACTS_END";
  const start = page.indexOf(startMarker);
  const end = page.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, "local court-notice matcher must be present");
  const matcherSource = page.slice(start + startMarker.length, end) + "\nextractCourtNoticeContacts";
  const extractCourtNoticeContacts = runInNewContext(matcherSource);
  const contacts = extractCourtNoticeContacts(
    "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS уведомить администрацию губернатора, " +
    "директора ФИБов и Генерального прокурора о настоящем определении."
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(contacts)).map(contact => [contact.name, contact.number]),
    [
      ["Kez Orlov", "27913542"],
      ["Nik Morn", "12221222"],
      ["Leon Cardero", "55668603"]
    ]
  );
});

test("recognizes formal FIB and General Prosecutor aliases in a court notification order", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const startMarker = "// COURT_NOTICE_CONTACTS_BEGIN";
  const endMarker = "// COURT_NOTICE_CONTACTS_END";
  const start = page.indexOf(startMarker);
  const end = page.indexOf(endMarker, start);
  const matcherSource = page.slice(start + startMarker.length, end) + "\nextractCourtNoticeContacts";
  const extractCourtNoticeContacts = runInNewContext(matcherSource);
  const contacts = extractCourtNoticeContacts(
    "ПОСТАНОВИЛ: Поручить USSS направить уведомление руководителю Федерального бюро расследований " +
    "и генпрокурору."
  );
  assert.deepEqual(JSON.parse(JSON.stringify(contacts)).map(contact => contact.name), ["Kez Orlov", "Nik Morn"]);
});

test("does not create agency notices for negated notification instructions or mere mentions", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const startMarker = "// COURT_NOTICE_CONTACTS_BEGIN";
  const endMarker = "// COURT_NOTICE_CONTACTS_END";
  const start = page.indexOf(startMarker);
  const end = page.indexOf(endMarker, start);
  const matcherSource = page.slice(start + startMarker.length, end) + "\nextractCourtNoticeContacts";
  const extractCourtNoticeContacts = runInNewContext(matcherSource);
  assert.deepEqual(
    JSON.parse(JSON.stringify(extractCourtNoticeContacts(
      "Не требуется уведомлять администрацию губернатора. " +
      "Директора ФИБов не нужно оповещать. Генерального прокурора не следует уведомлять."
    ))),
    []
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(extractCourtNoticeContacts("Администрация губернатора указана в деле, а FIB упоминается в приложении."))),
    []
  );
});

test("inserts required saved agency contacts into the NOTICE recipient list with their numbers", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes("const officeContacts = extractCourtNoticeContacts(sourceText);"));
  assert.ok(page.includes("...officeContacts.map(contact => contact.name)"));
  assert.ok(page.includes("personNumberCache.set(key, contact.number);"));
  assert.ok(page.includes("personNumberLookupDone.add(key);"));
});


const districtCourtSlashFormatSample =
  "DISTRICT COURT for the State of San Andreas\n" +
  "DC/829/01 - 22.12.2026 / Order\n" +
  "Itto Divine\nPlaintiff\n" +
  "Офис Генеральной прокуратуры штата San-Andreas\nDefendant\n" +
  "Case No. DC/829/01\n" +
  "ОПРЕДЕЛЕНИЕ о принятии административного иска к производству и об истребовании доказательств\n" +
  "Окружной суд штата San-Andreas рассмотрел исковое заявление №829 и ходатайство Itto Divine.\n" +
  "УСТАНОВИЛ: 22.12.2026 Itto Divine обратился в суд от собственного имени.\n" +
  "ОПРЕДЕЛИЛ:\n" +
  "1. Принять к производству административный иск №829 Itto Divine к Офису Генеральной прокуратуры штата San-Andreas.\n" +
  "10. Поручить судебным приставам USSS незамедлительно уведомить стороны, вручить руководству ответчика копию определения и сообщить суду время уведомления. Судебные уведомления и доступные для выдачи копии актов направлять истцу.";

test("parses slash-form DC act number, District Court caption, administrative claim, and Plaintiff label", () => {
  const result = parseCourtDocuments(districtCourtSlashFormatSample);
  assert.equal(result.caseNumber, "DC-829");
  assert.equal(result.actNumber, "DC/829/01");
  assert.equal(result.actDate, "2026-12-22");
  assert.equal(result.court, "Окружной");
  assert.equal(result.documentType, "определение");
  assert.equal(result.caseType, "административный иск");
  assert.ok(result.recipients.includes("Itto Divine"));
  assert.ok(!result.recipients.some(name => /офис|прокуратур|general|prosecutor/i.test(name)),
    "the General Prosecutor's Office caption must not be added as a human recipient");
  assert.match(result.usssInstructions, /судебным приставам USSS незамедлительно уведомить стороны/i);
});

test("supports slash and dash mixed DC document-number separators", () => {
  assert.equal(parseCourtDocuments("DC-829/01. ОПРЕДЕЛЕНИЕ от 22.12.2026.").actNumber, "DC-829/01");
  assert.equal(parseCourtDocuments("DC/829-01. ОПРЕДЕЛЕНИЕ от 22.12.2026.").actNumber, "DC/829-01");
  assert.equal(parseCourtDocuments("DC-829-01. ОПРЕДЕЛЕНИЕ от 22.12.2026.").actNumber, "DC-829-01");
});

test("maps an institutional General Prosecutor defendant to the saved contact for party-wide notice orders", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const startMarker = "// COURT_NOTICE_CONTACTS_BEGIN";
  const endMarker = "// COURT_NOTICE_CONTACTS_END";
  const start = page.indexOf(startMarker);
  const end = page.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start);
  const matcherSource = page.slice(start + startMarker.length, end) + "\nextractCourtNoticeContacts";
  const extractCourtNoticeContacts = runInNewContext(matcherSource);
  const contacts = JSON.parse(JSON.stringify(extractCourtNoticeContacts(districtCourtSlashFormatSample)));
  assert.deepEqual(contacts.map(contact => [contact.name, contact.number]), [
    ["Kez Orlov", "27913542"]
  ]);
});

test("keeps party-wide institutional contact matching subject to an affirmative order", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const startMarker = "// COURT_NOTICE_CONTACTS_BEGIN";
  const endMarker = "// COURT_NOTICE_CONTACTS_END";
  const start = page.indexOf(startMarker);
  const end = page.indexOf(endMarker, start);
  const matcherSource = page.slice(start + startMarker.length, end) + "\nextractCourtNoticeContacts";
  const extractCourtNoticeContacts = runInNewContext(matcherSource);
  const negative = districtCourtSlashFormatSample.replace(
    "уведомить стороны, вручить руководству ответчика копию определения",
    "не уведомлять стороны и не вручать руководству ответчика копию определения"
  );
  assert.deepEqual(JSON.parse(JSON.stringify(extractCourtNoticeContacts(negative))), []);
});

test("offers administrative claim as a selectable case type in the court notice form", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('<option value="административный иск">Административный иск</option>'));
});


test("does not turn a shortened General Prosecutor Office OCR caption into a person", () => {
  const source = "ОПРЕДЕЛИЛ: 1. Уведомить стороны и вручить руководству ответчика копию определения. " +
    "Офис Генеральной прокуратуры штата San-Andreas.";
  const result = parseCourtDocuments(source);
  assert.ok(!result.recipients.some(name => /офис|генеральной|прокуратур/i.test(name)));
});


test("extracts names from task descriptions and merges duplicates across sources", () => {
  const documentRecipients = parseCourtDocuments(
    "Исковое заявление №830 Lin Fox (211225) против Jared Orlov (249239). " +
    "ОПРЕДЕЛИЛ: 1. Обязать USSS уведомить Nero Cardero."
  ).recipients;
  const descriptionRecipients = extractNamedRecipients(
    "Дополнительно уведомить Nero Cardero и Lin Fox. Направить копию Jared Orlov."
  );
  const instructionRecipients = extractNamedRecipients(
    "В дополнительной инструкции указать Lin Fox и нового адресата Max Stone."
  );
  assert.deepEqual(
    deduplicateRecipients([...documentRecipients, ...descriptionRecipients, ...instructionRecipients]),
    ["Lin Fox", "Jared Orlov", "Nero Cardero", "Max Stone"]
  );
});

test("does not interpret institution and court labels as people in free-form descriptions", () => {
  assert.deepEqual(extractNamedRecipients(
    "Офис Генеральной прокуратуры штата San-Andreas. " +
    "Секретная Служба США. Окружной Суд. Дополнительное Задание."
  ), []);
});


test("uses the district court in a real multiline OCR heading, not a later appellate-court mention", () => {
  const source = "ОКРУЖНОЙ СУД САН-АНДРЕАСА\n" +
    "ОПРЕДЕЛЕНИЕ\nот 22.12.2026\nDC-829-01\n" +
    "По делу, которое также рассматривалось Апелляционным судом штата San Andreas.\n" +
    "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS уведомить участников дела.";
  const result = parseCourtDocuments(source);
  assert.equal(result.court, "Окружной");
});

test("uses the appellate court when it is actually named in a real multiline document heading", () => {
  const source = "АПЕЛЛЯЦИОННЫЙ СУД САН-АНДРЕАСА\n" +
    "ОПРЕДЕЛЕНИЕ\nот 22.12.2026\nDC-829-01\n" +
    "Ранее дело рассматривал Окружной суд штата San Andreas.";
  const result = parseCourtDocuments(source);
  assert.equal(result.court, "Апелляционный");
});

test("does not create a notice for an incomplete one-word participant fragment", () => {
  const source = "ОКРУЖНОЙ СУД САН-АНДРЕАСА\n" +
    "ОПРЕДЕЛЕНИЕ\nот 22.12.2026\nDC-830-01\n" +
    "Участники дела: Walls.\n" +
    "ОПРЕДЕЛИЛ: 1. Обязать сотрудников USSS уведомить участников дела.";
  const result = parseCourtDocuments(source);
  assert.deepEqual(result.recipients, []);
});


test("prefers the first ten non-empty OCR lines and falls back to the full document when the header has no court", () => {
  const variants = [
    ["ОКРУЖНОЙ СУД ШТАТА САН-АНДРЕАС", "Окружной"],
    ["ВЕРХОВНЫЙ СУД ШТАТА САН-АНДРЕАС", "Верховный"],
    ["АПЕЛЛЯЦИОННЫЙ СУД ШТАТА САН-АНДРЕАС", "Апелляционный"]
  ];
  for (const [heading, expected] of variants) {
    const source = [
      "ОПРЕДЕЛЕНИЕ", "от 22.12.2026", "Номер документа",
      "Строка 4", "Строка 5", "Строка 6", heading,
      "Строка 8", "Строка 9", "Строка 10",
      "В тексте далее упоминается другой суд."
    ].join("\n");
    assert.equal(parseCourtDocuments(source).court, expected, heading);
  }
  const outsideHeader = Array.from({length: 10}, (_, i) =>
    "Служебная строка " + (i + 1)
  ).join("\n") + "\nОкружной суд штата Сан-Андреас";
  assert.equal(parseCourtDocuments(outsideHeader).court, "Окружной", "a later standalone court caption must be found in the full document");
});

test("uses the full document context to distinguish the issuing court from a prior court mention", () => {
  const firstTenLines = Array.from({length: 10}, (_, i) =>
    "Служебная строка " + (i + 1)
  ).join("\n");
  const source = firstTenLines + "\n" +
    "Ранее дело рассматривалось Апелляционным судом штата San Andreas.\n" +
    "Окружной суд штата San Andreas рассмотрел материалы дела и постановил: удовлетворить заявление.";
  assert.equal(parseCourtDocuments(source).court, "Окружной");
});

test("identifies an appellate issuing court from its action when a lower court is also mentioned", () => {
  const firstTenLines = Array.from({length: 10}, (_, i) =>
    "Строка документа " + (i + 1)
  ).join("\n");
  const source = firstTenLines + "\n" +
    "Апелляционный суд штата San Andreas отменил решение Окружного суда и постановил направить дело на новое рассмотрение.";
  assert.equal(parseCourtDocuments(source).court, "Апелляционный");
});

test("ignores a combined-file separator but still reads the first line of the document", () => {
  const source = "--- court-order-829.pdf ---\n" +
    "ОКРУЖНОЙ СУД ШТАТА САН-АНДРЕАС\n" +
    "ОПРЕДЕЛЕНИЕ\n" +
    "Дело ранее направлялось в Апелляционный суд.";
  assert.equal(parseCourtDocuments(source).court, "Окружной");
});

test("recognizes the court when it appears after the first line but within the first ten", () => {
  const source = [
    "ОПРЕДЕЛЕНИЕ ОТ 22.12.2026",
    "Апелляционный суд штата San Andreas",
    "В тексте дела есть и более поздние упоминания Верховного суда."
  ].join("\n");
  assert.equal(parseCourtDocuments(source).court, "Апелляционный");
});

test("rebuilds the issuing court from all saved OCR pages when the caption is on a later image", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.match(page, /function courtFromSourceDocuments\(sourceDocuments\)/);
  assert.match(page, /const authoritativeCourt = courtFromSourceDocuments\(sourceDocuments\) \|\| extractedFromPrimary\.court \|\| ""/);
  assert.match(page, /parsed\.court = courtFromSourceDocuments\(usableDocuments\)/);
  assert.ok(page.includes('const sourceText = usableDocuments.map(item => String(item.text || "")).join("\\n\\n")'));
  assert.match(page, /taskGeminiDocumentsApi\(task\.id\)/);
});


test("UI fallback resolves generic applicant and opposing-party instructions from a named claim caption", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const start = page.indexOf("function isConfirmedTaskNoticeRecipient(item)");
  const end = page.indexOf("function getConfirmedTaskNoticeRecipientRecords(result)", start);
  const displayStart = page.indexOf("function normalizePersonDisplayName(name)");
  const displayEnd = page.indexOf("\n      // Keep these locally saved RP contacts", displayStart);
  const keyStart = page.indexOf("const normalizePersonKey =");
  const keyEnd = page.indexOf(";", keyStart) + 1;
  assert.ok(start >= 0 && end > start, "recipient confirmation and OCR fallback helpers must be present");
  assert.ok(displayStart >= 0 && displayEnd > displayStart, "canonical person display normalizer must be present");
  assert.ok(keyStart >= 0 && keyEnd > keyStart, "canonical person identity key must be present");
  const context = {};
  const dependencies = page.slice(displayStart, displayEnd) + "\n" + page.slice(keyStart, keyEnd);
  runInNewContext(
    dependencies + "\n" + page.slice(start, end) + "\nthis.resolveRecipients = getOcrGroundedTaskNoticeRecipients;",
    context
  );
  const evidence =
    "уведомить об настоящем ходатайстве, о настоящем определении и о дальнейших процессуальных действиях " +
    "всех участников, указанных в настоящем определении, включая заявителя, противоположную сторону, " +
    "а также иных лиц";
  const caption =
    "Исковое заявление в Окружной суд №828 Lin Fox (211225) против (VS) Jared Orlov (249239)";
  const result = context.resolveRecipients({
    instructionAnalysis: {
      actions: [{ evidence, responsible: "USSS employees" }],
      recipients: []
    },
    sourceDocuments: [{ name: "document-EA9CC1.jpeg", text: caption }]
  });
  const names = JSON.parse(JSON.stringify(result.map(item => item.name)));
  assert.deepEqual(names, ["Lin Fox", "Jared Orlov"]);
});

test("shows saved recipient phone numbers with copy and inline edit controls", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.match(page, /function createPersonNumberControl\(name, options = \{\}\)/);
  assert.match(page, /className = "person-number-copy"/);
  assert.match(page, /className = "person-number-edit"/);
  assert.match(page, /control\.dataset\.editing = "true"/);
  assert.match(page, /personDirectoryRequest\("\/api\/people\/numbers\/save"/);
  assert.match(page, /personNumberSaved\.add\(key\)/);
  assert.match(page, /function renderPersonNumberControl\(control\)/);
  const mainRenderer = page.slice(page.indexOf("function render() {"), page.indexOf("async function copyText", page.indexOf("function render() {")));
  assert.match(mainRenderer, /createPersonNumberControl\(name\)/);
  assert.doesNotMatch(mainRenderer, /createElement\('input'\).*person-number-input/s);
  const taskRenderer = page.slice(page.indexOf("function renderTaskNoticePanel"), page.indexOf("function refreshTaskNoticePanels"));
  assert.match(taskRenderer, /createPersonNumberControl\(name, \{/);
  assert.match(page, /\.person-number-copy/);
  assert.match(page, /\.person-number-edit/);
});



test("task analysis explicitly drains queued cards after the module becomes ready", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes("window.__majesticPendingTaskCards = []"));
  assert.ok(page.includes("window.__majesticPendingTaskCards.push"));
  assert.ok(page.includes("queuedTaskCards.forEach"));
  assert.ok(page.includes("entry.start()"));
  assert.ok(page.includes("analysisBootstrapTimer = window.setTimeout"));
  assert.ok(page.includes("}, 5000);"));
  assert.ok(page.includes("Модуль анализа документов не запустился"));
  assert.ok(page.includes("function reportTaskModuleFailure(message)"));
  assert.ok(page.includes("window.__majesticModuleInitStage"));
  assert.ok(page.includes("Ошибка запуска анализа документов: "));
  assert.ok(page.includes('window.addEventListener("unhandledrejection"'));
  assert.ok(!page.includes('window.addEventListener("majestic:task-analysis-ready", startTaskAnalysis'));
  assert.equal((page.match(/window.addEventListener\("unhandledrejection"/g) || []).length, 1);
  assert.ok(page.includes("function taskGeminiDocumentsApi(taskId)"));
  assert.ok(page.includes("/gemini-documents"));
});

test("classic parser bootstrap reports missing bundle and deduplicates task-list loads", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('<script src="./majestic-ai.browser.js?v=20261225-name-edge-punctuation-v1"></script>'));
  assert.ok(page.includes("const majesticParserExports = window.MajesticAI"));
  assert.ok(page.includes("Классический парсер majestic-ai.browser.js не загрузился"));
  assert.ok(page.includes('window.addEventListener("majestic:task-analysis-error"'));
  assert.ok(page.includes("Ошибка загрузки классического парсера"));
  assert.ok(page.includes("taskCenterLoadPromise"));
  assert.ok(page.includes("loadTaskCenterOnce()"));
  assert.equal((page.match(/function loadTaskCenter\(\)/g) || []).length, 1);
});

test("saved Gemini OCR is reused without a second request when parser versions change", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  const api = readFileSync(new URL("../deploy/majestic-government/api.py", import.meta.url), "utf8");
  assert.match(page, /const TASK_OCR_VERSION = "20261224-gemini-single-response-v1"/);
  assert.doesNotMatch(page, /saved\.analysis\.ocrVersion !== TASK_OCR_VERSION/);
  assert.doesNotMatch(page, /archiveOnly: true/);
  assert.match(page, /archiveWarning/);
  assert.match(api, /cached_analysis\.get\("sourceFilesHash"\) == source_files_hash/);
  assert.doesNotMatch(api, /cached_analysis\.get\("sourceFilesHash"\) == source_files_hash\s+and cached_analysis\.get\("sourceDocuments"\)/);
});


test("each task card can force a complete re-recognition from original attachments", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.ok(page.includes('refreshRecognitionButton.textContent = "Обновить распознавание"'));
  assert.ok(page.includes("cardActions.prepend(refreshRecognitionButton)"));
  assert.ok(page.includes("window.__majesticAnalyzeTaskCard(task,noticePanel,{force:true})"));
  assert.ok(page.includes("noticePanel.hidden = false"));
  const start = page.indexOf("async function analyzeTaskCard(task, panel, options = {})");
  const end = page.indexOf("window.__majesticModuleInitStage = \"Анализатор заданий подготовлен\"", start);
  assert.ok(start >= 0 && end > start, "task analyzer must be present");
  const analyzer = page.slice(start,end);
  assert.ok(analyzer.includes("if (forceRecognition) taskAnalysisCache.delete(cacheKey)"));
  assert.ok(analyzer.includes("queueTaskAnalysis(task,status)"));
  assert.ok(analyzer.includes("generated.documentsRead === generated.documentsTotal"));
  assert.ok(analyzer.includes("rebuildFromSources: true"));
  assert.ok(analyzer.includes("ocrVersion: TASK_OCR_VERSION"));
  assert.ok(analyzer.includes("Старый сохранённый результат не изменён"));
});

test("saved task-analysis API requests time out instead of leaving task cards loading forever", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.match(page, /const controller = new AbortController\(\)/);
  assert.match(page, /controller\.abort\(\), 30000/);
  assert.match(page, /window\.clearTimeout\(timeout\)/);
  assert.match(page, /Сервер не ответил за 30 секунд при загрузке результатов задания/);
});


test("saved task-analysis failures expose HTTP status and response content type", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.match(page, /const responseText = await response\.text\(\)/);
  assert.match(page, /response\.headers\.get\(["']content-type["']\)/i);
  assert.ok(page.includes('response.status + " (" + contentType + ").'));
});


test("prefers the appellate AC act number over the challenged DC decision reference", () => {
  const source = [
    "ОПРЕДЕЛЕНИЕ от 23.12.2026 о принятии апелляционной жалобы № 42 к производству,",
    "частичном удовлетворении ходатайства и истребовании материалов АС-42-01",
    "Апелляционный Суд штата Сан-Андреас в лице Председателя Апелляционного Суда",
    "Karakal (ID-карта № 115055), единолично рассмотрев апелляционную жалобу",
    "Itto Divine на определение Окружного суда от 22.12.2026 № DC-830-01",
    "по иску № 830 к Офису Генеральной прокуратуры штата Сан-Андреас."
  ].join(" ");
  const result = parseCourtDocuments(source);
  assert.equal(result.court, "Апелляционный");
  assert.equal(result.caseNumber, "DC-830");
  assert.equal(result.actNumber, "AC-42-01");
});

test("prefers the issuing Supreme Court document number over a cited prosecutor decree", () => {
  const source = [
    "SC/811/03 (Rev. 23/12/2026) / Order SUPREME COURT for the State of San Andreas",
    "Itio Divine Applicant, Case No. SC/811/03",
    "Walis Makleon, Ismail Immortal Defendants",
    "ОПРЕДЕЛЕНИЕ о приобщении возражений ответчика №2",
    "Верховный суд штата San-Andreas рассматривает материалы по делу №811.",
    "В тексте исследуется Постановление Прокуратуры штата Сан-Андреас № DOJ-VL-213395-055 от 23.12.2026.",
    "Постановление № DOJ-VL-213395-055 принимается к сведению, а пункт 5 определения № SC/811/03 признается исполненным."
  ].join("\\n");
  const result = parseCourtDocuments(source);
  assert.equal(result.court, "Верховный");
  assert.equal(result.caseNumber, "SC 811");
  assert.equal(result.actNumber, "SC 811/03");
});

test("an explicitly labelled number of the current Supreme Court determination beats its case-number suffix", () => {
  const result = parseCourtDocuments([
    "SUPREME COURT OF THE STATE OF SAN ANDREAS",
    "Case No. SC/811/02",
    "Номер определения: VS-2026-0001",
    "Верховный суд штата Сан-Андреас вынес определение."
  ].join("\\n"));
  assert.equal(result.actNumber, "VS-2026-0001");
});


test("task cards use one server-canonical parser result across employee browsers", () => {
  const page = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
  assert.match(page, /const TASK_PARSER_VERSION = "20261225-name-edge-punctuation-v1"/);
  assert.match(page, /saved\.analysis\.parserVersion === TASK_PARSER_VERSION/);
  assert.match(page, /parserVersion: TASK_PARSER_VERSION/);
  assert.match(page, /Every employee reads the same server-canonical parse/);
});

test("normalizes Cyrillic AC prefix in an appellate act heading", () => {
  const result = parseCourtDocuments(
    "ОПРЕДЕЛЕНИЕ от 23.12.2026 АС-42-01. Апелляционный Суд штата Сан-Андреас. " +
    "Жалоба подана на определение Окружного суда № DC-830-01."
  );
  assert.equal(result.actNumber, "AC-42-01");
});
