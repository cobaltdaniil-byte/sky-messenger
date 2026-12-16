package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsPendingValidationFrameTest {
    @Test
    fun decodesPendingRecordAndErasesInputAndOwnedSecretsOnClose() {
        val identity = """{"version":1,"accountPublicId":"123456789"}""".toByteArray()
        val key = ByteArray(32) { (it + 1).toByte() }
        val plaintext = "Pending SKY message".toByteArray()
        val frame = encode(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
            "A".repeat(43), 1_800_000_000_000L, 0, null,
            identity, key, plaintext,
        )

        val decoded = SkyNativeMlsPendingValidationFrame.decodeAndErase(
            frame, "723e4567-e89b-42d3-a456-426614174000",
        )!!
        assertEquals(0, decoded.state)
        assertEquals("523e4567-e89b-42d3-a456-426614174000", decoded.deliveryId)
        assertEquals("623e4567-e89b-42d3-a456-426614174000", decoded.clientMessageId)
        assertEquals("A".repeat(43), decoded.messageDigest)
        assertArrayEquals(identity, decoded.credentialIdentity)
        assertArrayEquals(key, decoded.signaturePublicKey)
        assertArrayEquals(plaintext, decoded.plaintext)
        assertTrue(frame.all { it == 0.toByte() })
        decoded.close()
        assertTrue(decoded.credentialIdentity.all { it == 0.toByte() })
        assertTrue(decoded.signaturePublicKey.all { it == 0.toByte() })
        assertTrue(decoded.plaintext.all { it == 0.toByte() })
    }

    @Test
    fun decodesRejectedStateOnlyWithFailureCode() {
        val frame = encode(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
            "A".repeat(43), 1_800_000_000_000L, 2, "credential_rejected",
            """{"version":1}""".toByteArray(), ByteArray(32), byteArrayOf(1),
        )
        val decoded = SkyNativeMlsPendingValidationFrame.decodeAndErase(
            frame, "723e4567-e89b-42d3-a456-426614174000",
        )!!
        assertEquals(2, decoded.state)
        assertEquals("credential_rejected", decoded.failureCode)
        decoded.close()
    }

    @Test
    fun returnsNullForMissingRecordAndErasesEmptyFrame() {
        val frame = byteArrayOf()
        assertNull(SkyNativeMlsPendingValidationFrame.decodeAndErase(
            frame, "723e4567-e89b-42d3-a456-426614174000",
        ))
        assertTrue(frame.isEmpty())
    }

    @Test
    fun rejectsNonCanonicalFailureCodesAndErasesInputFrame() {
        val frame = encode(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
            "A".repeat(43), 1_800_000_000_000L, 2, "credential rejected",
            "{}".toByteArray(), ByteArray(32), byteArrayOf(1),
        )
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingValidationFrame.decodeAndErase(
                frame, "723e4567-e89b-42d3-a456-426614174000",
            )
        }
        assertErased(frame)
    }

    @Test
    fun rejectsInvalidUtf8TruncatedTrailingAndInconsistentStateFrames() {
        val badUtf8 = encode(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
            "A".repeat(43), 1_800_000_000_000L, 0, null,
            byteArrayOf(0xc3.toByte(), 0x28), ByteArray(32), byteArrayOf(1),
        )
        assertThrows(Exception::class.java) {
            SkyNativeMlsPendingValidationFrame.decodeAndErase(badUtf8, "723e4567-e89b-42d3-a456-426614174000")
        }
        assertErased(badUtf8)

        val valid = encode(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
            "A".repeat(43), 1_800_000_000_000L, 0, null,
            "{}".toByteArray(), ByteArray(32), byteArrayOf(1),
        )
        val truncated = valid.copyOf(valid.size - 1)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingValidationFrame.decodeAndErase(truncated, "723e4567-e89b-42d3-a456-426614174000")
        }
        assertErased(truncated)

        val trailing = valid + byteArrayOf(9)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingValidationFrame.decodeAndErase(trailing, "723e4567-e89b-42d3-a456-426614174000")
        }
        assertErased(trailing)

        val inconsistent = encode(
            "523e4567-e89b-42d3-a456-426614174000",
            "623e4567-e89b-42d3-a456-426614174000",
            "A".repeat(43), 1_800_000_000_000L, 2, null,
            "{}".toByteArray(), ByteArray(32), byteArrayOf(1),
        )
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsPendingValidationFrame.decodeAndErase(inconsistent, "723e4567-e89b-42d3-a456-426614174000")
        }
        assertErased(inconsistent)
    }

    private fun encode(
        deliveryId: String,
        clientMessageId: String,
        digest: String,
        createdAt: Long,
        state: Int,
        failureCode: String?,
        identity: ByteArray,
        publicKey: ByteArray,
        plaintext: ByteArray,
    ): ByteArray {
        require(publicKey.size == 32)
        val failureBytes = failureCode?.toByteArray() ?: byteArrayOf()
        val size = 5 +
            2 + deliveryId.toByteArray().size +
            2 + clientMessageId.toByteArray().size +
            2 + digest.toByteArray().size +
            8 + 1 +
            2 + failureBytes.size +
            4 + identity.size + publicKey.size +
            4 + plaintext.size
        return ByteBuffer.allocate(size)
            .order(ByteOrder.BIG_ENDIAN)
            .put("SKYP1".toByteArray())
            .putText16(deliveryId)
            .putText16(clientMessageId)
            .putText16(digest)
            .putLong(createdAt)
            .put(state.toByte())
            .putText16(failureCode ?: "")
            .putInt(identity.size)
            .put(identity)
            .put(publicKey)
            .putInt(plaintext.size)
            .put(plaintext)
            .array()
    }

    private fun ByteBuffer.putText16(value: String): ByteBuffer {
        val bytes = value.toByteArray()
        putShort(bytes.size.toShort())
        put(bytes)
        return this
    }

    private fun assertErased(value: ByteArray) {
        assertTrue("input frame must be erased", value.all { it == 0.toByte() })
    }
}
