import test from "node:test";
import assert from "node:assert/strict";
import {
  getCiphersuiteImpl,
  generateSignatureKeyPair,
  generateKeyPackage,
  processKeyPackage,
  createCommit,
  createGroup,
  defaultCredentialTypes,
  protocolVersions,
  wireformats,
} from "ts-mls";
import { createDeviceKeyPackage } from "../.test-build/src/client/mls-key-package.js";
import { createMlsTransportApi } from "../.test-build/src/client/mls-transport-api.js";
import { deviceRequestProofPayload } from "../.test-build/src/device-identity.js";
import { encodeMlsWireMessage } from "../.test-build/src/client/mls-wire.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const deviceId = "123e4567-e89b-42d3-a456-426614174001";
const packageId = "123e4567-e89b-42d3-a456-426614174002";
const conversationId = "123e4567-e89b-42d3-a456-426614174003";
const deliveryId = "123e4567-e89b-42d3-a456-426614174004";

async function makeSession() {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
  const fingerprint = Buffer.from(digest).toString("base64url");
  return {
    session: {
      accountPublicId: "123456789",
      deviceId,
      fingerprint,
      cipherSuite,
      signatureKeyPair,
      dispose() {
        signatureKeyPair.signKey.fill(0);
      },
    },
    publicKey: Buffer.from(signatureKeyPair.publicKey).toString("base64url"),
  };
}

async function digest(bytes) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("base64url");
}

function packageAttestationPayload(ownerPublicId, device, id, hash) {
  return encoder.encode([
    "SKY-MLS-KEYPACKAGE-ATTESTATION-v1",
    ownerPublicId,
    device,
    id,
    hash,
  ].join("\n"));
}

test("browser MLS transport reads the current device KeyPackage pool count", async () => {
  const { session } = await makeSession();
  try {
    const api = createMlsTransportApi(async (url, init) => {
      assert.equal(url, "/api/v1/mls/key-packages");
      assert.equal(init.method, "GET");
      assert.equal(init.credentials, "same-origin");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Accept"), "application/json");
      assert.equal(headers.get("X-SKY-Device-ID"), deviceId);
      return new Response(JSON.stringify({ availableCount: 6 }), {
        headers: { "Content-Type": "application/json" },
      });
    });
    assert.equal(await api.getAvailableKeyPackageCount(session), 6);
  } finally {
    session.dispose();
  }
});

