package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CodingErrorAction

/**
 * Decoded current-epoch MLS message with its authenticated SKY device credential.
 * Every returned byte array is owned by this object and erased by close().
 */
internal class SkyNativeAuthenticatedMlsMessage(
    val credentialIdentity: ByteArray,
    val signaturePublicKey: ByteArray,
    val plaintext: ByteArray,
) : AutoCloseable {
    override fun close() {
        credentialIdentity.fill(0)
        signaturePublicKey.fill(0)
        plaintext.fill(0)
    }
}

/** Strict decoder for the native SKYA1 sender/credential frame. */
internal object SkyNativeMlsAuthenticatedMessageFrame {
    private const val MAX_IDENTITY_BYTES = 6 * 1024
    private const val SIGNATURE_PUBLIC_KEY_BYTES = 32
    private const val MAX_PLAINTEXT_BYTES = 64 * 1024

    fun decodeAndErase(frame: ByteArray): SkyNativeAuthenticatedMlsMessage {
        var identity = ByteArray(0)
        var signaturePublicKey = ByteArray(0)
        var plaintext = ByteArray(0)
        try {
            val input = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
            require(input.remaining() >= 5 + 4 + SIGNATURE_PUBLIC_KEY_BYTES + 4 + 1) {
                "mls_authenticated_sender_frame_truncated"
            }
            val magic = ByteArray(5)
            input.get(magic)
            require(magic.contentEquals("SKYA1".toByteArray(Charsets.US_ASCII))) {
                "mls_authenticated_sender_frame_invalid"
            }

            val identityLength = input.int
            require(identityLength in 1..MAX_IDENTITY_BYTES &&
                input.remaining() >= identityLength + SIGNATURE_PUBLIC_KEY_BYTES + 4) {
                "mls_authenticated_sender_identity_invalid"
            }
            identity = ByteArray(identityLength)
            input.get(identity)
            // SKY device credentials are canonical UTF-8 JSON.
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(identity))

            signaturePublicKey = ByteArray(SIGNATURE_PUBLIC_KEY_BYTES)
            input.get(signaturePublicKey)

            val plaintextLength = input.int
            require(plaintextLength in 1..MAX_PLAINTEXT_BYTES &&
                input.remaining() == plaintextLength) {
                "mls_authenticated_sender_plaintext_invalid"
            }
            plaintext = ByteArray(plaintextLength)
            input.get(plaintext)

            val result = SkyNativeAuthenticatedMlsMessage(
                identity, signaturePublicKey, plaintext,
            )
            identity = ByteArray(0)
            signaturePublicKey = ByteArray(0)
            plaintext = ByteArray(0)
            return result
        } catch (error: Exception) {
            identity.fill(0)
            signaturePublicKey.fill(0)
            plaintext.fill(0)
            throw error
        } finally {
            frame.fill(0)
        }
    }
}
