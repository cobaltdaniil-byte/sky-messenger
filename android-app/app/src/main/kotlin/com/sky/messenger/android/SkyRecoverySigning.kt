package com.sky.messenger.android

import org.json.JSONObject
import java.util.Base64

/**
 * Native recovery-key derivation and challenge signing. All private material
 * is sent only to the local Rust JNI call and is cleared from temporary arrays.
 */
class SkyRecoverySigning(
    private val phrases: SkyRecoveryPhrase,
) {
    fun derivePublicKey(recoveryPhrase: String): String {
        val seed = phrases.deriveSeed(recoveryPhrase)
        return try {
            val publicKey = invoke(
                "deriveRecoveryPublicKey",
                JSONObject().put("bip39Seed", encodeBase64Url(seed)),
            ).getString("recoveryPublicKey")
            val publicKeyBytes = decodeCanonical(publicKey, 32)
            publicKeyBytes.fill(0)
            require(publicKey.length == 43) { "recovery_public_key_invalid" }
            publicKey
        } finally {
            seed.fill(0)
        }
    }

    fun signChallenge(
        recoveryPhrase: String,
        challengeId: String,
        challengeNonce: String,
    ): String {
        validateChallengeToken(challengeId)
        validateChallengeToken(challengeNonce)
        val seed = phrases.deriveSeed(recoveryPhrase)
        try {
            val result = invoke(
                "signRecoveryChallenge",
                JSONObject()
                    .put("bip39Seed", encodeBase64Url(seed))
                    .put("challengeId", challengeId)
                    .put("challengeNonce", challengeNonce),
            )
            val signature = result.getString("signature")
            val decoded = decodeCanonical(signature, 64)
            decoded.fill(0)
            return signature
        } finally {
            seed.fill(0)
        }
    }

    private fun invoke(operation: String, payload: JSONObject): JSONObject {
        val raw = try {
            SkyOpaqueNative.invoke(operation, payload.toString())
        } catch (_: UnsatisfiedLinkError) {
            throw SkyOpaqueException("recovery_native_library_unavailable")
        } catch (_: Exception) {
            throw SkyOpaqueException("recovery_native_call_failed")
        }
        val result = try {
            JSONObject(raw)
        } catch (_: Exception) {
            throw SkyOpaqueException("recovery_native_response_invalid")
        }
        if (!result.optBoolean("ok", true)) {
            throw SkyOpaqueException(result.optString("error", "recovery_operation_failed"))
        }
        return result
    }

    private fun validateChallengeToken(value: String) {
        val decoded = decodeCanonical(value, 32)
        decoded.fill(0)
    }

    private fun decodeCanonical(value: String, expectedBytes: Int): ByteArray {
        require(value.isNotEmpty() && value.matches(Regex("^[A-Za-z0-9_-]+$")) && value.length % 4 != 1) {
            "recovery_base64url_invalid"
        }
        val decoded = try {
            Base64.getUrlDecoder().decode(value)
        } catch (_: Exception) {
            throw SkyOpaqueException("recovery_base64url_invalid")
        }
        val canonical = Base64.getUrlEncoder().withoutPadding().encodeToString(decoded)
        if (decoded.size != expectedBytes || canonical != value) {
            decoded.fill(0)
            throw SkyOpaqueException("recovery_base64url_noncanonical")
        }
        return decoded
    }

    private fun encodeBase64Url(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}
