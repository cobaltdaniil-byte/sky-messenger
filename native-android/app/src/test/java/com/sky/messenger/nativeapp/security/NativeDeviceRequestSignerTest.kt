package com.sky.messenger.nativeapp.security

import java.security.MessageDigest
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class NativeDeviceRequestSignerTest {
    private val accountId = "123456789"
    private val deviceId = "123e4567-e89b-12d3-a456-426614174000"
    private val nonce = "223e4567-e89b-12d3-a456-426614174000"

    @Test
    fun createsWireCompatibleHeadersAndSignsExactPayload() {
        val fakeSigner = RecordingSigner()
        val signer = NativeDeviceRequestSigner(
            accountPublicId = accountId,
            deviceId = deviceId,
            signer = fakeSigner,
            clockMillis = { 1_800_000_000_123L },
            nonceFactory = { nonce },
        )
        val body = """{"message":"ciphertext"}""".toByteArray(Charsets.UTF_8)
        val expectedDigest = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(MessageDigest.getInstance("SHA-256").digest(body))
        val expectedPayload = listOf(
            "SKY-DEVICE-REQUEST-v1",
            accountId,
            deviceId,
            "POST",
            "/api/messages?conversation=abc",
            "1800000000123",
            nonce,
            expectedDigest,
            "message-send-v1",
        ).joinToString("\n")

        val headers = signer.createHeaders(
            method = "post",
            path = "/api/messages?conversation=abc",
            body = body,
            requestBinding = "message-send-v1",
        )

        assertEquals(expectedPayload, fakeSigner.lastPayload)
        assertEquals(deviceId, headers["X-SKY-Device-ID"])
        assertEquals("1800000000123", headers["X-SKY-Device-Timestamp"])
        assertEquals(nonce, headers["X-SKY-Device-Nonce"])
        assertEquals(Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(64)), headers["X-SKY-Device-Signature"])
    }

    @Test
    fun rejectsHeaderInjectionInRequestFields() {
        val signer = NativeDeviceRequestSigner(
            accountPublicId = accountId,
            deviceId = deviceId,
            signer = RecordingSigner(),
            clockMillis = { 1_800_000_000_123L },
            nonceFactory = { nonce },
        )

        assertThrows(IllegalArgumentException::class.java) {
            signer.createHeaders("POST\nX-Evil: true", "/api/messages", byteArrayOf())
        }
        assertThrows(IllegalArgumentException::class.java) {
            signer.createHeaders("POST", "/api/messages\r\nX-Evil: true", byteArrayOf())
        }
        assertThrows(IllegalArgumentException::class.java) {
            signer.createHeaders("POST", "/api/messages", byteArrayOf(), "binding\nforged")
        }
    }

    @Test
    fun refusesNonCanonicalIdentifiersAndInvalidNonce() {
        assertThrows(IllegalArgumentException::class.java) {
            NativeDeviceRequestSigner("bad-account", deviceId, RecordingSigner())
        }
        assertThrows(IllegalArgumentException::class.java) {
            NativeDeviceRequestSigner(accountId, "not-a-device-id", RecordingSigner())
        }

        val signer = NativeDeviceRequestSigner(
            accountPublicId = accountId,
            deviceId = deviceId,
            signer = RecordingSigner(),
            clockMillis = { 1_800_000_000_123L },
            nonceFactory = { "bad-nonce" },
        )
        assertThrows(IllegalArgumentException::class.java) {
            signer.createHeaders("GET", "/api/status", byteArrayOf())
        }
    }

    private class RecordingSigner : NativeDeviceIdentitySigner {
        var lastPayload: String? = null

        override fun publicKey(): ByteArray = ByteArray(32)

        override fun sign(payload: ByteArray): ByteArray {
            lastPayload = payload.toString(Charsets.UTF_8)
            return ByteArray(64)
        }
    }
}
