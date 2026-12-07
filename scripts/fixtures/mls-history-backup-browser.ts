import { restoreMasterKeyFromPassword } from "../../src/client/key-envelopes.js";
import { createMlsHistoryBackupApi } from "../../src/client/mls-history-backup-api.js";
import { createIndexedDbMlsHistoryArchiveStore } from "../../src/client/mls-history-archive-store.js";
import {
  decodeMlsHistoryArchiveMessages,
  renderMlsConversationMessages,
  wipeMlsHistoryArchiveMap,
} from "../../src/client/mls-history-view.js";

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
  renderedConversationCount: number;
  renderedMessageCount: number;
  renderedReadOnlyCount: number;
  renderedMessageTexts: string[];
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

  const archiveMessages = decodeMlsHistoryArchiveMessages(result.records);
  let applicationMessageCount = 0;
  const renderedMessageTexts: string[] = [];
  const conversationsRoot = document.querySelector<HTMLElement>("#restored-conversations");
  if (!conversationsRoot) throw new Error("Conversation restore mount is missing");
  conversationsRoot.replaceChildren();

  try {
    for (const [conversationId, messages] of archiveMessages) {
      applicationMessageCount += messages.length;
      const section = document.createElement("section");
      section.dataset.conversationId = conversationId;
      const heading = document.createElement("h2");
      heading.textContent = "Переписка " + conversationId;
      const history = document.createElement("div");
      history.dataset.testid = "conversation-history";
      renderMlsConversationMessages(history, messages);
      for (const body of history.querySelectorAll("article p")) {
        renderedMessageTexts.push(body.textContent ?? "");
      }
      section.append(heading, history);
      conversationsRoot.append(section);
    }
  } finally {
    wipeMlsHistoryArchiveMap(archiveMessages);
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
    renderedConversationCount: conversationsRoot.querySelectorAll("section[data-conversation-id]").length,
    renderedMessageCount: conversationsRoot.querySelectorAll("article.message-placeholder").length,
    renderedReadOnlyCount: conversationsRoot.querySelectorAll("article .item-meta").length -
      conversationsRoot.querySelectorAll("article strong").length,
    renderedMessageTexts,
  };
};
