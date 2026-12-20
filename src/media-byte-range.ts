export interface ParsedByteRange {
  start: number;
  end: number;
}

export type ByteRangeDecision =
  | { kind: "full" }
  | ({ kind: "partial" } & ParsedByteRange)
  | { kind: "invalid" };

/**
 * Parses the single byte range used by browser media seeking.
 * Multi-range requests are deliberately rejected because media elements use
 * one range at a time; malformed and unsatisfiable ranges produce HTTP 416.
 */
export function parseHttpByteRange(
  header: string | null,
  totalBytes: number,
): ByteRangeDecision {
  if (header === null) return { kind: "full" };
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || header.length > 128) {
    return { kind: "invalid" };
  }

  const match = /^bytes=(\\d*)-(\\d*)$/iu.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return { kind: "invalid" };

  const parsePosition = (value: string): number | null => {
    if (value === "") return null;
    if (!/^\\d+$/u.test(value)) return Number.NaN;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
  };

  const first = parsePosition(match[1] ?? "");
  const second = parsePosition(match[2] ?? "");
  if ((first !== null && !Number.isSafeInteger(first)) ||
      (second !== null && !Number.isSafeInteger(second))) {
    return { kind: "invalid" };
  }

  if (first === null) {
    // Suffix range: bytes=-N means the final N bytes.
    if (second === null || second <= 0) return { kind: "invalid" };
    return {
      kind: "partial",
      start: Math.max(0, totalBytes - second),
      end: totalBytes - 1,
    };
  }

  if (first >= totalBytes) return { kind: "invalid" };
  const end = second === null ? totalBytes - 1 : Math.min(second, totalBytes - 1);
  if (end < first) return { kind: "invalid" };
  return { kind: "partial", start: first, end };
}
