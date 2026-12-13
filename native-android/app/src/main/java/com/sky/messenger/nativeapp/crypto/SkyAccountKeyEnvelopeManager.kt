package com.sky.messenger.nativeapp.crypto

import com.sky.messenger.nativeapp.recovery.SkyRecoveryPhrase
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.text.Normalizer
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

class SkyKeyEnvelopeException(
    val code: String,
    cause: Throwable? = null,
) : Exception(code, cause)

data class SkyEncryptedEnvelope(
    val version: Int,
    val salt: String,
    val nonce: String,
    val ciphertext: String,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("version", version)
        .put("salt", salt)
        .put("nonce", nonce)
        .put("ciphertext", ciphertext)

    companion object {
        fun fromJson(value: JSONObject): SkyEncryptedEnvelope {
            val version = value.optInt("version", -1)
            val salt = value.optString("salt")
            val nonce = value.optString("nonce")
            val ciphertext = value.optString("ciphertext")
            if (version != 1 || salt.isBlank() || nonce.isBlank() || ciphertext.isBlank()) {
                throw SkyKeyEnvelopeException("account_key_envelope_invalid")
            }
            return SkyEncryptedEnvelope(version, salt, nonce, ciphertext)
        }
    }
}

data class SkyCreatedAccountKeyMaterial(
    val masterKey: ByteArray,
    val passwordKeyEnvelope: SkyEncryptedEnvelope,
    val recoveryKeyEnvelope: SkyEncryptedEnvelope,
    val privateProfileEnvelope: SkyEncryptedEnvelope,
) {
    fun clearMasterKey() = masterKey.fill(0)
}

/**
 * Byte-compatible port of SKY's existing version-1 key-envelope contract:
 * HKDF-SHA-256 + AES-256-GCM, with purpose-specific info and identical AAD labels.
 *
 * The raw account master key is returned only so the caller can immediately
 * persist it through EncryptedLocalValueStore and keep a short-lived copy in
 * protected process memory. Call clearMasterKey() after persistence.
 */
