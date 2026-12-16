export type MlsInboxMessageKind = "applicationMessage" | "newState";

export interface MlsInboxRecordHeader {
  version: 2;
  direction: "inbound" | "outbound";
  status: "processed" | "sent";
  groupRecordId: string;
  queueRecordId: string;
  deliveryId: string;
  digest: string;
  processedAt: number;
  messageKind: MlsInboxMessageKind;
  conversationId?: string;
  createdAt?: number;
  senderLeafIndex?: number;
  applicationMessageLength: number;
  authenticatedDataLength: number;
}

export type MlsInboxRecordHeaderInput = Omit<
  MlsInboxRecordHeader,
  "version" | "direction" | "status" | "applicationMessageLength" | "authenticatedDataLength"
> & Partial<Pick<MlsInboxRecordHeader, "direction" | "status">>;

export interface DecodedMlsInboxRecord {
  header: MlsInboxRecordHeader | {
    version: 1;
    direction: "inbound";
    status: "processed";
    groupRecordId: string;
    queueRecordId: string;
    deliveryId: string;
    digest: string;
    processedAt: number;
  };
  legacy: boolean;
  applicationMessage: Uint8Array | null;
  authenticatedData: Uint8Array;
}

const MAGIC = new Uint8Array([0x53, 0x4b, 0x59, 0x49]); // SKYI
const PREFIX_BYTES = 8;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/u;
const DIGEST_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSafeTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validateHeader(value: unknown): asserts value is MlsInboxRecordHeader {
  if (!isRecord(value) ||
      value.version !== 2 ||
      (value.direction !== "inbound" && value.direction !== "outbound") ||
      (value.status !== "processed" && value.status !== "sent") ||
      (value.direction === "inbound" && value.status !== "processed") ||
      (value.direction === "outbound" && value.status !== "sent") ||
      typeof value.groupRecordId !== "string" || !RECORD_ID_PATTERN.test(value.groupRecordId) ||
      typeof value.queueRecordId !== "string" || !RECORD_ID_PATTERN.test(value.queueRecordId) ||
      typeof value.deliveryId !== "string" || !UUID_PATTERN.test(value.deliveryId) ||
      typeof value.digest !== "string" || !DIGEST_PATTERN.test(value.digest) ||
      !isSafeTimestamp(value.processedAt) ||
      (value.messageKind !== "applicationMessage" && value.messageKind !== "newState") ||
      (value.conversationId !== undefined &&
        (typeof value.conversationId !== "string" || !UUID_PATTERN.test(value.conversationId))) ||
      (value.createdAt !== undefined && !isSafeTimestamp(value.createdAt)) ||
      (value.senderLeafIndex !== undefined &&
        (typeof value.senderLeafIndex !== "number" ||
         !Number.isSafeInteger(value.senderLeafIndex) || value.senderLeafIndex < 0)) ||
      typeof value.applicationMessageLength !== "number" ||
      !Number.isSafeInteger(value.applicationMessageLength) ||
      typeof value.authenticatedDataLength !== "number" ||
      !Number.isSafeInteger(value.authenticatedDataLength) ||
      value.applicationMessageLength < 0 ||
      value.authenticatedDataLength < 0) {
    throw new Error("Malformed encrypted MLS inbox record header");
  }
  if ((value.conversationId === undefined) !== (value.createdAt === undefined)) {
    throw new Error("MLS inbox conversation metadata is incomplete");
  }
  if (value.messageKind === "applicationMessage" && value.applicationMessageLength < 1) {
    throw new Error("MLS inbox application message is empty");
  }
  if (value.messageKind === "newState" && value.applicationMessageLength !== 0) {
    throw new Error("MLS non-application inbox record contains message bytes");
  }
  if (value.direction === "outbound" && value.messageKind !== "applicationMessage") {
    throw new Error("MLS outbound history can contain only application messages");
  }
}

function validateLegacyHeader(value: unknown): asserts value is DecodedMlsInboxRecord["header"] {
  if (!isRecord(value) ||
      value.version !== 1 ||
      value.direction !== "inbound" ||
      value.status !== "processed" ||
      typeof value.groupRecordId !== "string" || !RECORD_ID_PATTERN.test(value.groupRecordId) ||
      typeof value.queueRecordId !== "string" || !RECORD_ID_PATTERN.test(value.queueRecordId) ||
      typeof value.deliveryId !== "string" || !UUID_PATTERN.test(value.deliveryId) ||
      typeof value.digest !== "string" || !DIGEST_PATTERN.test(value.digest) ||
      !isSafeTimestamp(value.processedAt)) {
    throw new Error("Malformed legacy MLS inbox marker");
  }
}

