package com.sky.messenger.nativeapp.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class VaultCryptoException(
    val code: String,
    cause: Throwable? = null,
) : Exception(code, cause)

/**
 * AndroidKeyStore-backed per-account AES-256-GCM key provider.
 *
 * The key is generated inside AndroidKeyStore and is never exported. Existing
 * aliases are restored; a missing or invalid existing alias is not silently
 * replaced by a new key because doing so would make old encrypted data
 * permanently unreadable.
 */
class AndroidKeyStoreVaultKeyProvider {
    /** Returns an existing key only. A missing alias never causes a replacement key to be generated. */
    @Synchronized
    fun getExisting(accountPublicId: String): SecretKey? {
        validateAccountId(accountPublicId)
        val keyStore = loadKeyStore()
        val alias = aliasFor(accountPublicId)
        if (!keyStore.containsAlias(alias)) return null
        val existing = try {
            keyStore.getKey(alias, null) as? SecretKey
        } catch (error: Exception) {
            throw VaultCryptoException("vault_key_restore_failed", error)
        } ?: throw VaultCryptoException("vault_key_missing_or_invalid")
        if (!existing.algorithm.equals("AES", ignoreCase = true)) {
            throw VaultCryptoException("vault_key_algorithm_invalid")
        }
        return existing
    }

    /** Explicit first-provisioning operation. Existing aliases are always restored, never rotated. */
    @Synchronized
    fun getOrCreate(accountPublicId: String): SecretKey {
        validateAccountId(accountPublicId)
        getExisting(accountPublicId)?.let { return it }

        return try {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            generator.init(
                KeyGenParameterSpec.Builder(
                    aliasFor(accountPublicId),
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setKeySize(KEY_SIZE_BITS)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .setUserAuthenticationRequired(false)
                    .build(),
            )
            generator.generateKey()
        } catch (error: Exception) {
            throw VaultCryptoException("vault_key_generation_failed", error)
        }
    }

    private fun loadKeyStore(): KeyStore = try {
        KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null, null) }
    } catch (error: Exception) {
        throw VaultCryptoException("vault_keystore_unavailable", error)
    }

    private fun validateAccountId(accountPublicId: String) {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "Invalid account public ID"
        }
    }

    private fun aliasFor(accountPublicId: String): String {
        val input = accountPublicId.toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(input)
        input.fill(0)
        return try {
            ALIAS_PREFIX + Base64.encodeToString(
                digest,
                Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
            )
        } finally {
            digest.fill(0)
        }
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val ALIAS_PREFIX = "sky_local_vault_aesgcm_v1_"
        const val KEY_SIZE_BITS = 256
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
    }
}

/**
 * Authenticated local-record encryption.
 *
 * Record format: 8-byte magic/version, 12-byte random GCM nonce, then
 * ciphertext plus the 16-byte GCM authentication tag. Callers must provide
 * stable, domain-separated associated data such as account/table/record ID.
 */
object AesGcmLocalRecordCipher {
    private const val NONCE_SIZE_BYTES = 12
    private const val TAG_SIZE_BITS = 128
    private const val TAG_SIZE_BYTES = TAG_SIZE_BITS / 8
    private val MAGIC = byteArrayOf(
        0x53, 0x4b, 0x59, 0x56, 0x4c, 0x54, 0x30, 0x31, // SKYVLT01
    )

    fun encrypt(
        key: SecretKey,
        plaintext: ByteArray,
        associatedData: ByteArray,
    ): ByteArray {
        require(key.algorithm.equals("AES", ignoreCase = true)) {
            "AES key required"
        }
        var nonce: ByteArray? = null
        var encrypted: ByteArray? = null
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            // AndroidKeyStore keys are generated with randomized encryption required.
            // Supplying our own IV is rejected by that provider; let the keystore
            // generate it and persist the exact IV returned by the cipher.
            cipher.init(Cipher.ENCRYPT_MODE, key)
            nonce = cipher.iv?.copyOf()
                ?: throw VaultCryptoException("vault_nonce_unavailable")
            if (nonce.size != NONCE_SIZE_BYTES) {
                throw VaultCryptoException("vault_nonce_length_invalid")
            }
            cipher.updateAAD(associatedData)
            encrypted = cipher.doFinal(plaintext)
            return ByteBuffer.allocate(MAGIC.size + nonce.size + encrypted.size)
                .put(MAGIC)
                .put(nonce)
                .put(encrypted)
                .array()
        } catch (error: VaultCryptoException) {
            throw error
        } catch (error: Exception) {
            throw VaultCryptoException("vault_encrypt_failed", error)
        } finally {
            nonce?.fill(0)
            encrypted?.fill(0)
        }
    }

    fun decrypt(
        key: SecretKey,
        record: ByteArray,
        associatedData: ByteArray,
    ): ByteArray {
        require(key.algorithm.equals("AES", ignoreCase = true)) {
            "AES key required"
        }
        val minimumSize = MAGIC.size + NONCE_SIZE_BYTES + TAG_SIZE_BYTES
        if (record.size < minimumSize || !record.copyOfRange(0, MAGIC.size).contentEquals(MAGIC)) {
            throw VaultCryptoException("vault_record_format_invalid")
        }

        val nonceStart = MAGIC.size
        val ciphertextStart = nonceStart + NONCE_SIZE_BYTES
        val nonce = record.copyOfRange(nonceStart, ciphertextStart)
        val ciphertext = record.copyOfRange(ciphertextStart, record.size)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_SIZE_BITS, nonce))
            cipher.updateAAD(associatedData)
            return cipher.doFinal(ciphertext)
        } catch (error: AEADBadTagException) {
            throw VaultCryptoException("vault_authentication_failed", error)
        } catch (error: VaultCryptoException) {
            throw error
        } catch (error: Exception) {
            throw VaultCryptoException("vault_decrypt_failed", error)
        } finally {
            nonce.fill(0)
            ciphertext.fill(0)
        }
    }
}
