package com.sky.messenger.android

import java.nio.charset.StandardCharsets
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsCredentialValidationPayloadTest {
    @Test
    fun encodesTheExactServerCredentialBatchContract() {
        val identity = """{"version":1,"accountPublicId":"123456789","deviceId":"123e4567-e89b-42d3-a456-426614174000","signingKeyFingerprint":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}"""
            .toByteArray(StandardCharsets.UTF_8)
        val publicKey = ByteArray(32) { it.toByte() }
        val expectedIdentity = Base64.getUrlEncoder().withoutPadding().encodeToString(identity)
        val expectedKey = Base64.getUrlEncoder().withoutPadding().encodeToString(publicKey)

        val payload = SkyNativeMlsCredentialValidationPayload.encode(
            listOf(SkyNativeMlsCredentialWithKey(identity, publicKey)),
        )

        val expected = """{"credentials":[{"credential":{"credentialType":1,"identity":"$expectedIdentity"},"signaturePublicKey":"$expectedKey"}]}"""
            .toByteArray(StandardCharsets.UTF_8)
        assertArrayEquals(expected, payload)
    }

    @Test
    fun encodesMultipleCredentialsInStableOrder() {
        val first = SkyNativeMlsCredentialWithKey(byteArrayOf(1), ByteArray(32) { 1 })
        val second = SkyNativeMlsCredentialWithKey(byteArrayOf(2), ByteArray(32) { 2 })

        val payload = String(
            SkyNativeMlsCredentialValidationPayload.encode(listOf(first, second)),
            StandardCharsets.UTF_8,
        )

        val firstIdentity = Base64.getUrlEncoder().withoutPadding().encodeToString(first.identity)
        val secondIdentity = Base64.getUrlEncoder().withoutPadding().encodeToString(second.identity)
        assertTrue(payload.indexOf(firstIdentity) < payload.indexOf(secondIdentity))
    }


    @Test
    fun rejectsPayloadsAboveTheServers32KiBRequestLimit() {
        val oversizedIdentity = ByteArray(6 * 1024) { 0x41 }
        val item = SkyNativeMlsCredentialWithKey(oversizedIdentity, ByteArray(32))
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsCredentialValidationPayload.encode(List(5) { item })
        }
    }

    @Test
    fun rejectsEmptyOrOversizedCredentialBatches() {
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsCredentialValidationPayload.encode(emptyList())
        }
        val item = SkyNativeMlsCredentialWithKey(byteArrayOf(1), ByteArray(32))
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsCredentialValidationPayload.encode(List(33) { item })
        }
    }

    @Test
    fun rejectsEmptyOrOversizedIdentitiesAndInvalidSignatureKeys() {
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsCredentialValidationPayload.encode(
                listOf(SkyNativeMlsCredentialWithKey(byteArrayOf(), ByteArray(32))),
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsCredentialValidationPayload.encode(
                listOf(SkyNativeMlsCredentialWithKey(ByteArray(6 * 1024 + 1), ByteArray(32))),
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsCredentialValidationPayload.encode(
                listOf(SkyNativeMlsCredentialWithKey(byteArrayOf(1), ByteArray(31))),
            )
        }
    }
}
