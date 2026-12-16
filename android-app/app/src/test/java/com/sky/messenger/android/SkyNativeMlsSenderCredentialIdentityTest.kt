package com.sky.messenger.android

import java.security.MessageDigest
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SkyNativeMlsSenderCredentialIdentityTest {
    @Test
    fun acceptsCanonicalCredentialAndReturnsTheAccountPublicId() {
        val key = ByteArray(32) { (it + 1).toByte() }
        val identity = identityFor(key)
        assertEquals(
            "123456789",
            SkyNativeMlsSenderCredentialIdentity.accountPublicId(identity, key),
        )
    }

    @Test
    fun rejectsCredentialWhenSigningPublicKeyFingerprintDoesNotMatch() {
        val identityKey = ByteArray(32) { 0x11 }
        val otherKey = ByteArray(32) { 0x22 }
        val identity = identityFor(identityKey)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsSenderCredentialIdentity.accountPublicId(identity, otherKey)
        }
    }

    @Test
    fun rejectsNonCanonicalOrExtendedCredentialJson() {
        val key = ByteArray(32) { 0x33 }
        val identity = identityFor(key)
        val extended = identity.copyOf(identity.size + 10)
        "          ".toByteArray().copyInto(extended, identity.size)
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsSenderCredentialIdentity.accountPublicId(extended, key)
        }
    }

    @Test
    fun rejectsMalformedUtf8AndWrongKeySize() {
        assertThrows(Exception::class.java) {
            SkyNativeMlsSenderCredentialIdentity.accountPublicId(
                byteArrayOf(0xc3.toByte(), 0x28), ByteArray(32),
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsSenderCredentialIdentity.accountPublicId(
                identityFor(ByteArray(32)), ByteArray(31),
            )
        }
    }

    private fun identityFor(key: ByteArray): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256").digest(key)
        val fingerprint = try {
            Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        } finally {
            digest.fill(0)
        }
        return """{"version":1,"accountPublicId":"123456789","deviceId":"123e4567-e89b-42d3-a456-426614174012","signingKeyFingerprint":"$fingerprint"}"""
            .toByteArray(Charsets.UTF_8)
    }
}
