const clean = value => String(value ?? "")
  .replace(/[\u200B-\u200D\uFEFF]/g, "")
  .replace(/[–—]/g, "-")
  .replace(/\s+/g, " ")
  .trim();

const englishNameLookalikes = Object.freeze({
  "А":"A", "В":"B", "Е":"E", "К":"K", "М":"M", "Н":"H", "О":"O",
  "Р":"P", "С":"C", "Т":"T", "Х":"X", "У":"Y", "Ё":"E", "І":"I",
  "Ј":"J", "Ѕ":"S", "Ӏ":"L",
  "а":"a", "в":"b", "е":"e", "к":"k", "м":"m", "н":"h", "о":"o",
  "р":"p", "с":"c", "т":"t", "х":"x", "у":"y", "ё":"e", "і":"i",
  "ј":"j", "ѕ":"s", "ӏ":"l"
});

const englishInstitutionWords = new Set([
  "united", "states", "america", "american", "secret", "service",
  "supreme", "district", "court", "state", "san", "andreas", "of",
  "office", "general", "prosecutor", "prosecution", "attorney", "bureau",
  "administration", "governor", "government", "federal", "plaintiff",
  "defendant", "us", "usa", "usss", "fib"
]);

function normalizeEnglishPersonName(value, minimumWords = 2) {
  // OCR may attach a stray dash/period to the final name token; trim only token-edge punctuation.
  // Internal hyphens and apostrophes remain intact for legitimate compound names.
  const sourceWords = clean(value).split(" ")
    .map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);
  if (sourceWords.length < minimumWords || sourceWords.length > 3) return null;

  const normalizedWords = [];
  for (const word of sourceWords) {
    const cyrillicCount = (word.match(/[А-Яа-яЁёІіЈјЅѕӀӏ]/gu) || []).length;
    // OCR may substitute one visually similar Cyrillic character in an English name.
    // A fully Cyrillic word or a word with multiple Cyrillic letters is not an RP name.
    if (cyrillicCount > 1 || !/[A-Za-z]/.test(word)) return null;
    const latin = [...word].map(char => englishNameLookalikes[char] ?? char).join("");
    // Automatic participant extraction rejects short fragments and initials.
    if (!/^[A-Za-z][A-Za-z'-]{2,}$/.test(latin)) return null;
    normalizedWords.push(latin[0].toUpperCase() + latin.slice(1));
  }

  if (normalizedWords.some(word => englishInstitutionWords.has(word.toLocaleLowerCase("en-US")))) {
    return null;
  }
  return normalizedWords.join(" ");
}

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
  .replace(/[‐‑‒–—]/g, "-")
  .replace(/[’`´]/g, "'")
  .split(" ")
  .map(word => word.replace(/^[^a-zа-яё]+|[^a-zа-яё]+$/giu, ""))
  .filter(Boolean)
  .join(" ");

const samePersonName = (left, right) => {
  const a = normalizePersonNameKey(left).split(" ").filter(Boolean);
  const b = normalizePersonNameKey(right).split(" ").filter(Boolean);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;

  // OCR sometimes joins a first/last name into one token in one occurrence.
  // Compare compact normalized forms before applying the stricter middle-name rules.
  if (a.join("") === b.join("")) return true;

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
    const candidate = validPersonName(value) || validSinglePersonName(value);
    if (!candidate) continue;
    const existingIndex = result.findIndex(existing => samePersonName(existing, candidate));
    if (existingIndex < 0) {
      result.push(candidate);
      continue;
    }

    // Otherwise keep the most complete display name if one occurrence includes a middle name.
    const existingWords = clean(result[existingIndex]).split(" ").length;
    const candidateWords = clean(candidate).split(" ").length;
    if (candidateWords > existingWords) result[existingIndex] = candidate;
  }
  return result;
};

function normalizeOcrIdentifierDigits(value) {
  // OCR confuses 8/0 and 1 with visually similar letters inside SC identifiers.
  // Normalize only the numeric part of an SC identifier, never ordinary prose.
  return String(value ?? "").replace(
    /\bS[CС]\s*\/?\s*([0-9ВвBbОоOoIl|]{1,8})(?:\s*\/\s*([0-9ВвBbОоOoIl|]{1,3}))?(?![0-9ВвBbОоOoIl|])/giu,
    (_match, mainNumber, suffix) => {
      const normalizeDigits = part => part
        .replace(/[ВвBb]/g, "8")
        .replace(/[ОоOo]/g, "0")
        .replace(/[Il|]/g, "1");
      return "SC " + normalizeDigits(mainNumber) + (suffix ? "/" + normalizeDigits(suffix) : "");
    }
  );
}

function normalizeActIdentifier(value) {
  const raw = clean(value)
    .replace(/^[#№:\s]+/u, "")
    .replace(/[.,;:]+$/u, "")
    .replace(/\s*([/-])\s*/gu, "$1")
    .replace(/\s*\.\s*/gu, ".");
  const sc = raw.match(/^S[CС]\s*[-/]?\s*(\d{2,8})(?:[/.-](\d{1,4}))?$/iu);
  if (sc) return "SC " + sc[1] + (sc[2] ? "/" + sc[2] : "");
  const identifier = raw.replace(/\s+/gu, "");
  if (!identifier || !/\d/u.test(identifier)) return "";
  if (/^\d{1,2}[./]\d{1,2}[./]20\d{2}$/u.test(identifier)) return "";
  if (!/^[A-ZА-ЯЁ0-9][A-ZА-ЯЁ0-9._/-]{0,39}$/iu.test(identifier)) return "";
  if (/^\d{1,2}$/u.test(identifier)) return "";
  return identifier;
}

function extractLabelledActNumber(text) {
  // Appellate decisions in the MAJESTIC corpus place their own AC/АС identifier
  // in the title block, while the body may later cite the challenged DC act.
  // Prefer that issuing-document identifier only when the header identifies
  // the issuing court as appellate; never promote a lower-court reference.
  const heading = String(text || "").slice(0, 2400);
  const appellateHeading = /апелляционн[а-яё]*\s+суд[а-яё]*|appellate\s+court/iu.test(heading);
  const appellateIdentifier = heading.match(/(?<![A-ZА-ЯЁ0-9])[AА][CС]\s*[-/.]\s*(\d{1,8})\s*[-/.]\s*(\d{1,8})(?!\d)/iu);
  if (appellateHeading && appellateIdentifier) {
    return "AC-" + appellateIdentifier[1] + "-" + appellateIdentifier[2];
  }

  // Explicit act-number fields in the current document header outrank references
  // to other rulings mentioned in the body (for example a prosecutor's DOJ-VL act).
  const headerLabelPatterns = [
    /(?:номер|№)\s*(?:судебного\s+)?(?:акта|документ[а-яё]*|постановлен[а-яё]*|определен[а-яё]*|решен[а-яё]*|приговора|ордера)\s*[:#№-]?\s*(SC\s*\d{2,8}(?:\s*[/.-]\s*\d{1,4})?|[A-ZА-ЯЁ0-9]+(?:\s*[-/.]\s*[A-ZА-ЯЁ0-9]+)*)/iu,
    /(?:act|document|order|judgment|decision|ruling)\s*(?:№|no\.?|number|#)\s*[:#]?\s*(SC\s*\d{2,8}(?:\s*[/.-]\s*\d{1,4})?|[A-ZА-ЯЁ0-9]+(?:\s*[-/.]\s*[A-ZА-ЯЁ0-9]+)*)/iu
  ];
  for (const pattern of headerLabelPatterns) {
    const match = heading.match(pattern);
    const identifier = match ? normalizeActIdentifier(match[1]) : "";
    if (identifier) return identifier;
  }

  // Supreme Court templates often place the issuing document's SC/NNN/NN
  // identifier in the title block, while citing a separate DOJ-VL decree later.
  // Read the current court document number from that header before scanning body citations.
  const supremeCourtHeading = /верховн[а-яё]*\s+суд[а-яё]*|supreme\s+court/iu.test(heading);
  const supremeCourtScIdentifier = heading.match(
    /(?<![A-ZА-ЯЁ0-9])SC\s*\/?\s*(\d{2,8})\s*\/\s*(\d{1,3})(?!\d)/iu
  );
  if (supremeCourtHeading && supremeCourtScIdentifier) {
    return "SC " + supremeCourtScIdentifier[1] + "/" + supremeCourtScIdentifier[2];
  }

  const patterns = [
    /(?:номер|№)\s*(?:судебного\s+)?(?:акта|документ[а-яё]*|постановлен[а-яё]*|определен[а-яё]*|решен[а-яё]*|приговора|ордера)\s*[:#№-]?\s*(SC\s*\d{2,8}(?:\s*[/.-]\s*\d{1,4})?|[A-ZА-ЯЁ0-9]+(?:\s*[-/.]\s*[A-ZА-ЯЁ0-9]+)*)/giu,
    /(?:акт|документ|постановление|определение|решение|приговор|ордер)\s*(?:№|номер|no\.?)\s*[:#]?\s*(SC\s*\d{2,8}(?:\s*[/.-]\s*\d{1,4})?|[A-ZА-ЯЁ0-9]+(?:\s*[-/.]\s*[A-ZА-ЯЁ0-9]+)*)/giu,
    /(?:act|document|order|judgment|decision|ruling)\s*(?:№|no\.?|number|#)\s*[:#]?\s*(SC\s*\d{2,8}(?:\s*[/.-]\s*\d{1,4})?|[A-ZА-ЯЁ0-9]+(?:\s*[-/.]\s*[A-ZА-ЯЁ0-9]+)*)/giu,
    /(?:№|no\.?|number|#)\s*(?:of\s+)?(?:the\s+)?(?:act|document|order|judgment|decision|ruling)\s*[:#]?\s*(SC\s*\d{2,8}(?:\s*[/.-]\s*\d{1,4})?|[A-ZА-ЯЁ0-9]+(?:\s*[-/.]\s*[A-ZА-ЯЁ0-9]+)*)/giu
  ];
  const candidates = [];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const identifier = normalizeActIdentifier(match[1]);
      if (!identifier) continue;
      const digits = (identifier.match(/\d/g) || []).length;
      const score = 50 + (/^SC\s/i.test(identifier) ? 35 : 0) +
        (/^[A-ZА-ЯЁ]/iu.test(identifier) ? 10 : 0) + Math.min(12, digits);
      candidates.push({ identifier, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.identifier || "";
}
function extractCaseNumber(text, dcDocumentMatch, scDocumentMatch) {
  const candidates = [];
  const add = (raw, weight) => {
    let candidate = clean(raw)
      .replace(/^[№#:\s]+/u, "")
      .replace(/\s*([/-])\s*/gu, "$1")
      .replace(/\s+/gu, " ")
      .trim();
    if (!candidate) return;
    candidate = candidate.replace(/^D[CС]\s*[-/]\s*/iu, "DC-");
    if (/^\d{1,2}$/u.test(candidate)) return;
    if (/^\d+$/u.test(candidate) && candidate.length < 3) return;
    if (!/^(?:(?:SC|DC)[\s/-]*)?[A-ZА-ЯЁ0-9][A-ZА-ЯЁ0-9._/-]{0,39}$/iu.test(candidate)) return;
    const compactDigits = candidate.replace(/\D/g, "");
    const occurrences = compactDigits.length >= 3
      ? (text.match(new RegExp(compactDigits, "g")) || []).length
      : 1;
    const prefixed = /^(?:SC|DC)[\s/-]*/iu.test(candidate);
    const score = weight + (prefixed ? 35 : 0) +
      (compactDigits.length >= 3 ? 12 : 0) +
      Math.min(24, Math.max(0, occurrences - 1) * 8);
    candidates.push({ candidate, score });
  };

  if (dcDocumentMatch) add("DC-" + dcDocumentMatch[2], 100);
  if (scDocumentMatch) add("SC " + scDocumentMatch[1], 100);

  const patterns = [
    [/(?:номер\s+дела)\s*(?:№|No\.?)?\s*[:#]?\s*((?:SC\s*)?[A-ZА-ЯЁ0-9]{2,}(?:\s*[-/]\s*[A-ZА-ЯЁ0-9]{1,12})*)/giu, 75, ""],
    [/\b(?:case|docket)\s*(?:no\.?|number|#)\s*\/?\s*[:#]?\s*((?:SC\s*)?[A-ZА-ЯЁ0-9]{2,}(?:\s*[-/]\s*[A-ZА-ЯЁ0-9]{1,12})*)/giu, 75, ""],
    [/(?:по\s+делу|(?:^|[^а-яё])дел[оуае](?=$|[^а-яё]))\s*(?:№|No\.?)?\s*((?:SC\s*[-/]?\s*)?\d{2,8}(?:\s*[-/]\s*\d{1,8}){0,4})/giu, 70, ""],
    [/\bSC\s*[-/]?\s*(\d{2,8})(?:\s*\/\s*\d{1,4})?/giu, 65, "SC "],
    [/\bD[CС]\s*[-/]\s*(\d{2,8})(?:\s*[-/]\s*\d{1,8})?/giu, 65, "DC-"]
  ];
  for (const [pattern, weight, prefix] of patterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      if (prefix) {
        add(prefix + raw, weight);
      } else if (/^SC\s*[-/]?\s*\d{2,8}\s*\/\s*\d{1,4}$/iu.test(raw)) {
        const parts = raw.match(/^SC\s*[-/]?\s*(\d{2,8})\s*\/\s*(\d{1,4})$/iu);
        const scPrefix = /^SC\s*-/iu.test(raw) ? "SC-" : "SC ";
        add(parts[2].length === 4 ? scPrefix + parts[1] + "/" + parts[2] : scPrefix + parts[1], weight);
      } else if (/^D[CС]\s*[-/]\s*\d+/iu.test(raw)) {
        add(raw.replace(/^(D[CС]\s*[-/]\s*\d+).*$/iu, "$1"), weight);
      } else {
        add(raw, weight);
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.candidate || "";
}

function validPersonName(value) {
  return normalizeEnglishPersonName(value, 2);
}

function extractedPersonName(value) {
  const words = clean(value).split(" ").filter(Boolean);

  // Role patterns can capture a following Russian word such as "делу".
  // Check each possible two/three-part name ending, not only the end of the
  // whole capture: OCR may glue the preposition "по" to an English surname.
  for (let count = Math.min(3, words.length); count >= 2; count -= 1) {
    const candidateWords = words.slice(0, count);
    const lastIndex = candidateWords.length - 1;
    const attachedRussianPreposition = candidateWords[lastIndex].match(/^([A-Z][A-Za-z'-]{2,})(по|no)$/u);
    if (attachedRussianPreposition) {
      const suffix = attachedRussianPreposition[2];
      const nextWord = words[count] || "";
      const russianContinuation = /^(?:делу|дела|делом|вопросу|настоящему|этому|иску|определению|решению|постановлению|ходатайству|заявлению|суду)[.,;:]?$/iu.test(nextWord);

      // Cyrillic "по" is never part of an English RP surname. OCR may also
      // render those two Cyrillic letters as Latin "no"; strip that variant
      // only when the next captured token confirms a Russian phrase ("делу").
      if (suffix === "по" || (suffix === "no" && russianContinuation)) {
        candidateWords[lastIndex] = attachedRussianPreposition[1];
      }
    }
    const candidate = validPersonName(candidateWords.join(" "));
    if (candidate) return candidate;
  }
  return null;
}

// Court-notice recipients must have both a first name and a surname.
function validSinglePersonName(_value) {
  return null;
}

function extractListedPersonNames(value, allowSingle = false) {
  return String(value ?? "")
    .split(/\s*(?:,|;|&|\/)\s*|\s+и\s+/u)
    .map(part => extractedPersonName(part) || (allowSingle ? validSinglePersonName(clean(part).split(" ")[0]) : null))
    .filter(Boolean);
}

function extractParticipantSectionNames(sourceText) {
  const lines = String(sourceText ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const sectionHeading = /^(?:(?:список|перечень)\s+)?(?:участник(?:и|ов)?(?:\s+(?:судебн[а-яё]*\s+)?дел[а-яё]*|\s+процесс[а-яё]*)?|сторон[а-яё]*|participants?|parties|case\s+(?:participants|parties))\s*[:—-]?$/iu;
  const inlineHeading = /^(?:(?:список|перечень)\s+)?(?:участник(?:и|ов)?(?:\s+(?:судебн[а-яё]*\s+)?дел[а-яё]*|\s+процесс[а-яё]*)?|сторон[а-яё]*|participants?|parties|case\s+(?:participants|parties))\s*[:—-]\s*(.+)$/iu;
  const sectionEnd = /^(?:определил|постановил|решил|установил|обстоятельства|факты|суть\s+дела|резолютивная\s+часть|мотивировочная\s+часть|дата\s+(?:акта|документа)|номер\s+(?:дела|акта|документа)|судебн[а-яё]*\s+акт|определение|постановление|решение|приговор|рассмотрев|supreme\s+court|district\s+court|appellate\s+court)\b/iu;
  const recipients = [];
  let inSection = false;
  const addEntries = value => {
    const entries = String(value ?? "")
      .split(/(?:^|\s)\d{1,3}[.)]\s*/u)
      .map(entry => entry
        .replace(/^\s*[•*—-]\s*/u, "")
        .replace(/^(?:истец|ответчик|прокурор|заявитель|свидетель|потерпевший|plaintiff|defendant|claimant|respondent)\s*[:—-]\s*/iu, "")
        .replace(/\s*\(\s*\d{3,}\s*\)\s*$/u, "")
        .trim())
      .filter(Boolean);
    for (const entry of entries) recipients.push(...extractListedPersonNames(entry));
  };
  for (const rawLine of lines) {
    const line = clean(rawLine);
    if (!line) continue;
    const inline = line.match(inlineHeading);
    if (inline) {
      inSection = true;
      addEntries(inline[1]);
      continue;
    }
    if (sectionHeading.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && sectionEnd.test(line)) {
      inSection = false;
      continue;
    }
    if (inSection) addEntries(line);
  }
  return deduplicateRecipients(recipients);
}

const nonPersonNameWords = new Set([
  "Секретная", "Служба", "Соединенные", "Штаты", "Америки",
  "Окружной", "Верховный", "Апелляционный", "Районный", "Городской",
  "Суд", "Судья", "Штат", "Губернатор", "Администрация", "Судебные", "Порядок",
  "Истец", "Ответчик", "Прокурор", "Представитель", "Адвокат",
  "Директор", "Начальник", "Руководитель", "Сотрудник", "Агент",
  "Уведомить", "Направить", "Обеспечить", "Поручить", "Обязать",
  "Постановил", "Определил", "Решение", "Определение", "Постановление",
  "Приложение", "Дополнительное", "Дополнительно", "Задание", "Инструкция",
  "General", "Office", "State", "District", "Court", "Plaintiff", "Defendant",
  "USSS", "US", "USA", "FIB", "AI", "RP", "DC"
]);

// Find person names in free-form task descriptions and instructions, even
// when they are not introduced by a role label.
export function extractNamedRecipients(sourceText) {
  const text = String(sourceText ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[–—]/g, "-");
  const tokens = [...text.matchAll(/[A-ZА-ЯЁ][\p{L}'-]{1,}/gu)].map(match => match[0]);
  const names = [];
  for (let index = 0; index < tokens.length;) {
    let accepted = null;
    let acceptedCount = 0;
    for (const count of [2]) {
      if (index + count > tokens.length) continue;
      const words = tokens.slice(index, index + count);
      if (words.some(word => nonPersonNameWords.has(word))) continue;
      const candidate = validPersonName(words.join(" "));
      if (candidate) {
        accepted = candidate;
        acceptedCount = count;
        break;
      }
    }
    if (accepted) {
      names.push(accepted);
      index += acceptedCount;
    } else {
      index += 1;
    }
  }
  return deduplicateRecipients(names);
}

function repairAttachedOcrPreposition(name, sourceText) {
  const words = clean(name).split(" ").filter(Boolean);
  if (words.length < 2 || !/(?:no|по)$/iu.test(words.at(-1))) return name;
  const source = " " + clean(sourceText).toLocaleLowerCase("ru-RU") + " ";
  const candidate = " " + words.join(" ").toLocaleLowerCase("ru-RU") + " ";
  const continuationWords = [
    "делу", "дела", "делом", "вопросу", "настоящему", "этому", "иску",
    "определению", "решению", "постановлению", "ходатайству", "заявлению", "суду"
  ];
  if (!continuationWords.some(word => source.includes(candidate + word))) return name;
  words[words.length - 1] = words.at(-1).replace(/(?:no|по)$/iu, "");
  return words.join(" ");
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
    if (!match) continue;
    const prefix = result.slice(0, match.index);
    const lastSentenceBoundary = Math.max(
      prefix.lastIndexOf("."),
      prefix.lastIndexOf("!"),
      prefix.lastIndexOf("?"),
      prefix.lastIndexOf("\n")
    );
    const lastNoticeVerb = Math.max(
      prefix.lastIndexOf("уведом"),
      prefix.lastIndexOf("извест"),
      prefix.lastIndexOf("оповест"),
      prefix.lastIndexOf("сообщ"),
      prefix.lastIndexOf("направ"),
      prefix.lastIndexOf("вруч"),
      prefix.lastIndexOf("достав"),
      prefix.lastIndexOf("ознаком")
    );
    // A judge's name after an explicit notification verb is a real recipient,
    // not a signature overlay. Signature noise after sentence end is still cut.
    if (lastNoticeVerb > lastSentenceBoundary) continue;
    if (cutAt < 0 || match.index < cutAt) cutAt = match.index;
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
  // Retain original line boundaries for bilingual party captions (name on one line,
  // Plaintiff/Defendant label on the next); the normalized matching text below is
  // intentionally single-line for the wider court-order rules.
  const partyCaptionSource = String(sourceText ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[–—]/g, "-")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{2,}/g, "\n");
  const text = normalizeOcrIdentifierDigits(clean(sourceText)
    .replace(/№\s*(\d)/g, "№ $1")
    .replace(/\s*\(\s*VS\s*\)\s*/gi, " ")
    .replace(/\bSan\s+Andreas\b/gi, "San Andreas"));

  // A short slash suffix is the published document number, while the base is the case number:
  // "SC 806/06" => case "SC 806", document "SC 806/06".
  const scDocumentMatch = text.match(/\bSC\s+(\d{1,8})\s*\/\s*(\d{1,3})(?!\d)\b/i);
  // District Court templates use DC/829/01; older documents use DC-829-01.
  // Preserve the printed separators in the published act number, but keep the
  // base case number in the stable DC-829 form used by the notice composer.
  const dcDocumentMatch = text.match(/\bD[CС]\s*([-\/])\s*(\d{1,8})\s*([-\/])\s*(\d{1,8})(?!\d)\b/i);
  const dcBaseCaseMatch = text.match(/\bD[CС]\s*[-\/]\s*(\d{1,8})(?!\d)/i);
  // Identifiers must contain digits. This prevents a stray OCR letter such as "в"
  // after "по делу" from being mistaken for the case number.
  const caseNumber = extractCaseNumber(text, dcDocumentMatch || (dcBaseCaseMatch ? ["", "", dcBaseCaseMatch[1]] : null), scDocumentMatch);

  const labelledActNumber = extractLabelledActNumber(text);
  const actNumber = labelledActNumber || (scDocumentMatch
    ? "SC " + scDocumentMatch[1] + "/" + scDocumentMatch[2]
    : dcDocumentMatch
      ? "DC" + dcDocumentMatch[1] + dcDocumentMatch[2] + dcDocumentMatch[3] + dcDocumentMatch[4]
      : "");

  const dateMatch = text.match(/\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/);
  const actDate = dateMatch
    ? dateMatch[3] + "-" + dateMatch[2].padStart(2, "0") + "-" + dateMatch[1].padStart(2, "0")
    : "";

  // Prefer an explicit court caption in the first ten non-empty OCR lines.
  // If the caption is missing or OCR moved it deeper into the document, inspect
  // the complete OCR text and distinguish the issuing court from courts merely
  // mentioned as prior, lower, higher, or appellate courts.
  const courtTypePatterns = [
    [/(?:окружн[а-яё]*\s+суд[а-яё]*|district\s+court)/iu, "Окружной"],
    [/(?:апелляционн[а-яё]*\s+суд[а-яё]*|appellate\s+court)/iu, "Апелляционный"],
    [/(?:верховн[а-яё]*\s+суд[а-яё]*|supreme\s+court)/iu, "Верховный"]
  ];
  const documentLines = partyCaptionSource.split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !/^[-—–=]{2,}\s*.+?\s*[-—–=]{2,}$/u.test(line));
  const findCourtType = value => courtTypePatterns
    .map(([pattern, label]) => {
      const match = pattern.exec(value);
      return match ? { label, index: match.index } : null;
    })
    .filter(Boolean)
    .sort((left, right) => left.index - right.index)[0]?.label || "";
  const headerCourt = documentLines.slice(0, 10).map(findCourtType).find(Boolean) || "";

  const inferIssuingCourtFromFullDocument = () => {
    const fullDocument = partyCaptionSource;
    const candidates = [];
    const issuingAction = /(?:рассмотрев|рассмотрел[аои]?|рассматривал[аои]?|постановил[аои]?|определил[аои]?|решил[аои]?|установил[аои]?|вынес[а-яё]*|принял[а-яё]*|принимает|отменил[аои]?|изменил[аои]?|оставил[а-яё]*|удовлетворил[а-яё]*|отказал[а-яё]*|heard|considered|reviewed|issued|ruled|ordered|determined|decided|reversed|affirmed|denied|granted)\b/iu;
    const historicalReference = /(?:ранее|прежн[а-яё]*|предыдущ[а-яё]*|нижестоящ[а-яё]*|вышестоящ[а-яё]*|обжалуем[а-яё]*|обжалован[а-яё]*|в\s+порядке\s+апелляц[а-яё]*|передан[а-яё]*\s+из|направлен[а-яё]*\s+из|решени[ея]\s+другого|судом\s+первой\s+инстанции|(?:направил[а-яё]*|передал[а-яё]*|передан[а-яё]*|направлен[а-яё]*|поступил[а-яё]*|подан[а-яё]*|обратил[а-яё]*)\s+(?:(?:дело|его|материалы|заявление|жалоба)\s+)?(?:по\s+подсудности\s+)?(?:в|к)\s*$)/iu;
    const standaloneCourtLine = /^(?:(?:окружн[а-яё]*|апелляционн[а-яё]*|верховн[а-яё]*)\s+суд[а-яё]*|district\s+court|appellate\s+court|supreme\s+court)(?:\s+(?:(?:штата|state)\s+)?(?:сан[-\s]?андреас(?:а)?|san[-\s]?andreas))?[.!:;]?\s*$/iu;
    for (const [pattern, label] of courtTypePatterns) {
      const globalPattern = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
      for (const match of fullDocument.matchAll(globalPattern)) {
        const endOfMatch = match.index + match[0].length;
        const before = fullDocument.slice(Math.max(0, match.index - 110), match.index);
        const after = fullDocument.slice(endOfMatch, Math.min(fullDocument.length, endOfMatch + 190));
        const lineStart = fullDocument.lastIndexOf("\n", match.index - 1) + 1;
        const lineEndIndex = fullDocument.indexOf("\n", endOfMatch);
        const line = fullDocument.slice(lineStart, lineEndIndex < 0 ? fullDocument.length : lineEndIndex).trim();

        let score = 0;
        // An isolated court caption repeated on a later scanned page is strong evidence.
        if (standaloneCourtLine.test(line)) score += 14;

        // A court named as the grammatical subject of the operative judicial action
        // is much more likely to be the issuer than another court cited in the history.
        const afterCourtName = after.replace(
          /^\s*(?:(?:штата|state)\s+)?(?:сан[-\s]?андреас(?:а)?|san[-\s]?andreas)?\s*/iu,
          ""
        );
        const immediateAction = afterCourtName.match(/^\s*[,;:—-]?\s*/u)?.[0] ?? "";
        const actionOffset = afterCourtName.slice(immediateAction.length).search(issuingAction);
        if (actionOffset >= 0 && actionOffset <= 105 &&
            !/[.!?]/u.test(afterCourtName.slice(0, immediateAction.length + actionOffset))) {
          score += Math.max(8, 18 - Math.floor(actionOffset / 12));
        }

        // Court names in a signature/heading context are useful even when OCR
        // places them below the first page header.
        if (/(?:председательствующ[а-яё]*|судь[яи]|состав\s+суда|именем\s+штата)\s*$/iu.test(before)) {
          score += 8;
        }

        // Penalize references that explicitly describe another stage or an earlier
        // court decision; they should not override the court issuing this document.
        const beforeClauseStart = Math.max(
          before.lastIndexOf("."), before.lastIndexOf("!"), before.lastIndexOf("?"), before.lastIndexOf("\n")
        ) + 1;
        const afterClauseEndCandidates = [after.indexOf("."), after.indexOf("!"), after.indexOf("?"), after.indexOf("\n")]
          .filter(index => index >= 0);
        const afterClauseEnd = afterClauseEndCandidates.length ? Math.min(...afterClauseEndCandidates) : after.length;
        const sameClauseBefore = before.slice(beforeClauseStart);
        const sameClauseAfter = after.slice(0, afterClauseEnd);
        if (historicalReference.test(sameClauseBefore) || historicalReference.test(sameClauseAfter)) {
          score -= 22;
        }

        // Mentions framed as a comparison or as the source of an appealed decision
        // are references, not an issuing-court caption.
        if (/(?:решени[ея]|определени[ея]|постановлени[ея]|приговор[а-яё]*)\s+(?:этого\s+|указанного\s+)?$/iu.test(before)) {
          score -= 5;
        }

        candidates.push({ label, score, index: match.index });
      }
    }

    if (!candidates.length) return "";
    const bestScore = Math.max(...candidates.map(candidate => candidate.score));
    if (bestScore > 0) {
      return candidates
        .filter(candidate => candidate.score === bestScore)
        .sort((left, right) => left.index - right.index)[0].label;
    }

    // With no strong contextual clue, only infer a type when the entire document
    // contains one unambiguous, non-contradicted court type. Otherwise stay blank.
    const uncontradicted = new Set(candidates.filter(candidate => candidate.score >= 0).map(candidate => candidate.label));
    return uncontradicted.size === 1 ? [...uncontradicted][0] : "";
  };
  const court = headerCourt || inferIssuingCourtFromFullDocument();

  // The notice describes the underlying case, not the type of the published judicial act.
  let caseType = "";
  if (/административн[а-яё]*\s+иск/i.test(text)) caseType = "административный иск";
  else if (/исков[а-яё]*\s+заявлен[а-яё]*/i.test(text) || /\bиск(?:а|у|ом)?\s+№?\s*\d/i.test(text)) caseType = "иск";
  else if (/уголовн[а-яё]*\s+дел/i.test(text)) caseType = "уголовное дело";

  const recipients = [];
  const personTokenPattern = "[A-ZА-ЯЁ][\\p{L}'-]{2,}";
  const personNamePattern = personTokenPattern + "(?:\\s+" + personTokenPattern + "){1,2}";
  const personEntryPattern = "(?:" + personNamePattern + "|" + personTokenPattern + ")(?:\\s*\\(\\s*\\d{3,}\\s*\\))?";
  const personListPattern = personEntryPattern + "(?:\\s*(?:,|;|и|&|/)\\s*" + personEntryPattern + ")*";
  const rolePattern = new RegExp(
    "(?:прокурор[а-яё]*|гражданин[а-яё]*|гражданк[а-яё]*|заявител[а-яё]*|ист(?:ец|цы|ца|цов|цам|цами|це)|ответчик[а-яё]*|потерпевш[а-яё]*|свидетел[а-яё]*|представител[а-яё]*|участник[а-яё]*|сторон[а-яё]*|треть[а-яё]*\\s+лиц[а-яё]*)\\s*(?:(?:процесс|дел)[а-яё]*\\s*)?(?:[:—-]\\s*)?(" + personListPattern + ")",
    "giu"
  );
  for (const match of text.matchAll(rolePattern)) {
    const afterRole = text.slice(match.index + match[0].length).trim();
    const continuation = afterRole.match(/^(?:делу|дела|делом|вопросу|настоящему|этому|иску|определению|решению|постановлению|ходатайству|заявлению|суду)\\b/iu)?.[0] ?? "";
    recipients.push(...extractListedPersonNames(match[1] + (continuation ? " " + continuation : ""), true));
  }
  recipients.push(...extractParticipantSectionNames(partyCaptionSource));

  const lawsuitPattern = /№\s*\d{1,8}\s+([A-Z][A-Za-z'-]+\s+[A-Z][A-Za-z'-]+)\s*\(\d{3,}\)\s+против\s+([A-Z][A-Za-z'-]+\s+[A-Z][A-Za-z'-]+)\s*\(\d{3,}\)/giu;
  for (const match of text.matchAll(lawsuitPattern)) {
    for (const candidate of [match[1], match[2]]) {
      const name = validPersonName(candidate);
      if (name) recipients.push(name);
    }
  }

  // Some court templates omit the leading "№ 123" before the plaintiff/defendant pair.
  const namedPartyPattern = new RegExp(
    "(" + personNamePattern + ")\\s*\\(\\s*\\d{3,}\\s*\\)\\s*(?:против|vs\\.?)\\s*(" + personNamePattern + ")\\s*\\(\\s*\\d{3,}\\s*\\)",
    "giu"
  );
  for (const match of text.matchAll(namedPartyPattern)) {
    for (const candidate of [match[1], match[2]]) {
      const name = validPersonName(candidate);
      if (name) recipients.push(name);
    }
  }

  // Bilingual court captions often label parties as "Itto Divine" on one
  // line and "Plaintiff" on the next. Use the source line breaks so the last
  // words of "State of San Andreas" cannot be mistaken for part of the name.
  const labeledPartyPattern = new RegExp(
    "(?:^|\\n)\\s*(" + personNamePattern + ")\\s*(?:\\([^)]{0,48}\\)\\s*)?(?:\\n\\s*)?(?:plaintiff|истец[а-яё]*)" +
    "|(?:^|\\n)\\s*(?:plaintiff|истец[а-яё]*)\\s*[:—-]?\\s*(" + personNamePattern + ")",
    "gimu"
  );
  for (const match of partyCaptionSource.matchAll(labeledPartyPattern)) {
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
  // Some document screenshots begin in the middle of the operative section and
  // contain only a numbered command. Recover that self-contained clause when the
  // heading is outside the crop; the assignee/action filters below still apply.
  const standaloneOperativeMatch = text.match(
    /(?:^|\n)\s*\d{1,2}[.)]\s*(?=(?:поруч[а-яё]*|обяз[а-яё]*|предпис[а-яё]*|возлож[а-яё]*|уведом[а-яё]*|извест[а-яё]*|оповест[а-яё]*|сообщ[а-яё]*|направ[а-яё]*|перед[а-яё]*))/imu
  );
  const operativeText = operativeMatch?.[1] ??
    (standaloneOperativeMatch ? text.slice(standaloneOperativeMatch.index) : "");
  const pointMarkers = [...operativeText.matchAll(/(?:^|\s)(\d{1,2})[.)]\s*/g)];
  const operativePoints = pointMarkers.map((match, index) => {
    const start = match.index + match[0].length;
    const end = pointMarkers[index + 1]?.index ?? operativeText.length;
    return operativeText.slice(start, end).trim();
  }).map(removeSignatureAndOcrNoise).filter(Boolean);

  // Scan the full document, not only numbered operative clauses: recipients are often
  // listed in a separate participant section or in an unnumbered sentence.
  const notificationLeadPattern = new RegExp(
    "(?:уведом[а-яё]*|извест[а-яё]*|оповест[а-яё]*|сообщ[а-яё]*|поставить\\s+в\\s+известность|направ[а-яё]*\\s+уведомлен[а-яё]*)\\s+(?:(?:всех|каждого|следующих|указанных|перечисленных)\\s+)?(?:(?:прокурор[а-яё]*|гражданин[а-яё]*|гражданк[а-яё]*|заявител[а-яё]*|ист(?:ец|цы|ца|цов|цам|цами|це)|ответчик[а-яё]*|потерпевш[а-яё]*|свидетел[а-яё]*|представител[а-яё]*|участник[а-яё]*|сторон[а-яё]*|лиц[а-яё]*)(?:\\s+(?:процесс|дел)[а-яё]*)?\\s*)?(?:[:—-]\\s*)?",
    "giu"
  );
  const directNameListPattern = new RegExp("^(" + personListPattern + ")", "u");
  for (const match of text.matchAll(notificationLeadPattern)) {
    const start = match.index + match[0].length;
    const tail = text.slice(start);
    const list = tail.match(directNameListPattern);
    if (!list) continue;
    const trailingWord = tail.slice(list[0].length).trim().match(/^(?:делу|дела|делом|вопросу|настоящему|этому|иску|определению|решению|постановлению|ходатайству|заявлению|суду)\b/iu)?.[0] ?? "";
    recipients.push(...extractListedPersonNames(list[1] + (trailingWord ? " " + trailingWord : "")));
  }

  // Court officers are notice recipients when they appear after an operative
  // notification/delivery verb. Do not add a judge merely because the judge is
  // named in the document header or signature block.
  const officialNoticeActionPattern =
    /уведом[а-яё]*|извест[а-яё]*|оповест[а-яё]*|сообщ[а-яё]*|поставить\s+в\s+известность|направ[а-яё]*|перед[а-яё]*|вруч[а-яё]*|достав[а-яё]*|ознаком[а-яё]*|довести\s+до\s+сведени[я-яё]*/giu;
  const courtOfficerRecipientPattern = new RegExp(
    "(?:(?:(?:окружн|верховн|апелляционн|председательствующ)[а-яё]*\\s+)?судь[яиюеё][а-яё]*|" +
    "(?:(?:судебн[а-яё]*|суд[а-яё]*)\\s+)?секретар[а-яё]*|" +
    "(?:court\\s+)?judge|(?:court|judicial)\\s+(?:clerk|secretary)|clerk|secretary)" +
    "\\s*(?:[:—-]\\s*)?(" + personNamePattern + ")",
    "giu"
  );
  for (const point of operativePoints) {
    for (const action of point.matchAll(officialNoticeActionPattern)) {
      const notificationTail = point.slice(action.index + action[0].length);
      for (const match of notificationTail.matchAll(courtOfficerRecipientPattern)) {
        const candidate = validPersonName(match[1]);
        if (candidate) recipients.push(candidate);
      }
    }
  }

  // Court documents can name the same USSS assignment by role instead of acronym:
  // "судебным приставам", "агентам Секретной службы", "сотрудникам Секретной службы".
  // Match inflected verbs because operative clauses vary across court templates.
  const usssAssigneePattern =
    /\bUSSS\b|секретн[а-яё]*\s+служб[а-яё]*|судебн[а-яё]*\s+пристав[а-яё]*/iu;
  const usssActionPattern =
    /обяз[а-яё]*|поруч[а-яё]*|предпис[а-яё]*|возлож[а-яё]*|обеспеч[а-яё]*|уведом[а-яё]*|извест[а-яё]*|оповест[а-яё]*|сообщ[а-яё]*|направ[а-яё]*|перед[а-яё]*|предостав[а-яё]*|подготов[а-яё]*|провед[а-яё]*|организ[а-яё]*|представ[а-яё]*|сопровод[а-яё]*|достав[а-яё]*|запрос[а-яё]*|исполн[а-яё]*/iu;
  const usssNegativeActionPattern =
    /(?:^|[^а-яё])не\s+(?:обяз[а-яё]*|поруч[а-яё]*|предпис[а-яё]*|возлож[а-яё]*|обеспеч[а-яё]*|уведом[а-яё]*|извест[а-яё]*|оповест[а-яё]*|сообщ[а-яё]*|направ[а-яё]*|перед[а-яё]*|предостав[а-яё]*|подготов[а-яё]*|провед[а-яё]*|организ[а-яё]*|представ[а-яё]*|сопровод[а-яё]*|достав[а-яё]*|запрос[а-яё]*|исполн[а-яё]*)/iu;
  const usssInstructions = operativePoints.filter(point =>
    usssAssigneePattern.test(point) &&
    usssActionPattern.test(point) &&
    !usssNegativeActionPattern.test(point)
  ).join("\n");

  const participantClarifications = operativePoints.filter(point =>
    /(?:разъяснить|довести\s+до\s+сведения|указать|сообщить|предупредить)\s+(?:всем\s+)?участник[а-яё]*/i.test(point)
  ).join("\n");

  // A named person mentioned in an operative USSS assignment is also a notice
  // recipient, even when the court lists that person only in an additional task.
  const excludedInstructionNames = new Set([
    "секретная служба", "secret service", "united states", "state of", "san andreas"
  ]);
  // Remove institution acronyms and the state name, then read names only
  // after explicit party/office roles. Never slide across adjacent tokens:
  // "Мю Divine, ответчиков Walis Makleon" must not become "Divine Walis".
  const instructionNameSource = usssInstructions
    .replace(/\b(?:FIB|FBI|USSS)\b/giu, " ")
    .replace(/\bSan[-\s]?Andreas\b/giu, " ");
  const instructionRecipientRolePattern =
    /(?:ист(?:ец|ца|цу|це|цом|цы|цов|цам|цами)|ответчик[а-яё]*|губернатор[а-яё]*|директор[а-яё]*|прокурор[а-яё]*|гражданин[а-яё]*|гражданк[а-яё]*|судь[яиюеё][а-яё]*|секретар[а-яё]*|заявител[а-яё]*|свидетел[а-яё]*|потерпевш[а-яё]*|представител[а-яё]*|сопровожд[а-яё]*)\s+(?:(?:штата|state|дел[а-яё]*|процесс[а-яё]*)\s+)?/giu;
  const directInstructionNameListPattern = new RegExp("^(" + personListPattern + ")", "u");
  const instructionRecipients = [];
  for (const roleMatch of instructionNameSource.matchAll(instructionRecipientRolePattern)) {
    const tail = instructionNameSource.slice(roleMatch.index + roleMatch[0].length);
    const list = tail.match(directInstructionNameListPattern);
    if (!list) continue;
    instructionRecipients.push(...extractListedPersonNames(list[1]));
  }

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
    recipients: deduplicateRecipients(
      [...recipients, ...prosecutors, ...instructionRecipients]
        .map(name => repairAttachedOcrPreposition(name, text))
    ),
    instructionRecipients: deduplicateRecipients(instructionRecipients),
    // A court's institutional defendant is mapped to a saved representative contact
    // by the local notice composer; it is not mislabelled as a personal RP name.
    sourceLength: text.length
  };
}