export function encodeMlsInboxRecord(
  header: MlsInboxRecordHeaderInput,
  applicationMessage: Uint8Array | null,
  authenticatedData: Uint8Array,
): Uint8Array {
  if (!(authenticatedData instanceof Uint8Array) ||
      (applicationMessage !== null && !(applicationMessage instanceof Uint8Array))) {
    throw new Error("Invalid MLS inbox record byte fields");
  }
  const messageLength = applicationMessage?.byteLength ?? 0;
  if (header.messageKind === "applicationMessage" && messageLength === 0) {
    throw new Error("MLS inbox application message is empty");
  }
  if (header.messageKind === "newState" && messageLength !== 0) {
    throw new Error("MLS non-application inbox record cannot contain message bytes");
  }

  const direction = header.direction ?? "inbound";
  const status = header.status ?? (direction === "inbound" ? "processed" : "sent");
  const completeHeader = {
    version: 2,
    ...header,
    direction,
    status,
    applicationMessageLength: messageLength,
    authenticatedDataLength: authenticatedData.byteLength,
  };
  validateHeader(completeHeader);
  const headerBytes = encoder.encode(JSON.stringify(completeHeader));
  if (headerBytes.byteLength === 0 || headerBytes.byteLength > MAX_HEADER_BYTES) {
    headerBytes.fill(0);
    throw new Error("MLS inbox record header exceeds the allowed size");
  }

  const totalLength = PREFIX_BYTES + headerBytes.byteLength + messageLength + authenticatedData.byteLength;
  if (totalLength > MAX_RECORD_BYTES) {
    headerBytes.fill(0);
    throw new Error("MLS inbox record exceeds the encrypted queue size limit");
  }

  const output = new Uint8Array(totalLength);
  output.set(MAGIC, 0);
  new DataView(output.buffer).setUint32(4, headerBytes.byteLength, false);
  output.set(headerBytes, PREFIX_BYTES);
  let offset = PREFIX_BYTES + headerBytes.byteLength;
  if (applicationMessage) {
    output.set(applicationMessage, offset);
    offset += applicationMessage.byteLength;
  }
  output.set(authenticatedData, offset);
  headerBytes.fill(0);
  return output;
}

/** Decodes both the current binary inbox record and the previous JSON marker. */
export function decodeMlsInboxRecord(payload: Uint8Array): DecodedMlsInboxRecord {
  if (!(payload instanceof Uint8Array) || payload.byteLength === 0 || payload.byteLength > MAX_RECORD_BYTES) {
    throw new Error("Invalid or oversized encrypted MLS inbox record");
  }

  const hasMagic = payload.byteLength >= MAGIC.byteLength &&
    MAGIC.every((byte, index) => payload[index] === byte);
  if (!hasMagic) {
    let legacy: unknown;
    try {
      legacy = JSON.parse(decoder.decode(payload));
    } catch {
      throw new Error("Unrecognized MLS inbox record format");
    }
    validateLegacyHeader(legacy);
    return {
      header: legacy,
      legacy: true,
      applicationMessage: null,
      authenticatedData: new Uint8Array(0),
    };
  }

  if (payload.byteLength < PREFIX_BYTES) throw new Error("Truncated MLS inbox record prefix");
  const headerLength = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    .getUint32(4, false);
  if (headerLength === 0 || headerLength > MAX_HEADER_BYTES ||
      PREFIX_BYTES + headerLength > payload.byteLength) {
    throw new Error("Invalid MLS inbox record header length");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(payload.subarray(PREFIX_BYTES, PREFIX_BYTES + headerLength)));
  } catch {
    throw new Error("Malformed MLS inbox record header encoding");
  }
  validateHeader(parsed);
  const expectedLength = PREFIX_BYTES + headerLength +
    parsed.applicationMessageLength + parsed.authenticatedDataLength;
  if (expectedLength !== payload.byteLength) {
    throw new Error("MLS inbox record byte lengths do not match its header");
  }

  const messageStart = PREFIX_BYTES + headerLength;
  const messageEnd = messageStart + parsed.applicationMessageLength;
  const applicationMessage = parsed.messageKind === "applicationMessage"
    ? payload.slice(messageStart, messageEnd)
    : null;
  const authenticatedData = payload.slice(messageEnd);
  return {
    header: parsed,
    legacy: false,
    applicationMessage,
    authenticatedData,
  };
}