class SkyAccountKeyEnvelopeManager(
    private val englishWordlist: List<String>,
    private val random: SecureRandom = SecureRandom(),
) {
    fun create(
        opaqueExportKey: String,
        recoveryPhrase: String,
        privateProfile: JSONObject,
    ): SkyCreatedAccountKeyMaterial {
        val exportKey = decodeBase64Url(opaqueExportKey)
        if (exportKey.size !in 32..128) {
            exportKey.fill(0)
            throw SkyKeyEnvelopeException("opaque_export_key_length_invalid")
        }

        val recoverySeed = try {
            SkyRecoveryPhrase.toSeed(recoveryPhrase, englishWordlist)
        } catch (error: Exception) {
            exportKey.fill(0)
            throw SkyKeyEnvelopeException("recovery_phrase_invalid", error)
        }

        val masterKey = ByteArray(MASTER_KEY_BYTES).also(random::nextBytes)
        val profileBytes = privateProfile.toString().toByteArray(StandardCharsets.UTF_8)
        if (profileBytes.isEmpty() || profileBytes.size > MAX_PROFILE_BYTES) {
            exportKey.fill(0)
            recoverySeed.fill(0)
            masterKey.fill(0)
            profileBytes.fill(0)
            throw SkyKeyEnvelopeException("private_profile_size_invalid")
        }

        var keepMasterKey = false
        try {
            val result = SkyCreatedAccountKeyMaterial(
                masterKey = masterKey,
                passwordKeyEnvelope = encrypt(exportKey, "password-key", masterKey),
                recoveryKeyEnvelope = encrypt(recoverySeed, "recovery-key", masterKey),
                privateProfileEnvelope = encrypt(masterKey, "private-profile", profileBytes),
            )
            keepMasterKey = true
            return result
        } catch (error: Exception) {
            throw if (error is SkyKeyEnvelopeException) error
            else SkyKeyEnvelopeException("account_key_envelope_creation_failed", error)
        } finally {
            exportKey.fill(0)
            recoverySeed.fill(0)
            profileBytes.fill(0)
            if (!keepMasterKey) masterKey.fill(0)
        }
    }

    fun restoreMasterKeyFromPassword(
        opaqueExportKey: String,
        envelope: SkyEncryptedEnvelope,
    ): ByteArray {
        val exportKey = decodeBase64Url(opaqueExportKey)
        if (exportKey.size !in 32..128) {
            exportKey.fill(0)
            throw SkyKeyEnvelopeException("opaque_export_key_length_invalid")
        }
        try {
            return decrypt(exportKey, "password-key", envelope).also {
                if (it.size != MASTER_KEY_BYTES) {
                    it.fill(0)
                    throw SkyKeyEnvelopeException("account_master_key_length_invalid")
                }
            }
        } finally {
            exportKey.fill(0)
        }
    }

    fun restoreMasterKeyFromRecovery(
        recoveryPhrase: String,
        envelope: SkyEncryptedEnvelope,
    ): ByteArray {
        val seed = try {
            SkyRecoveryPhrase.toSeed(recoveryPhrase, englishWordlist)
        } catch (error: Exception) {
            throw SkyKeyEnvelopeException("recovery_phrase_invalid", error)
        }
        try {
            return decrypt(seed, "recovery-key", envelope).also {
                if (it.size != MASTER_KEY_BYTES) {
                    it.fill(0)
                    throw SkyKeyEnvelopeException("account_master_key_length_invalid")
                }
            }
        } finally {
            seed.fill(0)
        }
    }

    fun encryptPrivateProfile(
        masterKey: ByteArray,
        privateProfile: JSONObject,
    ): SkyEncryptedEnvelope {
        requireMasterKey(masterKey)
        val plaintext = privateProfile.toString().toByteArray(StandardCharsets.UTF_8)
        if (plaintext.isEmpty() || plaintext.size > MAX_PROFILE_BYTES) {
            plaintext.fill(0)
            throw SkyKeyEnvelopeException("private_profile_size_invalid")
        }
        return try {
            encrypt(masterKey, "private-profile", plaintext)
        } finally {
            plaintext.fill(0)
        }
    }

    fun decryptPrivateProfile(
        masterKey: ByteArray,
        envelope: SkyEncryptedEnvelope,
    ): JSONObject {
        requireMasterKey(masterKey)
        val plaintext = decrypt(masterKey, "private-profile", envelope)
        return try {
            JSONObject(String(plaintext, StandardCharsets.UTF_8))
        } catch (error: Exception) {
            throw SkyKeyEnvelopeException("private_profile_payload_invalid", error)
        } finally {
            plaintext.fill(0)
        }
    }

    private fun encrypt(
        inputKeyMaterial: ByteArray,
        purpose: String,
        plaintext: ByteArray,
    ): SkyEncryptedEnvelope {
        val salt = ByteArray(SALT_BYTES).also(random::nextBytes)
        val nonce = ByteArray(NONCE_BYTES).also(random::nextBytes)
        val info = associatedData(purpose)
        val key = deriveAesKey(inputKeyMaterial, salt, info)
        var ciphertext: ByteArray? = null
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, nonce))
            cipher.updateAAD(info)
            ciphertext = cipher.doFinal(plaintext)
            return SkyEncryptedEnvelope(
                version = 1,
                salt = encodeBase64Url(salt),
                nonce = encodeBase64Url(nonce),
                ciphertext = encodeBase64Url(ciphertext),
            )
        } catch (error: Exception) {
            throw SkyKeyEnvelopeException("account_key_envelope_encrypt_failed", error)
        } finally {
            salt.fill(0)
            nonce.fill(0)
            info.fill(0)
            key.fill(0)
            ciphertext?.fill(0)
        }
    }

    private fun decrypt(
        inputKeyMaterial: ByteArray,
        purpose: String,
        envelope: SkyEncryptedEnvelope,
    ): ByteArray {
        if (envelope.version != 1) throw SkyKeyEnvelopeException("account_key_envelope_version_unsupported")
        val salt = decodeBase64Url(envelope.salt)
        val nonce = decodeBase64Url(envelope.nonce)
        val ciphertext = decodeBase64Url(envelope.ciphertext)
        if (salt.size != SALT_BYTES || nonce.size != NONCE_BYTES ||
            ciphertext.size !in TAG_BYTES..MAX_ENVELOPE_CIPHERTEXT_BYTES
        ) {
            salt.fill(0)
            nonce.fill(0)
            ciphertext.fill(0)
            throw SkyKeyEnvelopeException("account_key_envelope_format_invalid")
        }

        val info = associatedData(purpose)
        val key = deriveAesKey(inputKeyMaterial, salt, info)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, nonce))
            cipher.updateAAD(info)
            return cipher.doFinal(ciphertext)
        } catch (error: AEADBadTagException) {
            throw SkyKeyEnvelopeException("account_key_envelope_authentication_failed", error)
        } catch (error: SkyKeyEnvelopeException) {
            throw error
        } catch (error: Exception) {
            throw SkyKeyEnvelopeException("account_key_envelope_decrypt_failed", error)
        } finally {
            salt.fill(0)
            nonce.fill(0)
            ciphertext.fill(0)
            info.fill(0)
            key.fill(0)
        }
    }

    private fun deriveAesKey(
        inputKeyMaterial: ByteArray,
        salt: ByteArray,
        info: ByteArray,
    ): ByteArray {
        var pseudorandomKey: ByteArray? = null
        var block: ByteArray? = null
        try {
            val extract = Mac.getInstance("HmacSHA256")
            extract.init(SecretKeySpec(salt, "HmacSHA256"))
            pseudorandomKey = extract.doFinal(inputKeyMaterial)

            val expand = Mac.getInstance("HmacSHA256")
            expand.init(SecretKeySpec(pseudorandomKey, "HmacSHA256"))
            block = expand.doFinal(info + byteArrayOf(0x01))
            return block.copyOf(KEY_BYTES)
        } catch (error: Exception) {
            throw SkyKeyEnvelopeException("account_key_hkdf_failed", error)
        } finally {
            pseudorandomKey?.fill(0)
            block?.fill(0)
        }
    }

    private fun decodeBase64Url(value: String): ByteArray {
        if (value.isBlank() || value.length > MAX_ENCODED_CHARS ||
            !BASE64_URL_PATTERN.matches(value) || value.length % 4 == 1
        ) {
            throw SkyKeyEnvelopeException("account_key_base64url_invalid")
        }
        return try {
            val decoded = java.util.Base64.getUrlDecoder().decode(value)
            if (encodeBase64Url(decoded) != value) {
                decoded.fill(0)
                throw SkyKeyEnvelopeException("account_key_base64url_noncanonical")
            }
            decoded
        } catch (error: SkyKeyEnvelopeException) {
            throw error
        } catch (error: Exception) {
            throw SkyKeyEnvelopeException("account_key_base64url_invalid", error)
        }
    }

    private fun encodeBase64Url(value: ByteArray): String =
        java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(value)

    private fun associatedData(purpose: String): ByteArray =
        "SKY-MESSENGER|ENVELOPE|v1|$purpose".toByteArray(StandardCharsets.UTF_8)

    private fun requireMasterKey(masterKey: ByteArray) {
        if (masterKey.size != MASTER_KEY_BYTES) {
            throw SkyKeyEnvelopeException("account_master_key_length_invalid")
        }
    }

    private companion object {
        const val MASTER_KEY_BYTES = 32
        const val KEY_BYTES = 32
        const val SALT_BYTES = 16
        const val NONCE_BYTES = 12
        const val TAG_BITS = 128
        const val TAG_BYTES = TAG_BITS / 8
        const val MAX_PROFILE_BYTES = 64 * 1024
        const val MAX_ENVELOPE_CIPHERTEXT_BYTES = 96 * 1024
        const val MAX_ENCODED_CHARS = 140_000
        val BASE64_URL_PATTERN = Regex("^[A-Za-z0-9_-]+$")
    }
}
