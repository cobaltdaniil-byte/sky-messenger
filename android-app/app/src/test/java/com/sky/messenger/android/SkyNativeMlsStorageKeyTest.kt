package com.sky.messenger.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class SkyNativeMlsStorageKeyTest {
    @Test
    fun derivesExpectedHkdfSha256Vector() {
        val masterKey = ByteArray(32) { it.toByte() }
        val actual = SkyNativeMlsStorageKey.derive(
            masterKey,
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
        )
        val expected = hex("22f335c582b5cc98c6dd0973d645c957938eecad19838d43241ed815b26db142")
        assertArrayEquals(expected, actual)
        masterKey.fill(0)
        actual.fill(0)
    }

    @Test
    fun accountAndDeviceScopesProduceDifferentKeys() {
        val masterKey = ByteArray(32) { (it + 1).toByte() }
        val accountA = SkyNativeMlsStorageKey.derive(
            masterKey, "123456789", "123e4567-e89b-42d3-a456-426614174000",
        )
        val accountB = SkyNativeMlsStorageKey.derive(
            masterKey, "123456788", "123e4567-e89b-42d3-a456-426614174000",
        )
        val deviceB = SkyNativeMlsStorageKey.derive(
            masterKey, "123456789", "123e4567-e89b-42d3-a456-426614174001",
        )
        assertFalse(accountA.contentEquals(accountB))
        assertFalse(accountA.contentEquals(deviceB))
        masterKey.fill(0)
        accountA.fill(0)
        accountB.fill(0)
        deviceB.fill(0)
    }

    @Test
    fun rejectsInvalidMasterKeyAccountAndDevice() {
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsStorageKey.derive(ByteArray(31), "123456789", "123e4567-e89b-42d3-a456-426614174000")
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsStorageKey.derive(ByteArray(32), "bad-account", "123e4567-e89b-42d3-a456-426614174000")
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsStorageKey.derive(ByteArray(32), "123456789", "not-a-uuid")
        }
    }

    private fun hex(value: String): ByteArray =
        value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
}
