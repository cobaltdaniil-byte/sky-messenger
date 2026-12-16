package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CodingErrorAction

/** Strict decoder for the SKYAQ1 local ACK-retry list. */
internal object SkyNativeMlsPendingAckIdsFrame {
    private val uuidPattern = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)

    fun decodeAndErase(frame: ByteArray): List<String> {
        try {
            val input = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
            require(input.remaining() >= 8) { "mls_pending_ack_ids_frame_truncated" }
            val magic = ByteArray(6)
            input.get(magic)
            require(magic.contentEquals("SKYAQ1".toByteArray(Charsets.US_ASCII))) {
                "mls_pending_ack_ids_frame_invalid"
            }
            val count = input.short.toInt() and 0xffff
            require(count in 0..50) { "mls_pending_ack_ids_count_invalid" }
            val ids = ArrayList<String>(count)
            repeat(count) {
                require(input.remaining() >= 2) { "mls_pending_ack_ids_frame_truncated" }
                val length = input.short.toInt() and 0xffff
                require(length == 36 && input.remaining() >= length) {
                    "mls_pending_ack_ids_item_invalid"
                }
                val bytes = ByteArray(length)
                val id = try {
                    input.get(bytes)
                    Charsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(bytes))
                        .toString()
                } finally {
                    bytes.fill(0)
                }
                require(uuidPattern.matches(id)) { "mls_pending_ack_ids_uuid_invalid" }
                ids += id
            }
            require(!input.hasRemaining()) { "mls_pending_ack_ids_trailing_bytes" }
            return ids
        } finally {
            frame.fill(0)
        }
    }
}
