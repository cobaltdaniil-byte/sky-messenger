package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsOutgoingQueueFrameTest {
    @Test
    fun decodesOpaqueCiphertextAndErasesInputFrame() {
        val cipher = byteArrayOf(1, 2, 3, 4)
        val frame = encode(cipher)

        val decoded = SkyNativeMlsOutgoingQueueFrame.decodeAndErase(frame)

        assertEquals(1, decoded.size)
        val item = decoded.single()
        assertEquals("a23e4567-e89b-42d3-a456-426614174000", item.clientMessageId)
        assertArrayEquals(cipher, item.ciphertext)
        assertErased(frame)
        item.erase()
        assertErased(item.ciphertext)
    }

    @Test
    fun acceptsEmptyQueueAndRejectsBadHeaderTruncationAndTrailingBytes() {
        val empty = ByteBuffer.allocate(9).order(ByteOrder.BIG_ENDIAN)
            .put("SKYO1".toByteArray(Charsets.US_ASCII)).putInt(0).array()
        assertTrue(SkyNativeMlsOutgoingQueueFrame.decodeAndErase(empty).isEmpty())
        assertErased(empty)

        val badMagic = encode(byteArrayOf(1)).also { it[0] = 0 }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsOutgoingQueueFrame.decodeAndErase(badMagic)
        }
        assertErased(badMagic)

        val complete = encode(byteArrayOf(1))
        val truncated = complete.copyOf(complete.size - 1)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsOutgoingQueueFrame.decodeAndErase(truncated)
        }
        assertErased(truncated)

        val trailing = complete + byteArrayOf(0x7f)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsOutgoingQueueFrame.decodeAndErase(trailing)
        }
        assertErased(trailing)
    }

    @Test
    fun rejectsInvalidClientMessageId() {
        val invalid = encode(byteArrayOf(2), clientMessageId = "x".repeat(36))
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsOutgoingQueueFrame.decodeAndErase(invalid)
        }
        assertErased(invalid)
    }

    private fun encode(
        ciphertext: ByteArray,
        clientMessageId: String = "a23e4567-e89b-42d3-a456-426614174000",
    ): ByteArray {
        val client = clientMessageId.toByteArray(Charsets.US_ASCII)
        val size = 9 + 4 + client.size + 4 + ciphertext.size
        return ByteBuffer.allocate(size).order(ByteOrder.BIG_ENDIAN).apply {
            put("SKYO1".toByteArray(Charsets.US_ASCII))
            putInt(1)
            putInt(client.size).put(client)
            putInt(ciphertext.size).put(ciphertext)
        }.array()
    }

    private fun assertErased(value: ByteArray) {
        assertTrue("sensitive byte array must be zeroed", value.all { it == 0.toByte() })
    }
}
