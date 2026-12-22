const clean = value => String(value ?? "")
  .replace(/[\u200B-\u200D\uFEFF]/g, "")
  .replace(/[–—]/g, "-")
  .replace(/\s+/g, " ")
  .trim();

const normalizePersonNameKey = value => clean(value)
  .normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("ru-RU")
  // OCR can mix visually identical Latin and Cyrillic characters in one name.
  .replace(/[авекмнорстхуёіјѕӏ]/g, char => ({
    "а": "a", "в": "b", "е": "e", "к": "k", "м": "m", "н": "h",
    "о": "o", "р": "p", "с": "c", "т": "t", "х": "x", "у": "y", "ё": "e",
    "і": "i", "ј": "j", "ѕ": "s", "ӏ": "l"
  })[char] ?? char)
  .replace(/[‐‑‒–—-]/g, " ")
  .replace(/[’`´]/g, "'")
  .replace(/[^a-zа-яё']+/giu, " ")
  .replace(/\s+/g, " ")
  .trim();

const samePersonName = (left, right) => {
  const a = normalizePersonNameKey(left).split(" ").filter(Boolean);
  const b = normalizePersonNameKey(right).split(" ").filter(Boolean);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;

  // OCR sometimes joins a first/last name into one token in one occurrence.
  // Compare compact normalized forms before applying the stricter middle-name rules.
  if (a.join("") === b.join("")) return true;

  // OCR may append one or two stray trailing characters to a long surname
  // (for example, "Cardero" -> "Carderono"). Require an exact first name.
  if (a.length === 2 && b.length === 2 && a[0] === b[0]) {
    const shorter = a[1].length <= b[1].length ? a[1] : b[1];
    const longer = a[1].length > b[1].length ? a[1] : b[1];
    if (shorter.length >= 6 && longer.startsWith(shorter) && longer.length - shorter.length <= 2) {
      return true;
    }
  }

  // A role-specific extraction may omit the middle name. Treat "First Last"
  // and "First Middle Last" as the same person, but do not merge two different
  // three-part names that happen to share the same first and last names.
  if (a.length === 2 && b.length === 3) {
    return a[0] === b[0] && a[1] === b[2];
  }
  if (a.length === 3 && b.length === 2) {
    return a[0] === b[0] && a[2] === b[1];
  }
  return false;
};

export const splitRecipientInput = input => {
  const normalized = String(input ?? "")
    .replace(/\\r\\n|\\n|\\r/g, "\n")
    .replace(/\r\n?/g, "\n");
  return deduplicateRecipients(
    normalized.split(/[\n\u2028\u2029;]+/).map(name => name.trim()).filter(Boolean)
  );
};

export const deduplicateRecipients = values => {
  const result = [];
  for (const value of values) {
    const existingIndex = result.findIndex(existing => samePersonName(existing, value));
    if (existingIndex < 0) {
      result.push(value);
      continue;
    }

    // Prefer the shorter form when OCR merely appended 1-2 trailing surname characters.
    const existingParts = normalizePersonNameKey(result[existingIndex]).split(" ").filter(Boolean);
    const candidateParts = normalizePersonNameKey(value).split(" ").filter(Boolean);
    if (existingParts.length === 2 && candidateParts.length === 2 && existingParts[0] === candidateParts[0]) {
      const existingSurname = existingParts[1];
      const candidateSurname = candidateParts[1];
      const shorter = existingSurname.length <= candidateSurname.length ? existingSurname : candidateSurname;
      const longer = existingSurname.length > candidateSurname.length ? existingSurname : candidateSurname;
      if (shorter.length >= 6 && longer.startsWith(shorter) && longer.length - shorter.length <= 2) {
        if (candidateSurname.length < existingSurname.length) result[existingIndex] = value;
        continue;
      }
    }

    // Otherwise keep the most complete display name if one occurrence includes a middle name.
    const existingWords = clean(result[existingIndex]).split(" ").length;
    const candidateWords = clean(value).split(" ").length;
    if (candidateWords > existingWords) result[existingIndex] = value;
  }
  return result;
};

function normalizeOcrIdentifierDigits(value) {
  // OCR may read the digit 8 as Cyrillic В or Latin B, and may add a slash after SC.
  // Normalize only the numeric part of an SC identifier, leaving ordinary prose alone.
  return String(value ?? "").replace(
    /\bS[CС]\s*\/?\s*([0-9ВвBbОоOoОо]{1,8})(?:\s*\/\s*([0-9ВвBbОоOoОо]{1,3}))?(?![0-9ВвBbОоOoОо])/giu,
    (_match, mainNumber, suffix) => {
      const normalizeDigits = part => part
        .replace(/[ВвBb]/g, "8")
        .replace(/[ОоOo]/g, "0");
      return "SC " + normalizeDigits(mainNumber) + (suffix ? "/" + normalizeDigits(suffix) : "");
    }
  );
}

function validPersonName(value) {
  const name = clean(value).replace(/[.,;:]+$/, "");
  const words = name.split(" ");
  if (words.length < 2 || words.length > 3) return null;
  if (words.some(word => !/^[A-ZА-ЯЁ][\p{L}'-]{1,}$/u.test(word))) return null;
  const excluded = new Set(["Окружной Суд", "Верховный Суд", "Апелляционный Суд", "San Andreas"]);
  if (excluded.has(name)) return null;
  return name;
}

function extractedPersonName(value) {
  const words = clean(value).split(" ").filter(Boolean);
  // A case-insensitive role regex can accidentally include a short following
  // preposition ("по", "на") as a third name token. Prefer the longest valid
  // two- or three-part name and discard that trailing prose token.
  for (let count = Math.min(3, words.length); count >= 2; count -= 1) {
    const candidate = validPersonName(words.slice(0, count).join(" "));
    if (candidate) return candidate;
  }
  return null;
}

// Keep OCR-derived judicial instructions clean of pale seal and judge-signature overlays.
function removeSignatureAndOcrNoise(point) {
  let result = String(point ?? "").trim();
  const signatureMarkers = [
    /\bDobrynya\s+Hatred\b/i,
    /\bОкружной\s+судья\b/i,
    /\bСудья\s+[A-ZА-ЯЁ][\p{L}'-]+(?:\s+[A-ZА-ЯЁ][\p{L}'-]+)?/u,
    /\b(?:подпись|печать|signature|seal)\b/i,
    /\bTHE\s+STATE\s+OF\s+SAN\s+ANDREAS\b/i,
    /\bUNITED\s+STATES\s+OF\s+AMERICA\b/i
  ];
  let cutAt = -1;
  for (const marker of signatureMarkers) {
    const match = marker.exec(result);
    if (match && (cutAt < 0 || match.index < cutAt)) cutAt = match.index;
  }
  if (cutAt >= 0) result = result.slice(0, cutAt).trim();

  // OCR often reads the pale watermark/seal as random short words after a complete clause.
  const lastSentenceEnd = result.lastIndexOf(".");
  if (lastSentenceEnd >= 0) {
    const suffix = result.slice(lastSentenceEnd + 1).trim();
    const tokens = suffix.match(/[\p{L}\d]+/gu) ?? [];
    const shortTokenRatio = tokens.length
      ? tokens.filter(token => token.length <= 2).length / tokens.length
      : 0;
    const allCapsRatio = tokens.length
      ? tokens.filter(token => /^[A-ZА-ЯЁ]{2,}$/.test(token)).length / tokens.length
      : 0;
    if (tokens.length >= 5 && (shortTokenRatio > 0.35 || allCapsRatio > 0.55)) {
      result = result.slice(0, lastSentenceEnd + 1).trim();
    }
  }
  return result;
}

export function parseCourtDocuments(sourceText) {
  const text = normalizeOcrIdentifierDigits(clean(sourceText)
    .replace(/№\s*(\d)/g, "№ $1")
    .replace(/\s*\(\s*VS\s*\)\s*/gi, " ")
    .replace(/\bSan\s+Andreas\b/gi, "San Andreas"));

  // A short slash suffix is the published document number, while the base is the case number:
  // "SC 806/06" => case "SC 806", document "SC 806/06".
  const scDocumentMatch = text.match(/\bSC\s+(\d{1,8})\s*\/\s*(\d{1,3})(?!\d)\b/i);
  const dcDocumentMatch = text.match(/\bD[CС]\s*-\s*(\d{1,8})\s*-\s*(\d{1,8})\b/i);
  // Identifiers must contain digits. This prevents a stray OCR letter such as "в"
  // after "по делу" from being mistaken for the case number.
  const caseNumberPatterns = [
    /\bCase\s*(?:No\.?|Number)\s*\/?\s*[:#]?\s*((?:[A-ZА-ЯЁ]{1,8}(?:\s+|[-/]))?\d{1,8}(?:[-/][A-ZА-ЯЁ0-9]{1,12})*)/i,
    /(?:по\s+делу|(?:^|[^а-яё])дел[оуае](?=$|[^а-яё]))\s*(?:№|No\.?)?\s*(SC\s+\d{1,8}(?:\s*\/\s*\d{1,4})?)/i,
    /(?:по\s+делу|(?:^|[^а-яё])дел[оуае](?=$|[^а-яё]))\s*(?:№|No\.?)?\s*((?:[A-ZА-ЯЁ]{1,8}(?:\s+|[-/]))?\d{1,8}(?:[-/][A-ZА-ЯЁ0-9]{1,12})*)/i
  ];
  const caseNumberMatch = caseNumberPatterns.map(pattern => text.match(pattern)).find(Boolean);
  const scYearCaseMatch = text.match(/\bSC\s+\d{1,8}\s*\/\s*\d{4}\b/i);
  const scBaseCaseMatch = text.match(/\bSC\s+(\d{1,8})\b/i);
  const caseNumber = dcDocumentMatch
    ? "DC-" + dcDocumentMatch[1]
    : scDocumentMatch
      ? "SC " + scDocumentMatch[1]
      : caseNumberMatch?.[1]
        ? caseNumberMatch[1].replace(/\s*([/-])\s*/g, "$1").replace(/\s+/g, " ").trim()
        : (scYearCaseMatch?.[0]?.replace(/\s+/g, " ")
          ?? (scBaseCaseMatch ? "SC " + scBaseCaseMatch[1] : ""));

  const actNumber = scDocumentMatch
    ? "SC " + scDocumentMatch[1] + "/" + scDocumentMatch[2]
    : dcDocumentMatch
      ? "DC-" + dcDocumentMatch[1] + "-" + dcDocumentMatch[2]
      : "";

  const dateMatch = text.match(/\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/);
  const actDate = dateMatch
    ? dateMatch[3] + "-" + dateMatch[2].padStart(2, "0") + "-" + dateMatch[1].padStart(2, "0")
    : "";

  let court = "";
  if (/апелляционн[а-яё]*\s+суд/i.test(text)) court = "Апелляционный";
  else if (/верховн[а-яё]*\s+суд/i.test(text)) court = "Верховный";
  else if (/окружн[а-яё]*\s+суд/i.test(text)) court = "Окружной";

  // The notice describes the underlying case, not the type of the published judicial act.
  let caseType = "";
  if (/исков[а-яё]*\s+заявлен[а-яё]*/i.test(text) || /\bиск(?:а|у|ом)?\s+№?\s*\d/i.test(text)) caseType = "иск";
  else if (/административн[а-яё]*\s+иск/i.test(text)) caseType = "административный иск";
  else if (/уголовн[а-яё]*\s+дел/i.test(text)) caseType = "уголовное дело";

  const recipients = [];
  const rolePattern = /(?:прокурор[а-яё]{0,8}|гражданин[а-яё]{0,8}|гражданк[а-яё]{0,8}|заявител[ья]|истец[а-яё]*|ответчик[а-яё]*|потерпевш[а-яё]*|свидетел[ья])\s*(?:[:—-]\s*)?([A-ZА-ЯЁ][\p{L}'-]{1,}\s+[A-ZА-ЯЁ][\p{L}'-]{1,}(?:\s+[A-ZА-ЯЁ][\p{L}'-]{1,})?)/giu;
  for (const match of text.matchAll(rolePattern)) {
    const name = extractedPersonName(match[1]);
    if (name) recipients.push(name);
  }

  const lawsuitPattern = /№\s*\d{1,8}\s+([A-Z][A-Za-z'-]+\s+[A-Z][A-Za-z'-]+)\s*\(\d{3,}\)\s+против\s+([A-Z][A-Za-z'-]+\s+[A-Z][A-Za-z'-]+)\s*\(\d{3,}\)/giu;
  for (const match of text.matchAll(lawsuitPattern)) {
    for (const candidate of [match[1], match[2]]) {
      const name = validPersonName(candidate);
      if (name) recipients.push(name);
    }
  }

  const prosecutors = [];
  const prosecutorPattern = /прокурор[а-яё]{0,8}\s+([A-ZА-ЯЁ][\p{L}'-]{1,}\s+[A-ZА-ЯЁ][\p{L}'-]{1,}(?:\s+[A-ZА-ЯЁ][\p{L}'-]{1,})?)/giu;
  for (const match of text.matchAll(prosecutorPattern)) {
    const name = extractedPersonName(match[1]);
    if (name) prosecutors.push(name);
  }

  const documentTypePatterns = [
    [/(?:^|[^а-яё])определени[еяю](?=$|[^а-яё])/i, "определение"],
    [/(?:^|[^а-яё])решени[еяю](?=$|[^а-яё])/i, "решение"],
    [/(?:^|[^а-яё])постановлени[еяю](?=$|[^а-яё])/i, "постановление"],
    [/(?:^|[^а-яё])приговор(?:а|ом)?(?=$|[^а-яё])/i, "приговор"],
    [/(?:^|[^а-яё])судебн(?:ый|ого|ому|ым|ое)\s+приказ(?=$|[^а-яё])/i, "судебный приказ"],
    [/(?:^|[^а-яё])исковое\s+заявлени[еяю](?=$|[^а-яё])/i, "исковое заявление"],
    [/(?:^|[^а-яё])ходатайств[оа](?=$|[^а-яё])/i, "ходатайство"]
  ];
  const documentText = text.slice(0, 2500);
  const documentType = documentTypePatterns.find(([pattern]) => pattern.test(documentText))?.[1] ?? "";

  // Read only numbered operative clauses after the court's ruling heading.
  const operativeMatch = text.match(/(?:ОПРЕДЕЛИЛ|ПОСТАНОВИЛ|РЕШИЛ)\s*:?\s*([\s\S]*)/i);
  const operativeText = operativeMatch?.[1] ?? "";
  const pointMarkers = [...operativeText.matchAll(/(?:^|\s)(\d{1,2})[.)]\s*/g)];
  const operativePoints = pointMarkers.map((match, index) => {
    const start = match.index + match[0].length;
    const end = pointMarkers[index + 1]?.index ?? operativeText.length;
    return operativeText.slice(start, end).trim();
  }).map(removeSignatureAndOcrNoise).filter(Boolean);

  // A recipient can be written directly after the notification verb, without a role:
  // "уведомить Ник Мун". Scan operative clauses as well as a non-numbered fallback.
  const notificationTargets = operativePoints.length ? operativePoints : [text];
  const directRecipientPattern = /(?:уведомить|известить|оповестить|сообщить|поставить\s+в\s+известность|направить\s+уведомление)\s+(?:(?:гражданин[а-яё]{0,8}|гражданк[а-яё]{0,8}|прокурор[а-яё]{0,8}|заявител[ья])\s+)?([A-ZА-ЯЁ][\p{L}'-]{1,}\s+[A-ZА-ЯЁ][\p{L}'-]{1,}(?:\s+[A-ZА-ЯЁ][\p{L}'-]{1,})?)/giu;
  for (const point of notificationTargets) {
    for (const match of point.matchAll(directRecipientPattern)) {
      const name = extractedPersonName(match[1]);
      if (name) recipients.push(name);
    }
  }

  const usssInstructions = operativePoints.filter(point =>
    /\bUSSS\b|секретн[а-яё]*\s+служб|сотрудник[а-яё]*\s+USSS/i.test(point) &&
    /обязать|поручить|предписать|возложить|обеспечить|уведомить|предоставить|направить|передать|подготовить|провести|организовать|представить|сопроводить|доставить|запросить/i.test(point)
  ).join("\n");

  const participantClarifications = operativePoints.filter(point =>
    /(?:разъяснить|довести\s+до\s+сведения|указать|сообщить|предупредить)\s+(?:всем\s+)?участник[а-яё]*/i.test(point)
  ).join("\n");

  return {
    caseType,
    documentType,
    usssInstructions,
    participantClarifications,
    caseNumber,
    court,
    actDate,
    actNumber,
    // Keep document order so the first clean occurrence is the displayed name.
    recipients: deduplicateRecipients([...recipients, ...prosecutors]),
    sourceLength: text.length
  };
}
