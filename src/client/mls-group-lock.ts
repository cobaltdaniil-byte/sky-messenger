export interface MlsGroupLockLease {
  release(): Promise<void>;
}

const ACCOUNT_PUBLIC_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const GROUP_RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/u;
export const DEFAULT_MLS_GROUP_LOCK_WAIT_TIMEOUT_MS = 15_000;

export function mlsGroupLockName(accountPublicId: string, groupRecordId: string): string {
  if (!ACCOUNT_PUBLIC_ID_PATTERN.test(accountPublicId) ||
      !GROUP_RECORD_ID_PATTERN.test(groupRecordId)) {
    throw new Error("Invalid MLS group lock identity");
  }
  return `sky-messenger:mls-group:${accountPublicId}:${groupRecordId}`;
}

/**
 * Holds one exclusive browser lock for the entire lifetime of a decrypted
 * MLS group session. Contending tabs queue for the same group instead of
 * failing immediately; waiting is bounded so a suspended tab cannot block
 * the account indefinitely. Different conversation IDs use different locks.
 */
export async function acquireMlsGroupLock(
  lockManager: LockManager | undefined,
  accountPublicId: string,
  groupRecordId: string,
  waitTimeoutMs = DEFAULT_MLS_GROUP_LOCK_WAIT_TIMEOUT_MS,
): Promise<MlsGroupLockLease> {
  const name = mlsGroupLockName(accountPublicId, groupRecordId);
  if (!lockManager || typeof lockManager.request !== "function") {
    throw new Error("Web Locks API is unavailable; MLS group state access is disabled to prevent multi-tab races");
  }
  if (!Number.isSafeInteger(waitTimeoutMs) || waitTimeoutMs < 1 || waitTimeoutMs > 120_000) {
    throw new Error("Invalid MLS group lock wait timeout");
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

  const controller = new AbortController();
  let waitExpired = false;
  const timeout = setTimeout(() => {
    waitExpired = true;
    controller.abort();
  }, waitTimeoutMs);

  const request = Promise.resolve()
    .then(() => lockManager.request(
      name,
      { mode: "exclusive", signal: controller.signal },
      async (lock) => {
        if (!lock) {
          clearTimeout(timeout);
          acquiredReject(new Error("Web Locks API did not grant the requested MLS group lock"));
          return;
        }
        // The wait timeout applies only until acquisition. Once acquired, the
        // lease is held until the decrypted group session is explicitly closed.
        clearTimeout(timeout);
        acquiredResolve();
        await hold;
      },
    ))
    .catch((error: unknown) => {
      clearTimeout(timeout);
      acquiredReject(waitExpired
        ? new Error(
            `Timed out waiting ${waitTimeoutMs} ms for MLS group lock ${name}; ` +
            "another tab may be suspended while holding this group.",
          )
        : error);
    });

  try {
    await acquired;
  } catch (error) {
    clearTimeout(timeout);
    throw error;
  }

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
