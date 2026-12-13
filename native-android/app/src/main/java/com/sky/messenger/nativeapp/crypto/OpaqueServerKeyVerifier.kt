package com.sky.messenger.nativeapp.crypto

import com.sky.messenger.nativeapp.BuildConfig
import java.nio.charset.StandardCharsets

class OpaqueServerIdentityException(val code: String) : Exception(code)

/**
 * Verifies the OPAQUE server static public key against an independently pinned
 * 32-byte OPAQUE server public key (base64url, no padding).
 * The pin must be injected from trusted build configuration, never learned
 * from the same API response being verified.
 */
object OpaqueServerKeyVerifier {
    private val keyPattern = Regex("^[A-Za-z0-9_-]{43}$")

    fun requireBuildPinnedKey(receivedKey: String) {
        requirePinnedKey(receivedKey, BuildConfig.SKY_OPAQUE_SERVER_PUBLIC_KEY)
    }

    fun isConfigured(): Boolean = keyPattern.matches(BuildConfig.SKY_OPAQUE_SERVER_PUBLIC_KEY)

    fun requirePinnedKey(receivedKey: String, pinnedKey: String) {
        if (pinnedKey.isBlank()) {
            throw OpaqueServerIdentityException("opaque_server_key_not_pinned")
        }
        if (!keyPattern.matches(receivedKey) || !keyPattern.matches(pinnedKey)) {
            throw OpaqueServerIdentityException("opaque_server_key_format_invalid")
        }
        if (!constantTimeAsciiEquals(receivedKey, pinnedKey)) {
            throw OpaqueServerIdentityException("opaque_server_identity_mismatch")
        }
    }

    private fun constantTimeAsciiEquals(left: String, right: String): Boolean {
        val a = left.toByteArray(StandardCharsets.US_ASCII)
        val b = right.toByteArray(StandardCharsets.US_ASCII)
        var difference = a.size xor b.size
        val length = maxOf(a.size, b.size)
        for (index in 0 until length) {
            val leftByte = if (index < a.size) a[index].toInt() else 0
            val rightByte = if (index < b.size) b[index].toInt() else 0
            difference = difference or (leftByte xor rightByte)
        }
        a.fill(0)
        b.fill(0)
        return difference == 0
    }
}
