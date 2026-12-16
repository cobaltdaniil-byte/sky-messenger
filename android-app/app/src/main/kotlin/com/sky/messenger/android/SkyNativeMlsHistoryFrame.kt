package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CodingErrorAction

/**
 * Strict decoder for the native SKYH1 SQLCipher history frame. Every temporary
 * byte buffer is erased, and malformed/trailing data fails closed.
 */
internal object SkyNativeMlsHistoryFrame {
    fun decodeAndErase(frame: ByteArray): List<SkyNativeDecryptedMlsMessage> {
        try {
            val input = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
            require(input.remaining() >= 9) { "mls_history_frame_truncated" }
            val magic = ByteArray(5)
            input.get(magic)
            require(magic.contentEquals("SKYH1".toByteArray(Charsets.US_ASCII))) {
                "mls_history_frame_invalid"
            }
            val count = input.int
            require(count in 0..500) { "mls_history_count_invalid" }
            val messages = ArrayList<SkyNativeDecryptedMlsMessage>(count)
            repeat(count) {
                val clientId = readText(input, 64)
                val senderId = readText(input, 64)
                require(input.remaining() >= 12) { "mls_history_frame_truncated" }
                val createdAt = input.long
                val textLength = input.int
                require(createdAt >= 0 && textLength in 1..(64 * 1024) &&
                    input.remaining() >= textLength) { "mls_history_message_invalid" }
                val bytes = ByteArray(textLength)
                input.get(bytes)
                try {
                    val text = Charsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(bytes))
                        .toString()
                    messages += SkyNativeDecryptedMlsMessage(clientId, senderId, text, createdAt)
                } finally {
                    bytes.fill(0)
                }
            }
            require(!input.hasRemaining()) { "mls_history_frame_trailing_bytes" }
            return messages
        } finally {
            frame.fill(0)
        }
    }

    private fun readText(input: ByteBuffer, maxBytes: Int): String {
        require(input.remaining() >= 4) { "mls_history_frame_truncated" }
        val length = input.int
        require(length in 1..maxBytes && input.remaining() >= length) {
            "mls_history_field_invalid"
        }
        val bytes = ByteArray(length)
        input.get(bytes)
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
}
