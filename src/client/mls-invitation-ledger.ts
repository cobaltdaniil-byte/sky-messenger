const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SKY_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/u;

export interface MlsInvitationOperation {
  version: 1;
  operationId: string;
  status: "prepared" | "committed";
  conversationId: string;
  recipientPublicId: string;
  keyPackageId: string;
  deviceId: string | null;
  groupRecordId: string;
  createdAt: number;
  updatedAt: number;
  committedAt: number | null;
  epoch: string | null;
  commitQueueRecordId: string | null;
  welcomeQueueRecordId: string | null;
}

export function mlsInvitationOperationRecordId(operationId: string): string {
  if (!UUID_PATTERN.test(operationId)) throw new Error("Invalid MLS invitation operation ID");
  return `invitation:${operationId}`;
}

export function validateMlsInvitationOperation(value: unknown): asserts value is MlsInvitationOperation {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid MLS invitation operation record");
  }
  const item = value as Record<string, unknown>;
  const expected = [
    "version", "operationId", "status", "conversationId", "recipientPublicId", "keyPackageId",
    "deviceId", "groupRecordId", "createdAt", "updatedAt", "committedAt", "epoch",
    "commitQueueRecordId", "welcomeQueueRecordId",
  ].sort().join(",");
  if (Object.keys(item).sort().join(",") !== expected || item.version !== 1 ||
      (item.status !== "prepared" && item.status !== "committed") ||
      typeof item.operationId !== "string" || !UUID_PATTERN.test(item.operationId) ||
      typeof item.conversationId !== "string" || !UUID_PATTERN.test(item.conversationId) ||
      typeof item.recipientPublicId !== "string" || !SKY_ID_PATTERN.test(item.recipientPublicId) ||
      typeof item.keyPackageId !== "string" || !UUID_PATTERN.test(item.keyPackageId) ||
      !(item.deviceId === null || (typeof item.deviceId === "string" && UUID_PATTERN.test(item.deviceId))) ||
      typeof item.groupRecordId !== "string" || !RECORD_ID_PATTERN.test(item.groupRecordId) ||
      !Number.isSafeInteger(item.createdAt) || (item.createdAt as number) < 0 ||
      !Number.isSafeInteger(item.updatedAt) || (item.updatedAt as number) < (item.createdAt as number) ||
      !(item.committedAt === null || (Number.isSafeInteger(item.committedAt) && (item.committedAt as number) >= (item.updatedAt as number))) ||
      !(item.epoch === null || (typeof item.epoch === "string" && /^(?:0|[1-9][0-9]{0,39})$/u.test(item.epoch))) ||
      !(item.commitQueueRecordId === null || (typeof item.commitQueueRecordId === "string" && RECORD_ID_PATTERN.test(item.commitQueueRecordId))) ||
      !(item.welcomeQueueRecordId === null || (typeof item.welcomeQueueRecordId === "string" && RECORD_ID_PATTERN.test(item.welcomeQueueRecordId)))) {
    throw new Error("Invalid MLS invitation operation record");
  }
  if (item.status === "prepared" &&
      (item.committedAt !== null || item.epoch !== null || item.commitQueueRecordId !== null || item.welcomeQueueRecordId !== null)) {
    throw new Error("Prepared MLS invitation operation contains committed fields");
  }
  if (item.status === "committed" &&
      (item.deviceId === null || item.committedAt === null || item.epoch === null ||
       item.commitQueueRecordId === null || item.welcomeQueueRecordId === null)) {
    throw new Error("Committed MLS invitation operation is incomplete");
  }
}

export function encodeMlsInvitationOperation(operation: MlsInvitationOperation): Uint8Array {
  validateMlsInvitationOperation(operation);
  return new TextEncoder().encode(JSON.stringify(operation));
}

export function decodeMlsInvitationOperation(payload: Uint8Array): MlsInvitationOperation {
  if (!(payload instanceof Uint8Array) || payload.byteLength === 0 || payload.byteLength > 16 * 1024) {
    throw new Error("Invalid MLS invitation operation payload");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    throw new Error("Malformed MLS invitation operation payload");
  }
  validateMlsInvitationOperation(parsed);
  return parsed;
}
