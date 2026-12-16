# MLS durable transport queue design

Status: encrypted queue persistence, retry primitives, and local inbound/outbound message history are implemented in the group manager; UI wiring remains incomplete.

## Why this layer is required

The MLS group manager currently persists the advanced ClientState before returning a generated application message, and persists a new ClientState before returning a processed inbound message. The HTTP transport is a separate API. A browser crash between those operations can therefore lose an outgoing wire message after advancing the sender ratchet, or leave an inbound delivery unacknowledged after advancing the receiver ratchet. Replaying that inbound packet may be rejected as a replay.

The queue must close those gaps before UI integration.

## Invariants

1. Private MLS ClientState, private KeyPackages, queued wire packets, and stored inbound/outbound plaintext message history are encrypted before IndexedDB writes. Public metadata is limited to account/group IDs, queue record IDs, packet type, delivery ID, idempotency ID, timestamps, and queue status.
2. A single IndexedDB read-write transaction commits a new encrypted group ClientState together with its corresponding outbox or inbox record. No network request is made inside an IndexedDB transaction.
3. An outgoing packet is not eligible for network delivery until its exact serialized bytes and stable client message ID are durably stored in the same transaction as the advanced sender state. Retries send the exact stored bytes with the same idempotency ID; they never regenerate an MLS packet from the newer state.
4. An inbound delivery is not acknowledged until its ratchet-advanced ClientState and a durable processed-delivery inbox record are committed together. If the same delivery is polled again, the client consults the inbox record and retries ACK without processing the MLS packet again.
5. A queue record is deleted only after a confirmed server ACK for inbound or confirmed server acceptance for outbound, with enough retention/diagnostics to recover ambiguous network outcomes. An ambiguous HTTP failure is not proof of non-acceptance.
6. Per-account and per-group record binding is authenticated by the encryption layer. Cross-account or cross-group substitution must fail decryption.
7. Queue processing is serialized with MLS group operations. Two tabs must not concurrently advance the same group state; use an IndexedDB lease/lock or Web Locks with a fail-closed fallback, and test crash/lease expiry.
8. Queue size, record count, and payload size are bounded. Expired or malformed records fail closed and are not silently reinterpreted.

## IndexedDB shape

Keep the existing database `sky-messenger-mls-state-vault`, but introduce a versioned schema migration rather than changing the current v1 store in place without upgrade tests.

Preferred stores:
- `mls-records`: existing encrypted private KeyPackage and ClientState records.
- `mls-transport-queue`: encrypted queue payload envelope plus minimal routing/status metadata. Compound primary key `[accountPublicId, groupRecordId, queueRecordId]`; indexes by account/status and account/group/status.

The queue payload should be a versioned binary/CBOR-or-TLS-safe structure containing exact wire bytes and immutable retry context. Avoid storing message plaintext in cleartext. Envelope AAD must bind account, group, queue record ID, direction, and schema version.

## Atomic storage API

Extend the store with a transaction-level method that accepts a bounded batch of validated puts/deletes across `mls-records` and `mls-transport-queue`. Open one `readwrite` transaction over both object stores and resolve only on `transaction.oncomplete`. Validate and encrypt all values before opening the transaction; do not await crypto or network work while the transaction is active.

The vault should expose a narrowly-scoped operation for:
- encrypting a new ClientState and an outbox/inbox payload before the transaction;
- atomically writing both encrypted envelopes;
- only then replacing/disposal of the previous in-memory state lease.

A storage failure poisons the live group session, as the current manager already does for state persistence failures.

## Outgoing state machine

`prepared -> sending -> accepted`

- Create stable `clientMessageId` before generating the MLS packet.
- Generate packet and next ClientState in the serialized group operation.
- Encrypt both; atomically store next ClientState + outbox item in one transaction.
- A worker reads `prepared` items and sends exact bytes with the original `clientMessageId`.
- Server acceptance transitions the item to `accepted`; remove after a bounded retention window or persist a compact completion marker for idempotent caller recovery.
- If the request times out, keep the same packet and ID. Never create a second MLS packet to replace it.

Welcome and Commit need their own queue item semantics and atomicity; do not treat a Welcome as an ordinary application packet. The existing server Welcome routing metadata (recipient and claimed KeyPackage ID) is immutable retry context.

## Incoming state machine

`received -> processed_ack_pending -> acknowledged`

- Poll delivery and validate digest/wire format as today.
- Check the durable inbox for delivery ID before touching MLS state.
- If already `processed_ack_pending`, retry server ACK and do not call `processIncoming` again.
- Otherwise process packet in the serialized group operation; encrypt resulting application plaintext (if any) plus delivery ID, sender, digest, and ack-pending status.
- Atomically persist next ClientState + inbox item. Only after transaction completion expose the decrypted message to the UI and send ACK.
- After confirmed ACK, update status or remove according to retention policy.
- Non-application MLS packets also need a processed marker so commits/proposals are not applied twice.

