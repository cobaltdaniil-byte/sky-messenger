import { restoreMasterKeyFromPassword } from "../../src/client/key-envelopes.js";
import { createMlsHistoryBackupApi } from "../../src/client/mls-history-backup-api.js";
import { createIndexedDbMlsHistoryArchiveStore } from "../../src/client/mls-history-archive-store.js";
import { decodeMlsInboxRecord } from "../../src/client/mls-inbox-record.js";

interface RestoreInput {
  accountPublicId: string;
  opaqueExportKey: string;
  passwordKeyEnvelope: {
    version: 1;
    salt: string;
    nonce: string;
    ciphertext: string;
  };
}

interface RestoreResult {
  hadArchiveBefore: boolean;
  localStorageEntriesBefore: number;
  snapshotId: string;
  revision: number;
  recordCount: number;
  applicationMessageCount: number;
  cachedLocally: boolean;
  localSnapshotId: string | null;
  localRevision: number | null;
}

declare global {
  interface Window {
    restoreHistoryBackupInFreshBrowser?: (input: RestoreInput) => Promise<RestoreResult>;
  }
}

window.restoreHistoryBackupInFreshBrowser = async (input) => {
  const existingDatabases = await indexedDB.databases();
  const hadArchiveBefore = existingDatabases.some(
    database => database.name === "sky-messenger-mls-history-archive",
  );
  const localStorageEntriesBefore = localStorage.length;
  const masterKey = await restoreMasterKeyFromPassword(
    input.opaqueExportKey,
    input.passwordKeyEnvelope,
  );
  const archiveStore = createIndexedDbMlsHistoryArchiveStore();
  if (await archiveStore.getActive(input.accountPublicId) !== null) {
    throw new Error("Clean browser context unexpectedly already has an encrypted history archive");
  }

  const api = createMlsHistoryBackupApi(window.fetch.bind(window));
  const result = await api.download({
    accountPublicId: input.accountPublicId,
    masterKey,
    archiveStore,
  });
  if (!result) throw new Error("Clean browser context could not find the remote history archive");

  let applicationMessageCount = 0;
  try {
    for (const record of result.records) {
      let decoded: ReturnType<typeof decodeMlsInboxRecord> | null = null;
      try {
        decoded = decodeMlsInboxRecord(record.payload);
        if (!decoded.legacy &&
            decoded.header.version === 2 &&
            decoded.header.messageKind === "applicationMessage" &&
            decoded.applicationMessage !== null) {
          applicationMessageCount += 1;
        }
      } finally {
        decoded?.applicationMessage?.fill(0);
        decoded?.authenticatedData.fill(0);
        record.payload.fill(0);
      }
    }
  } finally {
    for (const record of result.records) record.payload.fill(0);
  }

  const cached = await archiveStore.getActive(input.accountPublicId);
  return {
    hadArchiveBefore,
    localStorageEntriesBefore,
    snapshotId: result.snapshotId,
    revision: result.revision,
    recordCount: result.records.length,
    applicationMessageCount,
    cachedLocally: result.cachedLocally,
    localSnapshotId: cached?.snapshotId ?? null,
    localRevision: cached?.revision ?? null,
  };
};
