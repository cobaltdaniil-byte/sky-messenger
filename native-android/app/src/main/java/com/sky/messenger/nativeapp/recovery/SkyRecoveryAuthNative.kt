package com.sky.messenger.nativeapp.recovery

import java.nio.charset.StandardCharsets
import org.json.JSONObject

class SkyRecoveryAuthException(val code: String) : Exception(code)

/**
 * Native port of SKY's version-1 recovery-auth derivation.
 * The BIP-39 phrase/seed never leaves this process; JNI clears its input copies.
 */
object SkyRecoveryAuthNative {
    private val nativeLibraryLoaded by lazy(LazyThreadSafetyMode.SYNCHRONIZED) {
        System.loadLibrary("sky_opaque_native")
        true
    }

    private fun ensureNativeLibraryLoaded() {
        nativeLibraryLoaded
    }

    private external fun nativeRecoveryPublicKey(seed: ByteArray): ByteArray
    private external fun nativeSignRecoveryChallenge(
        seed: ByteArray,
        challengeId: ByteArray,
        challengeNonce: ByteArray,
    ): ByteArray

    fun derivePublicKey(phrase: String, wordlist: List<String>): String =
        withSeed(phrase, wordlist) { seed ->
            val result = parse(nativeRecoveryPublicKey(seed))
            val publicKey = result.getString("publicKey")
            require(BASE64_URL_KEY.matches(publicKey)) {
                "recovery_public_key_invalid"
            }
            publicKey
        }

    fun signChallenge(
        phrase: String,
        wordlist: List<String>,
        challengeId: String,
        challengeNonce: String,
    ): String {
        require(BASE64_URL_KEY.matches(challengeId) && BASE64_URL_KEY.matches(challengeNonce)) {
            "recovery_challenge_format_invalid"
        }
        val id = challengeId.toByteArray(StandardCharsets.US_ASCII)
        val nonce = challengeNonce.toByteArray(StandardCharsets.US_ASCII)
        return try {
            withSeed(phrase, wordlist) { seed ->
                val result = parse(nativeSignRecoveryChallenge(seed, id, nonce))
                val signature = result.getString("signature")
                require(BASE64_URL_SIGNATURE.matches(signature)) {
                    "recovery_signature_invalid"
                }
                signature
            }
        } finally {
            id.fill(0)
            nonce.fill(0)
        }
    }

    private inline fun <T> withSeed(
        phrase: String,
        wordlist: List<String>,
        operation: (ByteArray) -> T,
    ): T {
        val seed = try {
            SkyRecoveryPhrase.toSeed(phrase, wordlist)
        } catch (error: Exception) {
            throw SkyRecoveryAuthException("recovery_phrase_invalid")
        }
        return try {
            ensureNativeLibraryLoaded()
            operation(seed)
        } finally {
            seed.fill(0)
        }
    }

    private fun parse(payload: ByteArray): JSONObject {
        try {
            val result = JSONObject(String(payload, StandardCharsets.UTF_8))
            val error = result.optString("error")
            if (error.isNotBlank()) throw SkyRecoveryAuthException(error)
            if (!result.optBoolean("success", false)) {
                throw SkyRecoveryAuthException("recovery_auth_operation_failed")
            }
            return result
        } catch (error: SkyRecoveryAuthException) {
            throw error
        } catch (error: Exception) {
            throw SkyRecoveryAuthException("recovery_auth_response_invalid")
        } finally {
            payload.fill(0)
        }
    }

    private val BASE64_URL_KEY = Regex("^[A-Za-z0-9_-]{43}$")
    private val BASE64_URL_SIGNATURE = Regex("^[A-Za-z0-9_-]{86}$")
}
