import test from "node:test";
import assert from "node:assert/strict";
import {
  createApplicationMessage,
  createCommit,
  createGroup,
  clientStateDecoder,
  clientStateEncoder,
  decode,
  defaultCredentialTypes,
  encode,
  generateKeyPackage,
  getCiphersuiteImpl,
  joinGroup,
  processKeyPackage,
  processMessage,
  unsafeTestingAuthenticationService,
  zeroOutUint8Array,
} from "ts-mls";

test("MLS establishes a two-member group and encrypts an application message", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const context = { cipherSuite, authService: unsafeTestingAuthenticationService };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const aliceKeys = await generateKeyPackage({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: encoder.encode("sky-test-alice"),
    },
    cipherSuite,
  });
  let aliceState = await createGroup({
    context,
    groupId: crypto.getRandomValues(new Uint8Array(16)),
    keyPackage: aliceKeys.publicPackage,
    privateKeyPackage: aliceKeys.privatePackage,
  });

  const encodedAliceState = encode(clientStateEncoder, aliceState);
  const restoredAliceState = decode(clientStateDecoder, encodedAliceState);
  assert.ok(restoredAliceState, "Alice's MLS state must survive serialization");
  aliceState = restoredAliceState;

  const bobKeys = await generateKeyPackage({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: encoder.encode("sky-test-bob"),
    },
    cipherSuite,
  });

  const addBob = await processKeyPackage({
    context,
    state: aliceState,
    keyPackage: bobKeys.publicPackage,
  });
  const commit = await createCommit({
    context,
    state: aliceState,
    extraProposals: [addBob],
  });
  aliceState = commit.newState;
  commit.consumed.forEach(zeroOutUint8Array);
  assert.ok(commit.welcome, "adding Bob must produce a Welcome message");

  let bobState = await joinGroup({
    context,
    welcome: commit.welcome.welcome,
    keyPackage: bobKeys.publicPackage,
    privateKeys: bobKeys.privatePackage,
    ratchetTree: aliceState.ratchetTree,
  });

  const encodedBobState = encode(clientStateEncoder, bobState);
  const restoredBobState = decode(clientStateDecoder, encodedBobState);
  assert.ok(restoredBobState, "Bob's MLS state must survive serialization");
  bobState = restoredBobState;

  const expected = "SKY MLS encrypted test";
  const sent = await createApplicationMessage({
    context,
    state: aliceState,
    message: encoder.encode(expected),
  });
  aliceState = sent.newState;
  sent.consumed.forEach(zeroOutUint8Array);

  const encodedAliceAfterSend = encode(clientStateEncoder, aliceState);
  const restoredAliceAfterSend = decode(clientStateDecoder, encodedAliceAfterSend);
  assert.ok(restoredAliceAfterSend, "Alice's sending ratchet state must survive serialization");
  aliceState = restoredAliceAfterSend;

  const received = await processMessage({
    context,
    state: bobState,
    message: sent.message,
  });
  bobState = received.newState;
  received.consumed.forEach(zeroOutUint8Array);

  assert.equal(received.kind, "applicationMessage");
  assert.equal(decoder.decode(received.message), expected);

  const encodedBobAfterReceive = encode(clientStateEncoder, bobState);
  const restoredBobAfterReceive = decode(clientStateDecoder, encodedBobAfterReceive);
  assert.ok(restoredBobAfterReceive, "Bob's receiving ratchet state must survive serialization");
  bobState = restoredBobAfterReceive;

  const replyText = "SKY MLS reply after state restore";
  const reply = await createApplicationMessage({
    context,
    state: bobState,
    message: encoder.encode(replyText),
  });
  bobState = reply.newState;
  reply.consumed.forEach(zeroOutUint8Array);

  const aliceReply = await processMessage({
    context,
    state: aliceState,
    message: reply.message,
  });
  aliceState = aliceReply.newState;
  aliceReply.consumed.forEach(zeroOutUint8Array);

  assert.equal(aliceReply.kind, "applicationMessage");
  assert.equal(decoder.decode(aliceReply.message), replyText);
  assert.equal(aliceState.groupContext.epoch, bobState.groupContext.epoch);
});
