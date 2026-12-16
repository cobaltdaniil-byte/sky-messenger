package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.Base64

/** Strict parser for the canonical SKY BasicCredential identity. */
internal object SkyNativeMlsSenderCredentialIdentity {
    private val identityPattern = Regex(
        """^\{"version":1,"accountPublicId":"(1|[0-9]{9})","deviceId":"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})","signingKeyFingerprint":"([A-Za-z0-9_-]{43})"}$""",
    )

    fun accountPublicId(identity: ByteArray, signaturePublicKey: ByteArray): String {
        require(identity.isNotEmpty() && identity.size <= 6 * 1024) {
            "mls_sender_credential_identity_invalid"
        }
        require(signaturePublicKey.size == 32) { "mls_sender_credential_public_key_invalid" }
        val text = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(identity))
            .toString()
        val match = identityPattern.matchEntire(text)
            ?: throw IllegalArgumentException("mls_sender_credential_identity_invalid")
        val expectedFingerprint = match.groupValues[3]
        val digest = MessageDigest.getInstance("SHA-256").digest(signaturePublicKey)
        val actualFingerprint = try {
            Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        } finally {
            digest.fill(0)
        }
        require(MessageDigest.isEqual(
            expectedFingerprint.toByteArray(Charsets.US_ASCII),
            actualFingerprint.toByteArray(Charsets.US_ASCII),
        )) { "mls_sender_credential_fingerprint_mismatch" }
        return match.groupValues[1]
    }
}
