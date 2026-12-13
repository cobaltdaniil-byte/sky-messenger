package com.sky.messenger.nativeapp.crypto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class OpaqueServerKeyVerifierTest {
    private val pinned = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

    @Test
    fun acceptsExactPinnedKey() {
        OpaqueServerKeyVerifier.requirePinnedKey(pinned, pinned)
    }

    @Test
    fun rejectsMissingPin() {
        val error = assertThrows(OpaqueServerIdentityException::class.java) {
            OpaqueServerKeyVerifier.requirePinnedKey(pinned, "")
        }
        assertEquals("opaque_server_key_not_pinned", error.code)
    }

    @Test
    fun rejectsDifferentServerKey() {
        val changed = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
        val error = assertThrows(OpaqueServerIdentityException::class.java) {
            OpaqueServerKeyVerifier.requirePinnedKey(changed, pinned)
        }
        assertEquals("opaque_server_identity_mismatch", error.code)
    }

    @Test
    fun rejectsInvalidBase64UrlKeyShape() {
        val error = assertThrows(OpaqueServerIdentityException::class.java) {
            OpaqueServerKeyVerifier.requirePinnedKey("not-a-key", pinned)
        }
        assertEquals("opaque_server_key_format_invalid", error.code)
    }
}
