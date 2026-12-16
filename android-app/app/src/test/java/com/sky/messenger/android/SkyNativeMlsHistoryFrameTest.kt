package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CharacterCodingException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsHistoryFrameTest {
    @Test
    fun decodesValidMessageAndErasesTheInputFrame() {
        val frame = encodeSingleMessage("Привет, SKY".toByteArray(Charsets.UTF_8))

        val messages = SkyNativeMlsHistoryFrame.decodeAndErase(frame)

        assertEquals(1, messages.size)
        assertEquals("client-message-0001", messages.single().clientMessageId)
        assertEquals("123456789", messages.single().senderPublicId)
        assertEquals("Привет, SKY", messages.single().text)
        assertEquals(1_800_000_000_000L, messages.single().createdAt)
        assertErased(frame)
    }

    @Test
    fun rejectsMalformedUtf8AndErasesTheInputFrame() {
        val frame = encodeSingleMessage(byteArrayOf(0xc3.toByte(), 0x28))

        assertThrows(CharacterCodingException::class.java) {
            SkyNativeMlsHistoryFrame.decodeAndErase(frame)
        }

        assertErased(frame)
    }

    @Test
    fun rejectsTruncatedFrameAndErasesTheInputFrame() {
        val complete = encodeSingleMessage("message".toByteArray(Charsets.UTF_8))
        val truncated = complete.copyOf(complete.size - 1)

        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsHistoryFrame.decodeAndErase(truncated)
        }

        assertErased(truncated)
    }

    @Test
    fun rejectsTrailingBytesAndErasesTheInputFrame() {
        val frame = encodeSingleMessage(
            "message".toByteArray(Charsets.UTF_8),
            trailing = byteArrayOf(0x7f),
        )

        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsHistoryFrame.decodeAndErase(frame)
        }

        assertErased(frame)
    }

    @Test
    fun rejectsInvalidHeaderAndOutOfRangeMessageCount() {
        val badMagic = emptyFrame(magic = "OTHER".toByteArray(Charsets.US_ASCII))
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsHistoryFrame.decodeAndErase(badMagic)
        }
        assertErased(badMagic)

        val excessiveCount = emptyFrame(count = 501)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsHistoryFrame.decodeAndErase(excessiveCount)
        }
        assertErased(excessiveCount)
    }

    private fun encodeSingleMessage(body: ByteArray, trailing: ByteArray = byteArrayOf()): ByteArray {
        val clientId = "client-message-0001".toByteArray(Charsets.UTF_8)
        val senderId = "123456789".toByteArray(Charsets.UTF_8)
        val frame = ByteBuffer.allocate(
            9 + 4 + clientId.size + 4 + senderId.size + 8 + 4 + body.size + trailing.size,
        ).order(ByteOrder.BIG_ENDIAN)
        frame.put("SKYH1".toByteArray(Charsets.US_ASCII))
        frame.putInt(1)
        frame.putInt(clientId.size).put(clientId)
        frame.putInt(senderId.size).put(senderId)
        frame.putLong(1_800_000_000_000L)
        frame.putInt(body.size).put(body)
        frame.put(trailing)
        return frame.array()
    }

    private fun emptyFrame(
        magic: ByteArray = "SKYH1".toByteArray(Charsets.US_ASCII),
        count: Int = 0,
    ): ByteArray = ByteBuffer.allocate(9)
        .order(ByteOrder.BIG_ENDIAN)
        .put(magic)
        .putInt(count)
        .array()

    private fun assertErased(value: ByteArray) {
        assertTrue("input byte array must be zeroed", value.all { it == 0.toByte() })
    }
}
