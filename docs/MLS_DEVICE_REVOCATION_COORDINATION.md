# MLS: coordination of revoked-device exclusion across account devices

Status: protocol design for implementation on `feature/account-registration`. This document does not claim that cross-device coordination is already implemented.

## Problem

The client can create a standard MLS `Remove` proposal and `Commit` for a revoked device when the conversation's encrypted `ClientState` is present in its own vault. Another active device belonging to the same account may hold an independent copy of the same group state. If both clients react to the same device revocation and independently commit from the same source epoch, the group can fork: the other members cannot safely apply two different Commits derived from one prior epoch.

Existing per-device delivery receipts make an accepted Commit visible to active sibling devices. They do not elect a single device to create that Commit.

## Coordination key and winner

The server keeps one durable coordination record for each pair:

- `conversation_uuid`
- `revoked_device_uuid`

The first active account device which proves that it has matching local group state may claim that pair. The claim is bound to the authenticated account, the conversation, the revoked device, and the requester's registered Ed25519 device identity. A claim is accepted only when the target device belongs to the same account, is already revoked, and that account is a member of the conversation.

A client must inspect its local MLS ratchet tree before claiming. A device with neither the target's authenticated MLS leaf nor an existing durable Remove outbox item must not reserve the pair; otherwise a device without the relevant group state could block the device that actually has it.

## Why the coordinator is durable rather than a short TTL lease

A time-expiring lock is unsafe here. Before making a network request, the winning client persists the new ClientState and the exact Remove Commit bytes in its encrypted outbox. If that device merely goes offline and its lock expires, a second device could independently create a different Commit from its still-old epoch. The first device could later reconnect with its already-advanced local state.

Therefore a claim does not expire merely because of elapsed time. The owner retries its exact persisted bytes and original idempotency key. A transfer is allowed only after the server has irrevocably revoked the coordinator device and only when no Commit delivery has been accepted for the pair. Revocation deletes that device's bound sessions; a database trigger clears only its uncommitted coordinator claims. The revoked coordinator can no longer authenticate a delivery, and the next active device with the required local group state may claim the now-unowned pair.

This deliberately prefers safety over automatic takeover. A permanently lost-but-not-revoked coordinator must be explicitly revoked from another active device before ownership can move.

## Commit acceptance and fencing

A Remove Commit delivery carries the target device UUID as a dedicated header included in the canonical Ed25519 request signature, along with the existing method/path, timestamp, nonce, body digest, packet type, and idempotency key.

The Worker accepts such a delivery only if all of these are true:

1. The request proof belongs to an active registered device and the session is bound to that device.
2. The caller owns the uncommitted coordinator record for this exact conversation and revoked target.
3. The target belongs to the same account and is revoked.
4. The packet type is `commit`, with no unrelated recipient/Welcome routing.
5. The conversation still contains the account as a member.

Creating the opaque delivery, creating per-device receipts, and marking the coordination record committed with that delivery ID must occur in one D1 batch. The commit marker is durable and never becomes claimable again, even after the transport payload reaches its normal retention expiry. A retry of the original request resolves through the existing idempotency key and returns the same delivery; a different Commit cannot replace it.

The existing receipt fan-out sends that single Commit to all active conversation devices except the sender. The revoked target device is not active and receives no receipt. Server storage remains opaque: no MLS plaintext, private key, ratchet state, or decrypted group tree is accepted or stored.

## Client discovery

After login/device registration and when the device inventory is refreshed, each active PWA client enumerates the account's revoked devices and scans only conversation group states in its own encrypted vault. For each matching target leaf (or a saved Remove outbox retry), it attempts the durable claim. A client which loses the claim does not produce a Commit; it waits for the winner's normal per-device MLS delivery.

This is eventual discovery, not push delivery. A currently running sibling device learns about revocation when it next refreshes the device inventory or starts a new session. Real-time push/event delivery is outside this increment.

## Failure and recovery rules

- Lost response after Worker acceptance: retry the exact encrypted outbox bytes and original idempotency key. The server returns the already accepted delivery; it must not create another Commit.
- Client crashes before acceptance: the same coordinator remains the only sender and retries its durable outbox after restart.
- Coordinator is permanently lost before acceptance: revoke that coordinator device; only then can a different active device claim the pair and construct a Commit from its unchanged local group epoch.
- Coordinator is revoked after acceptance: the committed marker remains; no successor creates a second Commit.
- A device which missed an accepted Commit past the existing transport retention window must use a separately designed MLS recovery/rejoin path. Expiry must never silently unlock the pair for another Remove Commit from a stale epoch.

## Implementation boundary

The next implementation increment is the D1 coordinator table/guards, signed claim endpoint, and atomic Commit-to-coordinator binding; then the client transport/group-manager integration, automatic revoked-device scan, migration checks, real local Worker + D1 tests, and Chromium PWA E2E. Until those checks pass, the current feature remains local per-device cleanup and must not be described as account-wide MLS exclusion.
