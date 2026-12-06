import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

export const RECOVERY_WORD_COUNT = 12;
export const INITIAL_RECOVERY_CHECK_POSITIONS = [3, 5, 11] as const;

export type RecoveryCheckPosition = (typeof INITIAL_RECOVERY_CHECK_POSITIONS)[number];

export interface RecoveryCheckAnswer {
  position: RecoveryCheckPosition;
  word: string;
}

function normalizeMnemonic(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .join(" ");
}

function normalizeWord(value: string): string {
  return value.normalize("NFKD").toLowerCase().trim();
}

/**
 * Generates the agreed 12-word English BIP-39 phrase (128 bits of entropy).
 * The caller must display it once and must never send or log it.
 */
export function generateRecoveryPhrase(): string {
  const phrase = generateMnemonic(wordlist, 128);
  const words = phrase.split(" ");
  if (words.length !== RECOVERY_WORD_COUNT || !validateMnemonic(phrase, wordlist)) {
    throw new Error("BIP-39 did not produce a valid 12-word recovery phrase");
  }
  return phrase;
}

/**
 * Validates all twelve words and the BIP-39 checksum.
 * This is for local restore only; callers must not send the phrase to the API.
 */
export function validateRecoveryPhrase(value: string): boolean {
  const phrase = normalizeMnemonic(value);
  if (phrase.split(" ").length !== RECOVERY_WORD_COUNT) return false;

  try {
    return validateMnemonic(phrase, wordlist);
  } catch {
    return false;
  }
}

/**
 * Checks the three positions required immediately after phrase display.
 * This confirms transcription of words 3, 5 and 11 only; it is not account restore.
 */
export function verifyInitialRecoveryCheck(
  phraseValue: string,
  answers: readonly RecoveryCheckAnswer[],
): boolean {
  const phrase = normalizeMnemonic(phraseValue);
  if (!validateRecoveryPhrase(phrase) || answers.length !== INITIAL_RECOVERY_CHECK_POSITIONS.length) {
    return false;
  }

  const words = phrase.split(" ");
  const supplied = new Map<number, string>();

  for (const answer of answers) {
    if (
      !INITIAL_RECOVERY_CHECK_POSITIONS.includes(answer.position) ||
      supplied.has(answer.position) ||
      typeof answer.word !== "string"
    ) {
      return false;
    }

    supplied.set(answer.position, normalizeWord(answer.word));
  }

  return INITIAL_RECOVERY_CHECK_POSITIONS.every((position) => {
    const expected = words[position - 1];
    return typeof expected === "string" && supplied.get(position) === expected;
  });
}
