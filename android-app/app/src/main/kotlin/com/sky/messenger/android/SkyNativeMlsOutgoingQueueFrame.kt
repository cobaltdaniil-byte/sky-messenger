package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CodingErrorAction

internal data class SkyNativeMlsPendingOutgoingMessage(
    val clientMessageId: String,
    val ciphertext: ByteArray,
) {
    fun erase() {
        ciphertext.fill(0)
    }
}

/** Strict decoder for the native SKYO1 retry frame; plaintext never leaves SQLCipher. */
internal object SkyNativeMlsOutgoingQueueFrame {
    private val uuidPattern = Regex(
        "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        RegexOption.IGNORE_CASE,
    )

    fun decodeAndErase(frame: ByteArray): List<SkyNativeMlsPendingOutgoingMessage> {
        val messages = ArrayList<SkyNativeMlsPendingOutgoingMessage>()
        try {
            val input = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
            require(input.remaining() >= 9) { "mls_outgoing_queue_frame_truncated" }
            val magic = ByteArray(5)
            input.get(magic)
            require(magic.contentEquals("SKYO1".toByteArray(Charsets.US_ASCII))) {
                "mls_outgoing_queue_frame_invalid"
            }
            val count = input.int
            require(count in 0..50) { "mls_outgoing_queue_count_invalid" }
            repeat(count) {
                val clientId = readText(input, 36)
                require(uuidPattern.matches(clientId)) { "mls_outgoing_queue_uuid_invalid" }
                val ciphertext = readBytes(input, 256 * 1024, "mls_outgoing_queue_ciphertext_invalid")
                messages += SkyNativeMlsPendingOutgoingMessage(clientId, ciphertext)
            }
            require(!input.hasRemaining()) { "mls_outgoing_queue_frame_trailing_bytes" }
            return messages
        } catch (error: Exception) {
            messages.forEach { it.erase() }
            throw error
        } finally {
            frame.fill(0)
        }
    }

    private fun readText(input: ByteBuffer, maxBytes: Int): String {
        val bytes = readBytes(input, maxBytes, "mls_outgoing_queue_text_invalid")
        return try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString()
        } finally {
            bytes.fill(0)
        }
    }

    private fun readBytes(input: ByteBuffer, maxBytes: Int, error: String): ByteArray {
        require(input.remaining() >= 4) { "mls_outgoing_queue_frame_truncated" }
        val length = input.int
        require(length in 1..maxBytes && input.remaining() >= length) { error }
        val bytes = ByteArray(length)
        input.get(bytes)
        return bytes
    }
}