## Crash and concurrency test matrix

- Crash before transaction: old state remains; no queue item exists.
- Crash after transaction: new state and exact queue item both exist.
- Crash after send accepted but before local status update: retry same bytes and idempotency ID; server returns the existing delivery.
- Crash after inbound transaction but before ACK: duplicate poll is recognized; ACK is retried without reprocessing.
- Two tabs attempt send/process simultaneously: only one holds the group operation lease.
- Corrupt ciphertext, wrong account/group AAD, oversized queue payload, expired item, and IndexedDB quota/abort: fail closed; no plaintext queue data is exposed.
- Verify private key material and message plaintext do not appear in raw IndexedDB records.

## Delivery sequence

1. Add a v2 IndexedDB migration and transaction primitive with focused fake-IndexedDB tests.
2. Add a dedicated queue envelope purpose and vault methods; test AAD separation and encrypted-at-rest records.
3. Add atomic group-manager operations for outgoing packets and inbound delivery processing.
4. Add a transport worker that retries immutable outbox items and ACK-pending inbox items.
5. Test crash/restart and two-tab serialization.
6. Only then connect the UI and perform a two-browser end-to-end exchange.

## Explicitly out of scope

No D1 schema change, Cloudflare production deployment, UI integration, multi-device synchronization, or claim of exactly-once network delivery in this design phase. The guarantee is durable local state transitions plus idempotent server retries; delivery remains at-least-once across an unreliable network.


## Cross-tab group state ownership

The MLS group manager now acquires a browser Web Lock scoped to the authenticated
account public ID and group record ID before creating, joining, or loading a
decrypted group session. The exclusive lock remains held until that session is
closed. A second tab receives a fail-closed conflict instead of opening a
competing copy of the same ratchet state. If Web Locks is unavailable, group
state access is disabled rather than silently falling back to unsafe
concurrency.

This protects separate tabs in the same browser origin. It does not replace
server-side device identity checks, and it does not coordinate different
browsers or devices; MLS cryptographic state remains independently bound to
each account/device context.


## Encrypted inbound message recovery

New inbound application deliveries now store a versioned binary inbox record
inside the existing purpose-separated AES-GCM queue envelope. The record
contains the delivery marker, conversation/time metadata, the MLS-authenticated
application bytes, and authenticated data. The binary codec avoids base64
expansion of message bodies and enforces the existing 256 KiB encrypted queue
limit before the ClientState and inbox record are committed atomically.

MlsGroupSession.listStoredMessages(conversationId, limit) reads only the
current group's encrypted inbox records, validates their account/group/key
binding and metadata, and returns owned plaintext byte copies to the caller.
Callers must clear returned message and authenticated-data buffers after use.
Old version-1 JSON markers remain valid for duplicate suppression, but cannot
restore message bodies that were never persisted.


## Durable Commit and Welcome publication

Adding a member now requires immutable delivery context: the existing
conversation ID, the recipient public account ID, and the one-time claimed
KeyPackage ID. Before advancing the group state, the client allocates stable
idempotency IDs for both packets. It serializes the Commit and targeted Welcome
once, encrypts both outbox records, and commits them together with the new
ClientState in one IndexedDB batch.

Outbox replay now supports application, Commit, and Welcome packets. A Commit
is broadcast to the conversation's existing members; a Welcome is sent only
to the recipient and claimed KeyPackage identified in the persisted record.
Retries reuse the same bytes and IDs. A record is removed only after server
acceptance, so a lost Commit response leaves both handshake records available;
a later retry resends the Commit idempotently and then publishes the Welcome.


## Self-contained MLS Welcome

Member addition now requests the MLS ratchet-tree extension when creating the
Commit. This places the authenticated tree information into the Welcome
GroupInfo, so a recipient can join using only the opaque Welcome delivery and
its matching local KeyPackage material. No untrusted or separately transported
tree is required for the initial group join.


## Receiving a targeted MLS Welcome

A recipient can now accept a server-polled Welcome by delivery ID. The client
uses the server-provided claimed `keyPackageId` to locate the matching local
encrypted private/public pair, verifies that its Credential and signing key
belong to the currently registered device, and joins using the ratchet-tree
extension embedded in Welcome. The joined ClientState and a processed inbox
marker are committed in one IndexedDB batch before the one-time local pair is
removed or the server delivery is ACKed.

If the ACK response is lost, a repeated call finds the durable marker, verifies
that its group state is present, retries cleanup and ACK, and does not invoke
the MLS join/ratchet path again. Regular `syncInbox` rejects Welcome packets
so they cannot accidentally be processed as ordinary group messages.

