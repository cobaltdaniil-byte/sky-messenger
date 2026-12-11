import type { EncryptedEnvelope } from "../auth/validation.js";
import type { MlsStateVault } from "./mls-vault.js";
import type {
  MlsHistoryArchiveSnapshot,
  MlsHistoryArchiveStore,
} from "./mls-history-archive-store.js";
import {
  decryptMlsHistoryBackupBytes,
  encryptMlsHistoryBackupBytes,
  type MlsEnvelopeBinding,
} from "./key-envelopes.js";
import { decodeMlsInboxRecord } from "./mls-inbox-record.js";

export interface MlsHistoryArchiveInput {
  recordId: string;
  payload: Uint8Array;
}

export interface MlsHistoryArchiveRecord extends MlsHistoryArchiveInput {}

const MAGIC = new Uint8Array([0x53, 0x4b, 0x59, 0x48]); // SKYH
const VERSION = 1;
const PREFIX_BYTES = 10;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024 - 16;
const MAX_RECORDS = 4096;
const MAX_RECORD_BYTES = 256 * 1024;
const RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/u;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function isHistoryRecord(recordId: string, payload: Uint8Array): boolean {
  const decoded = decodeMlsInboxRecord(payload);
  try {
    if (decoded.legacy || decoded.header.version !== 2) return false;
    const header = decoded.header;
    if (header.messageKind !== "applicationMessage" ||
        !header.conversationId || typeof header.createdAt !== "number" ||
        !decoded.applicationMessage) return false;
    if (header.queueRecordId !== recordId ||
        !recordId.startsWith("inbox:" + header.groupRecordId + ":")) {
      throw new Error("MLS history record does not match its encrypted storage key");
    }
    const validDirection =
      (header.direction === "inbound" && header.status === "processed") ||
      (header.direction === "outbound" && header.status === "sent");
    if (!validDirection) throw new Error("MLS history record has an invalid direction/status pair");
    return true;
  } finally {
    decoded.applicationMessage?.fill(0);
    decoded.authenticatedData.fill(0);
  }
}

/**
 * Serializes only completed application-message history from decrypted
 * transport-inbox records. ClientState, KeyPackages, queue operations,
 * invitation records, legacy markers and non-application markers are excluded.
 * The returned bytes are plaintext and must be encrypted before persistence or
 * network transfer, then cleared by the caller.
 */
export function encodeMlsHistoryArchive(records: MlsHistoryArchiveInput[]): Uint8Array {
  if (!Array.isArray(records) || records.length > MAX_RECORDS) {
    throw new Error("MLS history archive record count exceeds the allowed limit");
  }
  const selected: MlsHistoryArchiveInput[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (!record || typeof record.recordId !== "string" ||
        !RECORD_ID_PATTERN.test(record.recordId) ||
        !(record.payload instanceof Uint8Array) ||
        record.payload.byteLength === 0 || record.payload.byteLength > MAX_RECORD_BYTES) {
      throw new Error("Invalid MLS history archive input record");
    }
    if (seen.has(record.recordId)) throw new Error("Duplicate MLS history archive record ID");
    seen.add(record.recordId);
    if (isHistoryRecord(record.recordId, record.payload)) selected.push(record);
  }
  selected.sort((left, right) => left.recordId.localeCompare(right.recordId));
  if (selected.length === 0) throw new Error("No completed MLS history records are available to back up");

  const encodedIds = selected.map(record => encoder.encode(record.recordId));
  const totalLength = selected.reduce((total, record, index) =>
    total + 6 + (encodedIds[index]?.byteLength ?? 0) + record.payload.byteLength, PREFIX_BYTES);
  if (totalLength > MAX_ARCHIVE_BYTES) {
    throw new Error("MLS history archive exceeds the allowed size");
  }

  const output = new Uint8Array(totalLength);
  output.set(MAGIC, 0);
  const view = new DataView(output.buffer);
  view.setUint16(4, VERSION, false);
  view.setUint32(6, selected.length, false);
  let offset = PREFIX_BYTES;
  for (let index = 0; index < selected.length; index += 1) {
    const record = selected[index]!;
    const idBytes = encodedIds[index]!;
    view.setUint16(offset, idBytes.byteLength, false);
    view.setUint32(offset + 2, record.payload.byteLength, false);
    offset += 6;
    output.set(idBytes, offset);
    offset += idBytes.byteLength;
    output.set(record.payload, offset);
    offset += record.payload.byteLength;
    idBytes.fill(0);
  }
  return output;
}

/**
 * Decodes and revalidates every history record before returning owned copies.
 * On any error, all payload copies already created are wiped.
 */
export function decodeMlsHistoryArchive(bytes: Uint8Array): MlsHistoryArchiveRecord[] {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < PREFIX_BYTES ||
      bytes.byteLength > MAX_ARCHIVE_BYTES ||
      !MAGIC.every((byte, index) => bytes[index] === byte)) {
    throw new Error("Invalid or oversized MLS history archive");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(4, false) !== VERSION) throw new Error("Unsupported MLS history archive version");
  const count = view.getUint32(6, false);
  if (count < 1 || count > MAX_RECORDS) throw new Error("Invalid MLS history archive record count");

  const records: MlsHistoryArchiveRecord[] = [];
  let offset = PREFIX_BYTES;
  let previousId = "";
  try {
    for (let index = 0; index < count; index += 1) {
      if (offset + 6 > bytes.byteLength) throw new Error("Truncated MLS history archive record header");
      const idLength = view.getUint16(offset, false);
      const payloadLength = view.getUint32(offset + 2, false);
      offset += 6;
      if (idLength < 1 || idLength > 256 || payloadLength < 1 ||
          payloadLength > MAX_RECORD_BYTES || offset + idLength + payloadLength > bytes.byteLength) {
        throw new Error("Invalid MLS history archive record lengths");
      }
      const recordId = decoder.decode(bytes.subarray(offset, offset + idLength));
      offset += idLength;
      if (!RECORD_ID_PATTERN.test(recordId) || (previousId && recordId <= previousId)) {
        throw new Error("MLS history archive record IDs are invalid or not canonical");
      }
      previousId = recordId;
      const payload = bytes.slice(offset, offset + payloadLength);
      offset += payloadLength;
      if (!isHistoryRecord(recordId, payload)) {
        payload.fill(0);
        throw new Error("MLS history archive contains a non-history record");
      }
      records.push({ recordId, payload });
    }
    if (offset !== bytes.byteLength) throw new Error("MLS history archive contains trailing bytes");
    return records;
  } catch (error) {
    for (const record of records) record.payload.fill(0);
    throw error;
  }
}


