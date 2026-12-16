package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsAuthenticatedMessageFrameTest {
    @Test
    fun decodesCredentialKeyAndPlaintextAndErasesInputFrame() {
        val identity = """{"version":1,"accountPublicId":"123456789"}"""
            .toByteArray(Charsets.UTF_8)
        val publicKey = ByteArray(32) { (it + 1).toByte() }
        val plaintext = "Сообщение SKY".toByteArray(Charsets.UTF_8)
        val frame = encode(identity, publicKey, plaintext)

        val decoded = SkyNativeMlsAuthenticatedMessageFrame.decodeAndErase(frame)
        decoded.use {
            assertArrayEquals(identity, it.credentialIdentity)
            assertArrayEquals(publicKey, it.signaturePublicKey)
            assertArrayEquals(plaintext, it.plaintext)
        }
        assertTrue("input frame must be erased", frame.all { it == 0.toByte() })
    }

    @Test
    fun rejectsMalformedUtf8CredentialAndErasesInput() {
        val frame = encode(byteArrayOf(0xc3.toByte(), 0x28), ByteArray(32), byteArrayOf(1))
        assertThrows(Exception::class.java) {
            SkyNativeMlsAuthenticatedMessageFrame.decodeAndErase(frame)
        }
        assertErased(frame)
    }

    @Test
    fun rejectsTruncatedAndTrailingFramesAndErasesInput() {
        val complete = encode("""{"credential":1}""".toByteArray(), ByteArray(32), byteArrayOf(7))
        val truncated = complete.copyOf(complete.size - 1)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsAuthenticatedMessageFrame.decodeAndErase(truncated)
        }
        assertErased(truncated)

        val trailing = complete + byteArrayOf(9)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsAuthenticatedMessageFrame.decodeAndErase(trailing)
        }
        assertErased(trailing)
    }

    @Test
    fun rejectsOversizedCredentialIdentityAndEmptyPlaintext() {
        val oversized = encode(ByteArray(6 * 1024 + 1) { 0x41 }, ByteArray(32), byteArrayOf(1))
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsAuthenticatedMessageFrame.decodeAndErase(oversized)
        }
        assertErased(oversized)

        val emptyPlaintext = ByteBuffer.allocate(5 + 4 + 2 + 32 + 4)
            .order(ByteOrder.BIG_ENDIAN)
            .put("SKYA1".toByteArray())
            .putInt(2)
            .put("{}".toByteArray())
            .put(ByteArray(32))
            .putInt(0)
            .array()
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsAuthenticatedMessageFrame.decodeAndErase(emptyPlaintext)
        }
        assertErased(emptyPlaintext)
    }

    private fun encode(identity: ByteArray, publicKey: ByteArray, plaintext: ByteArray): ByteArray {
        require(publicKey.size == 32)
        return ByteBuffer.allocate(5 + 4 + identity.size + publicKey.size + 4 + plaintext.size)
            .order(ByteOrder.BIG_ENDIAN)
            .put("SKYA1".toByteArray())
            .putInt(identity.size)
            .put(identity)
            .put(publicKey)
            .putInt(plaintext.size)
            .put(plaintext)
            .array()
    }

    private fun assertErased(value: ByteArray) {
        assertTrue("input frame must be erased", value.all { it == 0.toByte() })
    }
}
