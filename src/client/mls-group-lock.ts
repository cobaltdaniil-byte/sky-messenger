export interface MlsGroupLockLease {
  release(): Promise<void>;
}

const ACCOUNT_PUBLIC_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const GROUP_RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/u;

export function mlsGroupLockName(accountPublicId: string, groupRecordId: string): string {
  if (!ACCOUNT_PUBLIC_ID_PATTERN.test(accountPublicId) ||
      !GROUP_RECORD_ID_PATTERN.test(groupRecordId)) {
    throw new Error("Invalid MLS group lock identity");
  }
  return `sky-messenger:mls-group:${accountPublicId}:${groupRecordId}`;
}

/**
 * Holds one exclusive browser lock for the entire lifetime of a decrypted
 * MLS group session. The non-blocking request prevents another tab from
 * opening a competing ratchet state; unsupported browsers fail closed.
 */
export async function acquireMlsGroupLock(
  lockManager: LockManager | undefined,
  accountPublicId: string,
  groupRecordId: string,
): Promise<MlsGroupLockLease> {
  const name = mlsGroupLockName(accountPublicId, groupRecordId);
  if (!lockManager || typeof lockManager.request !== "function") {
    throw new Error("Web Locks API is unavailable; MLS group state access is disabled to prevent multi-tab races");
  }

  let releaseHold!: () => void;
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  let acquiredResolve!: () => void;
  let acquiredReject!: (reason?: unknown) => void;
  const acquired = new Promise<void>((resolve, reject) => {
    acquiredResolve = resolve;
    acquiredReject = reject;
  });

  const request = lockManager.request(
    name,
    { mode: "exclusive", ifAvailable: true },
    async (lock) => {
      if (!lock) {
        acquiredReject(new Error("MLS group is already open in another tab"));
        return;
      }
      acquiredResolve();
      await hold;
    },
  ).catch((error: unknown) => {
    acquiredReject(error);
  });

  await acquired;
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      releaseHold();
      await request;
    },
  };
}