export interface MlsHistoryBackupContext {
  accountPublicId: string;
  snapshotId: string;
  revision: number;
}

const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function historyBackupBinding(context: MlsHistoryBackupContext): MlsEnvelopeBinding {
  if (!context ||
      typeof context.accountPublicId !== "string" ||
      !/^(?:1|[0-9]{9})$/u.test(context.accountPublicId) ||
      typeof context.snapshotId !== "string" ||
      !SNAPSHOT_ID_PATTERN.test(context.snapshotId) ||
      !Number.isSafeInteger(context.revision) || context.revision < 1) {
    throw new Error("Invalid MLS history backup context");
  }
  return {
    accountPublicId: context.accountPublicId,
    recordId: "history-backup:" + context.snapshotId + ":" + context.revision,
  };
}

/** Encodes and encrypts a history-only snapshot; plaintext bytes are always wiped. */
export async function createEncryptedMlsHistoryBackup(
  masterKey: CryptoKey,
  context: MlsHistoryBackupContext,
  records: MlsHistoryArchiveInput[],
): Promise<EncryptedEnvelope> {
  const binding = historyBackupBinding(context);
  const plaintext = encodeMlsHistoryArchive(records);
  try {
    return await encryptMlsHistoryBackupBytes(masterKey, binding, plaintext);
  } finally {
    plaintext.fill(0);
  }
}

/** Authenticates, decrypts and validates a snapshot before returning owned records. */
export async function restoreEncryptedMlsHistoryBackup(
  masterKey: CryptoKey,
  context: MlsHistoryBackupContext,
  envelope: EncryptedEnvelope,
): Promise<MlsHistoryArchiveRecord[]> {
  const binding = historyBackupBinding(context);
  const plaintext = await decryptMlsHistoryBackupBytes(masterKey, binding, envelope);
  try {
    return decodeMlsHistoryArchive(plaintext);
  } finally {
    plaintext.fill(0);
  }
}


/**
 * Builds an encrypted snapshot from the vault's decrypted inbox queue and
 * wipes every queue payload after the archive has been encoded and encrypted.
 * Only validated completed application-message history survives the codec.
 */
export async function createEncryptedMlsHistoryBackupFromVault(
  vault: Pick<MlsStateVault, "listQueueRecords">,
  masterKey: CryptoKey,
  context: MlsHistoryBackupContext,
): Promise<EncryptedEnvelope> {
  const queueRecords = await vault.listQueueRecords(
    masterKey,
    context.accountPublicId,
    "transport-inbox",
  );
  try {
    return await createEncryptedMlsHistoryBackup(masterKey, context, queueRecords);
  } finally {
    for (const record of queueRecords) record.payload.fill(0);
  }
}


export interface SavedMlsHistoryBackup {
  snapshotId: string;
  revision: number;
  createdAt: number;
}

/**
 * Creates and atomically saves the next encrypted history snapshot.
 * Concurrent writers use the same observed revision; only one CAS can win.
 * The previous snapshot remains active if this write loses the race.
 */
export async function saveMlsHistoryBackupFromVault(
  vault: Pick<MlsStateVault, "listQueueRecords">,
  archiveStore: Pick<MlsHistoryArchiveStore, "getActive" | "compareAndSwap">,
  masterKey: CryptoKey,
  accountPublicId: string,
): Promise<SavedMlsHistoryBackup> {
  const current = await archiveStore.getActive(accountPublicId);
  const expectedRevision = current?.revision ?? null;
  const revision = (expectedRevision ?? 0) + 1;
  const snapshotId = crypto.randomUUID();
  const createdAt = Date.now();
  const context = { accountPublicId, snapshotId, revision };
  const envelope = await createEncryptedMlsHistoryBackupFromVault(vault, masterKey, context);
  const snapshot: MlsHistoryArchiveSnapshot = {
    accountPublicId,
    snapshotId,
    revision,
    createdAt,
    envelope,
  };
  if (!await archiveStore.compareAndSwap(snapshot, expectedRevision)) {
    throw new Error("MLS history archive changed during backup; retry from the latest revision");
  }
  return { snapshotId, revision, createdAt };
}

/** Restores and validates the active encrypted archive without importing MLS group state. */
export async function restoreMlsHistoryBackupFromStore(
  archiveStore: Pick<MlsHistoryArchiveStore, "getActive">,
  masterKey: CryptoKey,
  accountPublicId: string,
): Promise<MlsHistoryArchiveRecord[] | null> {
  const snapshot = await archiveStore.getActive(accountPublicId);
  if (!snapshot) return null;
  return restoreEncryptedMlsHistoryBackup(masterKey, {
    accountPublicId: snapshot.accountPublicId,
    snapshotId: snapshot.snapshotId,
    revision: snapshot.revision,
  }, snapshot.envelope);
}