## Encrypted local outgoing message history

Conversation-bound `MlsGroupSession.send(message, authenticatedData, conversationId)` writes an encrypted local history record in the same IndexedDB batch as the advanced MLS ClientState and the immutable ciphertext outbox item. The record uses the version-2 binary message codec with `direction: outbound` and `status: sent`, preserving the original application bytes and authenticated data only inside the account/group-bound AES-GCM queue envelope.

The outbox payload contains the exact serialized MLS wire packet and its idempotency ID, not application plaintext. Once the server accepts the packet, only the outbox item is deleted; the encrypted local history record remains available through `MlsGroupSession.listStoredMessages(conversationId)`. The read API returns both inbound and outbound application records and identifies each record with `direction`.

The conversation ID is intentionally an explicit third argument to `send()`. Client/UI code that omits it still gets durable ciphertext retry behavior, but it does not create an outgoing local history entry. Callers must clear returned plaintext and authenticated-data buffers after rendering/processing.

Regression checks cover outbound record round-trip, recovery after group-session reload, retention after server acceptance, and the absence of plaintext in raw IndexedDB envelopes and outbox JSON.

## Conversation-level orchestration

The new `src/client/mls-conversation-service.ts` module centralizes the application-level sequence used by a conversation UI:

- `prepareMlsConversationInvitation(manager, conversationId, recipientPublicId, packageId)` claims one explicitly selected device KeyPackage first, then loads or creates the deterministic conversation group and atomically queues its Commit + targeted Welcome. The caller must display/select one package from `listKeyPackages()`; this helper does not silently select a device.
- `acceptPendingMlsWelcomes()` accepts targeted Welcome deliveries by delivery ID before an ordinary inbox sync.
- `flushMlsConversationOutbox()` retries already persisted ciphertext. After an uncertain network send, use this function rather than repeating an epoch-changing `addMember()` or resending message plaintext.
- `sendMlsConversationMessage()` calls conversation-bound `send()` so outgoing plaintext is retained in the encrypted local history, then attempts outbox delivery.
- `syncMlsConversation()` accepts pending Welcomes, syncs ordinary deliveries, and returns decrypted local history. Returned plaintext buffers are caller-owned and must be cleared after display/processing.

Every helper that opens a group session closes it in a `finally` block so the cross-tab Web Lock is released even when transport or MLS processing fails. Network delivery remains separate from the durable epoch-changing invitation step.

The orchestration service is not yet connected to the PWA DOM. Before enabling invitation UI, add a durable invitation-operation ledger so a browser crash after `addMember()` commits the new epoch but before the UI receives its result can be recovered without creating another MLS Commit/Welcome. Also retain explicit per-device selection; one invocation targets one KeyPackage/device.

## Crash-safe invitation-operation ledger (next implementation step)

The conversation service currently separates KeyPackage claim, the MLS epoch-changing `addMember()`, and network outbox delivery. It is not yet crash-recoverable if the browser closes after `addMember()` commits the new ClientState and Commit/Welcome outbox but before the service returns its invitation result to the UI.

Implement a dedicated local invitation ledger before wiring invitation UI:

1. Add an `invitation-ledger` record kind to the existing account-scoped IndexedDB record store. Keep the existing database/store version unchanged if the current object-store key and indexes are sufficient; add validation for the new record kind.
2. Add a dedicated `mls-invitation-ledger` AES-GCM/HKDF purpose. Bind encryption to account public ID and the stable invitation record ID, separate from the transport queue purpose.
3. Define a versioned, bounded ledger payload containing stable operation ID, conversation ID, recipient SKY ID, selected device ID, selected KeyPackage ID, and status. Do not store plaintext messages or private KeyPackage material.
4. Persist the initial/claimed operation marker before the epoch-changing step so a retry after an uncertain claim response can reuse the same operation ID and selected KeyPackage ID.
5. Extend the group-manager add-member persistence path so the committed invitation marker, advanced ClientState, immutable Commit outbox item, and targeted Welcome outbox item are written in one IndexedDB `putBatch` transaction. The ledger must become `committed` in the same transaction as the epoch/outbox.
6. On recovery, a `committed` operation must return the original invitation result and only flush its already-persisted outbox items. It must never call `addMember()` or generate a second Commit/Welcome. An operation that never committed the MLS state can safely retry the same idempotent claim and then attempt the add.
7. Test crashes before the atomic transaction, after the atomic transaction but before UI response, during Commit send, and during Welcome send. Verify one epoch increment, stable bytes/IDs on retry, and no duplicate membership addition.

Do not deploy or change D1 for this local-only ledger. Do not connect invitation UI until the recovery tests pass.