test("browser MLS transport signs a KeyPackage publication with the registered device key", async () => {
  const { session, publicKey } = await makeSession();
  try {
    const generated = await createDeviceKeyPackage(session);
    let captured;
    const api = createMlsTransportApi(async (url, init) => {
      assert.equal(url, "/api/v1/mls/key-packages");
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "same-origin");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Content-Type"), "application/octet-stream");
      assert.equal(headers.get("X-SKY-Package-ID"), packageId);
      assert.equal(headers.get("X-SKY-Device-ID"), deviceId);

      const bytes = new Uint8Array(init.body);
      const hash = await digest(bytes);
      assert.deepEqual(bytes, encodeMlsWireMessage({
        version: protocolVersions.mls10,
        wireformat: wireformats.mls_key_package,
        keyPackage: generated.publicPackage,
      }));

      const signature = Buffer.from(headers.get("X-SKY-Attestation"), "base64url");
      const imported = await crypto.subtle.importKey(
        "raw",
        session.signatureKeyPair.publicKey,
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      const valid = await crypto.subtle.verify(
        { name: "Ed25519" },
        imported,
        signature,
        packageAttestationPayload(session.accountPublicId, deviceId, packageId, hash),
      );
      assert.equal(valid, true);
      captured = { bytes, hash };
      return new Response(JSON.stringify({
        ok: true,
        packageId,
        digest: hash,
        createdAt: 100,
        expiresAt: 200,
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    });

    const published = await api.publishKeyPackage(packageId, session, generated.publicPackage);
    assert.deepEqual(published, {
      packageId,
      digest: captured.hash,
      createdAt: 100,
      expiresAt: 200,
    });
  } finally {
    session.dispose();
  }
});

test("browser MLS transport verifies claimed KeyPackage digest, credential and device signing key", async () => {
  const { session, publicKey } = await makeSession();
  try {
    const generated = await createDeviceKeyPackage(session);
    const bytes = encodeMlsWireMessage({
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: generated.publicPackage,
    });
    const hash = await digest(bytes);
    const api = createMlsTransportApi(async (url, init) => {
      assert.equal(url, `/api/v1/conversations/${conversationId}/mls/key-packages/${packageId}/claim`);
      assert.equal(init.method, "POST");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-SKY-Device-ID"), deviceId);
      assert.ok(headers.get("X-SKY-Device-Signature"));
      assert.ok(headers.get("X-SKY-Device-Nonce"));
      return new Response(JSON.stringify({
        keyPackage: {
          packageId,
          ownerPublicId: session.accountPublicId,
          deviceId,
          signingKeyFingerprint: session.fingerprint,
          signingPublicKey: publicKey,
          digest: hash,
          payload: Buffer.from(bytes).toString("base64url"),
          createdAt: 100,
          expiresAt: 200,
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }, session);

    const claimed = await api.claimKeyPackage(conversationId, packageId);
    assert.equal(claimed.packageId, packageId);
    assert.deepEqual(claimed.publicPackage, generated.publicPackage);
  } finally {
    session.dispose();
  }
});

test("browser MLS transport rejects a claimed KeyPackage with a mismatched digest", async () => {
  const { session, publicKey } = await makeSession();
  try {
    const generated = await createDeviceKeyPackage(session);
    const bytes = encodeMlsWireMessage({
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: generated.publicPackage,
    });
    const api = createMlsTransportApi(async (_url, init) => {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-SKY-Device-ID"), deviceId);
      assert.ok(headers.get("X-SKY-Device-Signature"));
      return new Response(JSON.stringify({
      keyPackage: {
        packageId,
        ownerPublicId: session.accountPublicId,
        deviceId,
        signingKeyFingerprint: session.fingerprint,
        signingPublicKey: publicKey,
        digest: "A".repeat(43),
        payload: Buffer.from(bytes).toString("base64url"),
        createdAt: 100,
        expiresAt: 200,
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    }, session);

    await assert.rejects(() => api.claimKeyPackage(conversationId, packageId), /digest mismatch/u);
  } finally {
    session.dispose();
  }
});

test("browser MLS transport targets Welcome delivery to one public account ID", async () => {
  const { session } = await makeSession();
  try {
    const generated = await createDeviceKeyPackage(session);
    const context = {
      cipherSuite: session.cipherSuite,
      authService: {
        batchSize: 32,
        async validateCredentialBatch() { return { kind: "ok" }; },
      },
    };
    const state = await createGroup({
      context,
      groupId: encoder.encode("sky-welcome-recipient-test"),
      keyPackage: generated.publicPackage,
      privateKeyPackage: generated.privatePackage,
    });
    const joiningPackage = await generateKeyPackage({
      credential: {
        credentialType: defaultCredentialTypes.basic,
        identity: encoder.encode("joining-device-credential"),
      },
      cipherSuite: session.cipherSuite,
    });
    const proposal = await processKeyPackage({
      context,
      state,
      keyPackage: joiningPackage.publicPackage,
    });
    const commit = await createCommit({
      context,
      state,
      extraProposals: [proposal],
    });
    assert.ok(commit.welcome, "adding a member must produce a Welcome");
    const welcomeBytes = encodeMlsWireMessage(commit.welcome);
    for (const item of commit.consumed) item.fill(0);
    generated.privatePackage.initPrivateKey.fill(0);
    generated.privatePackage.hpkePrivateKey.fill(0);
    joiningPackage.privatePackage.initPrivateKey.fill(0);
    joiningPackage.privatePackage.hpkePrivateKey.fill(0);

    const calls = [];
    const api = createMlsTransportApi(async (url, init) => {
      calls.push({ url, init });
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-SKY-MLS-Type"), "welcome");
      assert.equal(headers.get("X-SKY-Recipient-ID"), "987654321");
      assert.equal(headers.get("X-SKY-KeyPackage-ID"), packageId);
      assert.equal(init.credentials, "same-origin");
      assert.deepEqual(new Uint8Array(init.body), welcomeBytes);
      return new Response(JSON.stringify({
        ok: true,
        deliveryId,
        digest: await digest(welcomeBytes),
        createdAt: 100,
        duplicate: false,
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    }, session);

    await assert.rejects(
      () => api.sendDelivery(conversationId, "welcome", welcomeBytes, "welcome-client-message-0001"),
      /requires a valid recipient/u,
    );
    await assert.rejects(
      () => api.sendDelivery(conversationId, "welcome", welcomeBytes, "welcome-client-message-0004", "987654321"),
      /requires the claimed KeyPackage ID/u,
    );
    await assert.rejects(
      () => api.sendDelivery(conversationId, "application", welcomeBytes, "welcome-client-message-0002", "987654321"),
      /supported only for Welcome/u,
    );

    const result = await api.sendDelivery(
      conversationId,
      "welcome",
      welcomeBytes,
      "welcome-client-message-0003",
      "987654321",
      packageId,
    );
    assert.equal(result.deliveryId, deliveryId);

    const commitBytes = encodeMlsWireMessage(commit.commit);
    const commitCalls = [];
    const commitApi = createMlsTransportApi(async (url, init) => {
      commitCalls.push({ url, init });
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-SKY-MLS-Type"), "commit");
      assert.equal(headers.get("X-SKY-Recipient-ID"), null);
      assert.equal(headers.get("X-SKY-KeyPackage-ID"), packageId);
      assert.equal(headers.get("X-SKY-Exclude-Recipient-ID"), "987654321");
      assert.deepEqual(new Uint8Array(init.body), commitBytes);
      return new Response(JSON.stringify({
        ok: true, deliveryId, digest: await digest(commitBytes), createdAt: 101, duplicate: false,
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    }, session);
    const commitSent = await commitApi.sendDelivery(
      conversationId, "commit", commitBytes, "commit-exclusion-client-0001",
      undefined, packageId, "987654321",
    );
    assert.equal(commitSent.deliveryId, deliveryId);
    assert.equal(commitCalls.length, 1);

    const revokedDeviceId = "623e4567-e89b-42d3-a456-426614174006";
    const claimPath = `/api/v1/conversations/${conversationId}/mls/device-revocations/${revokedDeviceId}/claim`;
    const emptyDigest = await digest(new Uint8Array(0));
    const verifyDeviceProof = async (url, init, requestBinding) => {
      const headers = new Headers(init.headers);
      const timestamp = headers.get("X-SKY-Device-Timestamp");
      const nonce = headers.get("X-SKY-Device-Nonce");
      const bodyBytes = init.body === undefined ? new Uint8Array(0) : new Uint8Array(init.body);
      const proof = deviceRequestProofPayload(
        session.accountPublicId, session.deviceId, init.method, url, timestamp, nonce,
        await digest(bodyBytes), requestBinding,
      );
      const publicKey = await crypto.subtle.importKey(
        "raw", session.signatureKeyPair.publicKey, { name: "Ed25519" }, false, ["verify"],
      );
      const valid = await crypto.subtle.verify(
        { name: "Ed25519" }, publicKey,
        Buffer.from(headers.get("X-SKY-Device-Signature"), "base64url"), proof,
      );
      proof.fill(0);
      assert.equal(valid, true, "device signature must cover the MLS revocation metadata");
      assert.equal(headers.get("X-SKY-Device-ID"), session.deviceId);
    };
    const coordinationCalls = [];
    const coordinationApi = createMlsTransportApi(async (url, init) => {
      coordinationCalls.push({ url, init });
      if (url === claimPath) {
        assert.equal(init.method, "POST");
        assert.equal(init.credentials, "same-origin");
        assert.equal(init.body, undefined);
        const headers = new Headers(init.headers);
        assert.equal(headers.get("Content-Type"), null);
        await verifyDeviceProof(url, init, "");
        return new Response(JSON.stringify({
          status: "claimed", claimGeneration: 1,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      assert.equal(url, `/api/v1/conversations/${conversationId}/mls/deliveries`);
      assert.equal(init.method, "POST");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-SKY-MLS-Type"), "commit");
      assert.equal(headers.get("X-SKY-MLS-Revocation-Target-ID"), revokedDeviceId);
      assert.equal(headers.get("X-SKY-Recipient-ID"), null);
      assert.equal(headers.get("X-SKY-KeyPackage-ID"), null);
      assert.equal(headers.get("X-SKY-Exclude-Recipient-ID"), null);
      const binding = [
        "commit", "device-revocation-commit-client-0001", "", "", "", revokedDeviceId, "",
      ].join("\n");
      await verifyDeviceProof(url, init, binding);
      assert.deepEqual(new Uint8Array(init.body), commitBytes);
      return new Response(JSON.stringify({
        ok: true, deliveryId, digest: await digest(commitBytes), createdAt: 102, duplicate: false,
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    }, session);
    const claimResult = await coordinationApi.claimDeviceRevocation(conversationId, revokedDeviceId);
    assert.deepEqual(claimResult, { status: "claimed", claimGeneration: 1 });
    const coordinatedSend = await coordinationApi.sendDelivery(
      conversationId, "commit", commitBytes, "device-revocation-commit-client-0001",
      undefined, undefined, undefined, revokedDeviceId,
    );
    assert.equal(coordinatedSend.deliveryId, deliveryId);
    assert.equal(coordinationCalls.length, 2);
    await assert.rejects(
      () => coordinationApi.sendDelivery(
        conversationId, "application", commitBytes, "device-revocation-invalid-client-0001",
        undefined, undefined, undefined, revokedDeviceId,
      ),
      /requires a broadcast Commit/u,
    );
    await assert.rejects(
      () => commitApi.sendDelivery(
        conversationId, "commit", commitBytes, "commit-exclusion-client-0002",
        undefined, undefined, "987654321",
      ),
      /requires one recipient SKY ID and its claimed KeyPackage ID/u,
    );
    await assert.rejects(
      () => commitApi.sendDelivery(
        conversationId, "application", commitBytes, "commit-exclusion-client-0003",
        undefined, packageId, "987654321",
      ),
      /supported only for Welcome or Commit/u,
    );

    let welcomePollUrl = "";
    const welcomePollApi = createMlsTransportApi(async (url, init) => {
      welcomePollUrl = url;
      assert.equal(init.method, "GET");
      assert.equal(init.credentials, "same-origin");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Accept"), "application/json");
      assert.equal(headers.get("X-SKY-Device-ID"), deviceId);
      assert.ok(headers.get("X-SKY-Device-Signature"));
      return new Response(JSON.stringify({
        deliveries: [{
          deliveryId,
          clientMessageId: "welcome-client-message-0003",
          type: "welcome",
          senderPublicId: "123456789",
          keyPackageId: packageId,
          digest: await digest(welcomeBytes),
          payload: Buffer.from(welcomeBytes).toString("base64url"),
          createdAt: 100,
          expiresAt: 200,
        }],
        nextCursor: null,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }, session);
    const welcomePoll = await welcomePollApi.pollDeliveries(conversationId, undefined, 25, "welcome");
    assert.equal(welcomePollUrl,
      `/api/v1/conversations/${conversationId}/mls/deliveries?limit=25&type=welcome`);
    assert.equal(welcomePoll.deliveries[0].keyPackageId, packageId);
    assert.equal(welcomePoll.deliveries[0].type, "welcome");
    await assert.rejects(
      () => welcomePollApi.pollDeliveries(conversationId, undefined, 25, "not-a-packet-type"),
      /Invalid MLS delivery packet type filter/u,
    );

    const missingKeyPackageApi = createMlsTransportApi(async () => new Response(JSON.stringify({
      deliveries: [{
        deliveryId,
        clientMessageId: "welcome-client-message-0003",
        type: "welcome",
        senderPublicId: "123456789",
        digest: await digest(welcomeBytes),
        payload: Buffer.from(welcomeBytes).toString("base64url"),
        createdAt: 100,
        expiresAt: 200,
      }],
      nextCursor: null,
    }), { status: 200, headers: { "Content-Type": "application/json" } }), session);
    await assert.rejects(() => missingKeyPackageApi.pollDeliveries(conversationId), /delivery item is malformed/u);
    assert.equal(calls.length, 1);
  } finally {
    session.dispose();
  }
});

test("browser MLS transport sends, polls and acknowledges opaque serialized MLS bytes", async () => {
  const { session } = await makeSession();
  try {
    const generated = await createDeviceKeyPackage(session);
    const context = {
      cipherSuite: session.cipherSuite,
      authService: {
        batchSize: 32,
        async validateCredentialBatch() { return { kind: "ok" }; },
      },
    };
    const group = await (await import("ts-mls")).createGroup({
      context,
      groupId: encoder.encode("sky-client-transport-test"),
      keyPackage: generated.publicPackage,
      privateKeyPackage: generated.privatePackage,
    });
    const outgoing = await (await import("ts-mls")).createApplicationMessage({
      context,
      state: group,
      message: encoder.encode("opaque transport test"),
    });
    const bytes = encodeMlsWireMessage(outgoing.message);
    for (const item of outgoing.consumed) item.fill(0);
    generated.privatePackage.initPrivateKey.fill(0);
    generated.privatePackage.hpkePrivateKey.fill(0);
    const hash = await digest(bytes);
    const calls = [];
    const api = createMlsTransportApi(async (url, init) => {
      calls.push({ url, init });
      if (init.method === "POST" && url.endsWith("/mls/deliveries")) {
        assert.equal(init.credentials, "same-origin");
        assert.deepEqual(new Uint8Array(init.body), bytes);
        return new Response(JSON.stringify({
          ok: true,
          deliveryId,
          digest: hash,
          createdAt: 100,
          duplicate: false,
        }), { status: 201, headers: { "Content-Type": "application/json" } });
      }
      if (init.method === "GET" && url.includes("/mls/deliveries?")) {
        return new Response(JSON.stringify({
          deliveries: [{
            deliveryId,
            clientMessageId: "client-message-id-0001",
            type: "application",
            senderPublicId: "123456789",
            keyPackageId: null,
            digest: hash,
            payload: Buffer.from(bytes).toString("base64url"),
            createdAt: 100,
            expiresAt: 200,
          }],
          nextCursor: `100:${deliveryId}`,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (init.method === "POST" && url.endsWith(`/mls/deliveries/${deliveryId}/ack`)) {
        return new Response(JSON.stringify({ ok: true, deliveredAt: 150 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("Unexpected fake transport request");
    }, session);

    const sent = await api.sendDelivery(
      conversationId,
      "application",
      bytes,
      "client-message-id-0001",
    );
    assert.equal(sent.deliveryId, deliveryId);
    assert.equal(sent.digest, hash);

    await assert.rejects(
      () => api.sendDelivery(conversationId, "welcome", bytes, "client-message-id-0002", "987654321", packageId),
      /does not match the serialized wire format/u,
    );

    const polled = await api.pollDeliveries(conversationId);
    assert.equal(polled.deliveries.length, 1);
    assert.equal(polled.deliveries[0].message.wireformat, wireformats.mls_private_message);
    assert.deepEqual(polled.deliveries[0].bytes, bytes);
    assert.equal(polled.nextCursor, `100:${deliveryId}`);

    await api.acknowledgeDelivery(conversationId, deliveryId);
    assert.equal(calls.length, 3);
  } finally {
    session.dispose();
  }
});

test("browser MLS transport signs exact group invitation finalization metadata", async () => {
  const { session } = await makeSession();
  const operation = {
    keyPackageId: packageId,
    commitClientMessageId: "commit-invitation-client-0001",
    welcomeClientMessageId: "welcome-invitation-client-0001",
  };
  try {
    let captured;
    const api = createMlsTransportApi(async (url, init) => {
      captured = { url, init };
      assert.equal(url,
        `/api/v1/conversations/${conversationId}/mls/group-invitations/finalize`);
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Content-Type"), "application/json");
      assert.equal(headers.get("X-SKY-Device-ID"), session.deviceId);
      assert.deepEqual(JSON.parse(init.body), operation);
      return new Response(JSON.stringify({
        ok: true,
        group: true,
        finalized: true,
        duplicate: false,
        targetDeviceId: "223e4567-e89b-42d3-a456-426614174005",
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    }, session);

    const result = await api.finalizeGroupInvitation(conversationId, operation);
    assert.deepEqual(result, {
      group: true,
      finalized: true,
      duplicate: false,
      targetDeviceId: "223e4567-e89b-42d3-a456-426614174005",
    });

    const headers = new Headers(captured.init.headers);
    const timestamp = headers.get("X-SKY-Device-Timestamp");
    const nonce = headers.get("X-SKY-Device-Nonce");
    const bodyBytes = encoder.encode(captured.init.body);
    const proof = deviceRequestProofPayload(
      session.accountPublicId,
      session.deviceId,
      "POST",
      captured.url,
      timestamp,
      nonce,
      await digest(bodyBytes),
    );
    const publicKey = await crypto.subtle.importKey(
      "raw",
      session.signatureKeyPair.publicKey,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      Buffer.from(headers.get("X-SKY-Device-Signature"), "base64url"),
      proof,
    );
    proof.fill(0);
    bodyBytes.fill(0);
    assert.equal(valid, true, "the finalization signature must bind the exact JSON request body");
    await assert.rejects(
      () => api.finalizeGroupInvitation("invalid-conversation", operation),
      /Invalid MLS conversation ID/u,
    );
  } finally {
    session.dispose();
  }
});


test("browser MLS transport preserves HTTP status and server error code", async () => {
  const { session } = await makeSession();
  try {
    const generated = await createDeviceKeyPackage(session);
    const api = createMlsTransportApi(async () => new Response(
      JSON.stringify({ error: "rate_limited" }),
      { status: 429, headers: { "Content-Type": "application/json" } },
    ));
    await assert.rejects(
      () => api.publishKeyPackage(packageId, session, generated.publicPackage),
      /mls_http_429_rate_limited/u,
    );
  } finally {
    session.dispose();
  }
});

test("browser MLS transport reports non-JSON HTTP failures with their status", async () => {
  const api = createMlsTransportApi(async () => new Response(
    "<html>temporarily unavailable</html>",
    { status: 503, headers: { "Content-Type": "text/html" } },
  ));
  await assert.rejects(
    () => api.listKeyPackages(conversationId),
    /mls_http_503_non_json_response/u,
  );
});
