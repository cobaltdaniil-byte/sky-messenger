package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsPendingAckIdsFrameTest {
    @Test
    fun decodesDeliveryIdsAndErasesInputFrame() {
        val ids = listOf(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
        )
        val frame = encode(ids)
        assertEquals(ids, SkyNativeMlsPendingAckIdsFrame.decodeAndErase(frame))
        assertErased(frame)
    }

    @Test
    fun decodesAnEmptyAckRetryList() {
        val frame = encode(emptyList())
        assertTrue(SkyNativeMlsPendingAckIdsFrame.decodeAndErase(frame).isEmpty())
        assertErased(frame)
    }

    @Test
    fun rejectsInvalidHeaderTruncationTrailingBytesAndInvalidUuid() {
        val valid = encode(listOf("523e4567-e89b-42d3-a456-426614174000"))
        val badMagic = valid.copyOf().also { it[0] = 0 }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingAckIdsFrame.decodeAndErase(badMagic)
        }
        assertErased(badMagic)

        val truncated = valid.copyOf(valid.size - 1)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingAckIdsFrame.decodeAndErase(truncated)
        }
        assertErased(truncated)

        val trailing = valid + byteArrayOf(1)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingAckIdsFrame.decodeAndErase(trailing)
        }
        assertErased(trailing)

        val invalidId = encode(listOf("x".repeat(36)))
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingAckIdsFrame.decodeAndErase(invalidId)
        }
        assertErased(invalidId)
    }

    private fun encode(ids: List<String>): ByteArray {
        val size = 8 + ids.sumOf { 2 + it.toByteArray().size }
        val buffer = ByteBuffer.allocate(size).order(ByteOrder.BIG_ENDIAN)
        buffer.put("SKYAQ1".toByteArray())
        buffer.putShort(ids.size.toShort())
        ids.forEach { id ->
            val bytes = id.toByteArray()
            buffer.putShort(bytes.size.toShort())
            buffer.put(bytes)
        }
        return buffer.array()
    }

    private fun assertErased(frame: ByteArray) {
        assertTrue(frame.all { it == 0.toByte() })
    }
}
