package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CodingErrorAction

internal class SkyNativeMlsPendingValidation(
    val conversationId: String,
    val deliveryId: String,
    val clientMessageId: String,
    val messageDigest: String,
    val credentialIdentity: ByteArray,
    val signaturePublicKey: ByteArray,
    val createdAt: Long,
    val plaintext: ByteArray,
    val state: Int,
    val failureCode: String?,
) : AutoCloseable {
    override fun close() {
        credentialIdentity.fill(0)
        signaturePublicKey.fill(0)
        plaintext.fill(0)
    }
}

/** Strict decoder for one SKYP1 SQLCipher pending-validation record. */
internal object SkyNativeMlsPendingValidationFrame {
    private const val PUBLIC_KEY_BYTES = 32
    private const val MAX_IDENTITY_BYTES = 6 * 1024
    private const val MAX_PLAINTEXT_BYTES = 64 * 1024
    private val uuidPattern = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
    private val digestPattern = Regex("^[A-Za-z0-9_-]{43}$")
    private val failurePattern = Regex("^[a-z0-9_]{1,64}$")

    fun decodeAndErase(frame: ByteArray, conversationId: String): SkyNativeMlsPendingValidation? {
        var identity = ByteArray(0)
        var publicKey = ByteArray(0)
        var plaintext = ByteArray(0)
        try {
            require(uuidPattern.matches(conversationId)) { "mls_pending_validation_conversation_invalid" }
            if (frame.isEmpty()) return null
            val input = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
            require(input.remaining() >= 5 + 2 + 2 + 2 + 8 + 1 + 2 + 4 + PUBLIC_KEY_BYTES + 4) {
                "mls_pending_validation_frame_truncated"
            }
            val magic = ByteArray(5)
            input.get(magic)
            require(magic.contentEquals("SKYP1".toByteArray(Charsets.US_ASCII))) {
                "mls_pending_validation_frame_invalid"
            }
            val deliveryId = readText16(input, 36)
            val clientMessageId = readText16(input, 36)
            val messageDigest = readText16(input, 43)
            require(uuidPattern.matches(deliveryId) && uuidPattern.matches(clientMessageId)) {
                "mls_pending_validation_ids_invalid"
            }
            require(digestPattern.matches(messageDigest)) { "mls_pending_validation_digest_invalid" }
            require(input.remaining() >= 8 + 1 + 2 + 4 + PUBLIC_KEY_BYTES + 4) {
                "mls_pending_validation_frame_truncated"
            }
            val createdAt = input.long
            require(createdAt > 0) { "mls_pending_validation_created_at_invalid" }
            val state = input.get().toInt() and 0xff
            require(state in 0..2) { "mls_pending_validation_state_invalid" }
            val failureCode = readText16(input, 64, allowEmpty = true).ifEmpty { null }
            require(failureCode == null || failurePattern.matches(failureCode)) {
                "mls_pending_validation_failure_code_invalid"
            }
            require((state == 2) == (failureCode != null)) {
                "mls_pending_validation_failure_state_invalid"
            }
            val identityLength = readLength32(input, 1, MAX_IDENTITY_BYTES)
            require(input.remaining() >= identityLength + PUBLIC_KEY_BYTES + 4) {
                "mls_pending_validation_identity_truncated"
            }
            identity = ByteArray(identityLength)
            input.get(identity)
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(identity))
            publicKey = ByteArray(PUBLIC_KEY_BYTES)
            input.get(publicKey)
            val plaintextLength = readLength32(input, 1, MAX_PLAINTEXT_BYTES)
            require(input.remaining() == plaintextLength) {
                "mls_pending_validation_plaintext_length_invalid"
            }
            plaintext = ByteArray(plaintextLength)
            input.get(plaintext)
            val result = SkyNativeMlsPendingValidation(
                conversationId, deliveryId, clientMessageId, messageDigest,
                identity, publicKey, createdAt, plaintext, state, failureCode,
            )
            identity = ByteArray(0)
            publicKey = ByteArray(0)
            plaintext = ByteArray(0)
            return result
        } catch (error: Exception) {
            identity.fill(0)
            publicKey.fill(0)
            plaintext.fill(0)
            throw error
        } finally {
            frame.fill(0)
        }
    }

    private fun readText16(input: ByteBuffer, maxBytes: Int, allowEmpty: Boolean = false): String {
        require(input.remaining() >= 2) { "mls_pending_validation_frame_truncated" }
        val length = input.short.toInt() and 0xffff
        require((allowEmpty && length == 0) || length in 1..maxBytes) {
            "mls_pending_validation_frame_string_invalid"
        }
        require(input.remaining() >= length) { "mls_pending_validation_frame_truncated" }
        val value = ByteArray(length)
        return try {
            input.get(value)
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(value))
                .toString()
        } finally {
            value.fill(0)
        }
    }

    private fun readLength32(input: ByteBuffer, min: Int, max: Int): Int {
        require(input.remaining() >= 4) { "mls_pending_validation_frame_truncated" }
        val length = input.int
        require(length in min..max) { "mls_pending_validation_frame_length_invalid" }
        return length
    }
}
