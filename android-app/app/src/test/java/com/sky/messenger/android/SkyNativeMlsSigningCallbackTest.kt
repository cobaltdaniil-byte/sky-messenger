package com.sky.messenger.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyNativeMlsSigningCallbackTest {
    private val first = identity("123e4567-e89b-42d3-a456-426614174000")
    private val second = identity("123e4567-e89b-42d3-a456-426614174001")
    private val registeredKey = ByteArray(32) { (it + 1).toByte() }

    @Test
    fun rechecksIdentityAndPublicKeyBeforeEverySignature() {
        var current: StoredNativeDeviceIdentity? = first
        var key = registeredKey.copyOf()
        var identityReads = 0
        var keyReads = 0
        var signatures = 0
        val callback = SkyNativeMlsSigningCallback(
            "123456789",
            { identityReads++; current },
            { keyReads++; key.copyOf() },
            { _, payload -> signatures++; payload.copyOf() },
            registeredKey,
        )

        val payload = byteArrayOf(1, 2, 3)
        assertArrayEquals(payload, callback.sign(payload))
        assertEquals(2, identityReads)
        assertEquals(2, keyReads)
        assertEquals(1, signatures)
    }

    @Test
    fun refusesSignatureWhenKeystorePublicKeyChanges() {
        var key = registeredKey.copyOf()
        var signatures = 0
        val callback = SkyNativeMlsSigningCallback(
            "123456789", { first }, { key.copyOf() },
            { _, _ -> signatures++; byteArrayOf(1) }, registeredKey,
        )
        key = ByteArray(32) { 0x5a.toByte() }
        val error = assertThrows(IllegalStateException::class.java) {
            callback.sign(byteArrayOf(7))
        }
        assertEquals("mls_registered_device_public_key_mismatch", error.message)
        assertEquals(0, signatures)
    }

    @Test
    fun refusesSignatureWhenDeviceIdentityChanges() {
        var current: StoredNativeDeviceIdentity? = first
        var signatures = 0
        val callback = SkyNativeMlsSigningCallback(
            "123456789", { current }, { registeredKey.copyOf() },
            { _, _ -> signatures++; byteArrayOf(1) }, registeredKey,
        )
        current = second
        val error = assertThrows(IllegalStateException::class.java) {
            callback.sign(byteArrayOf(7))
        }
        assertEquals("mls_registered_device_identity_changed", error.message)
        assertEquals(0, signatures)
    }

    @Test
    fun refusesSignatureWhenIdentityRecordDisappears() {
        var current: StoredNativeDeviceIdentity? = first
        var signatures = 0
        val callback = SkyNativeMlsSigningCallback(
            "123456789", { current }, { registeredKey.copyOf() },
            { _, _ -> signatures++; byteArrayOf(1) }, registeredKey,
        )
        current = null
        val error = assertThrows(IllegalStateException::class.java) {
            callback.sign(byteArrayOf(7))
        }
        assertEquals("mls_registered_device_identity_missing", error.message)
        assertEquals(0, signatures)
    }

    @Test
    fun rejectsEmptyAndOversizedPayloadsBeforeReadingIdentity() {
        var reads = 0
        val callback = SkyNativeMlsSigningCallback(
            "123456789", { reads++; first }, { registeredKey.copyOf() },
            { _, _ -> byteArrayOf(1) }, registeredKey,
        )
        val initialReads = reads
        assertThrows(IllegalArgumentException::class.java) { callback.sign(byteArrayOf()) }
        assertThrows(IllegalArgumentException::class.java) {
            callback.sign(ByteArray(64 * 1024 + 1))
        }
        assertEquals(initialReads, reads)
    }

    @Test
    fun wipesTemporaryPublicKeyBytesAfterComparison() {
        val temporaryReads = mutableListOf<ByteArray>()
        val callback = SkyNativeMlsSigningCallback(
            "123456789",
            { first },
            {
                registeredKey.copyOf().also(temporaryReads::add)
            },
            { _, _ -> byteArrayOf(1) },
            registeredKey,
        )
        assertEquals(1, temporaryReads.size)
        assertTrue(temporaryReads.all { bytes -> bytes.all { it == 0.toByte() } })

        assertArrayEquals(byteArrayOf(1), callback.sign(byteArrayOf(9)))
        assertEquals(2, temporaryReads.size)
        assertTrue(temporaryReads.all { bytes -> bytes.all { it == 0.toByte() } })
    }

    private fun identity(id: String) = StoredNativeDeviceIdentity(
        id,
        NativeDeviceSigningHandle(
            1, "Ed25519", "device-signing",
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        ),
    )
}
