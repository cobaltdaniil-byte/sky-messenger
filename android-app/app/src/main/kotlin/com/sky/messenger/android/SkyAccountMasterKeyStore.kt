package com.sky.messenger.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Per-account encrypted storage for the existing 32-byte SKY account master key.
 * The AES key is non-exportable and held by AndroidKeyStore; ciphertext is kept
 * in noBackupFilesDir. The account identifier is included in AAD to prevent swaps.
 */
internal class SkyAccountMasterKeyStore(context: Context) {
    private val appContext = context.applicationContext

    @Synchronized
    fun save(accountPublicId: String, masterKey: ByteArray) {
        validateAccountId(accountPublicId)
        require(masterKey.size == MASTER_KEY_BYTES) { "account_master_key_length_invalid" }

        val alias = aliasFor(accountPublicId)
        val file = fileFor(accountPublicId)
        val temporary = File(file.parentFile, file.name + ".tmp")
        var encrypted: ByteArray? = null
        var record: ByteArray? = null
        val aad = aadFor(accountPublicId)

        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey(alias, allowCreate = !file.isFile))
            cipher.updateAAD(aad)
            val encryptedBytes = cipher.doFinal(masterKey)
            encrypted = encryptedBytes

            val iv = cipher.iv
            require(iv.size == GCM_IV_BYTES) { "account_master_key_iv_invalid" }
            val recordBytes = ByteArray(1 + iv.size + encryptedBytes.size)
            record = recordBytes
            recordBytes[0] = FORMAT_VERSION
            iv.copyInto(recordBytes, 1)
            encryptedBytes.copyInto(recordBytes, 1 + iv.size)

            FileOutputStream(temporary).use { output ->
                output.write(recordBytes)
                output.fd.sync()
            }
            Files.move(
                temporary.toPath(),
                file.toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        } finally {
            encrypted?.fill(0)
            record?.fill(0)
            aad.fill(0)
            temporary.delete()
        }
    }

    @Synchronized
    fun restore(accountPublicId: String): ByteArray? {
        validateAccountId(accountPublicId)
        val file = fileFor(accountPublicId)
        if (!file.isFile) return null

        var record: ByteArray? = null
        var iv: ByteArray? = null
        var encrypted: ByteArray? = null
        val aad = aadFor(accountPublicId)

        try {
            val recordBytes = file.readBytes()
            record = recordBytes
            if (
                recordBytes.size != RECORD_BYTES ||
                recordBytes[0] != FORMAT_VERSION
            ) {
                throw IllegalStateException("account_master_key_record_invalid")
            }

            val ivBytes = recordBytes.copyOfRange(1, 1 + GCM_IV_BYTES)
            iv = ivBytes
            val encryptedBytes = recordBytes.copyOfRange(1 + GCM_IV_BYTES, recordBytes.size)
            encrypted = encryptedBytes
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                getExistingKey(aliasFor(accountPublicId)),
                GCMParameterSpec(GCM_TAG_BITS, ivBytes),
            )
            cipher.updateAAD(aad)
            val masterKey = cipher.doFinal(encryptedBytes)
            if (masterKey.size != MASTER_KEY_BYTES) {
                masterKey.fill(0)
                throw IllegalStateException("account_master_key_length_invalid")
            }
            return masterKey
        } catch (_: Exception) {
            // Preserve ciphertext and Keystore alias for recovery/forensics.
            return null
        } finally {
            record?.fill(0)
            iv?.fill(0)
            encrypted?.fill(0)
            aad.fill(0)
        }
    }

    @Synchronized
    fun clear(accountPublicId: String) {
        validateAccountId(accountPublicId)
        // Never delete AndroidKeyStore keys from account cleanup paths.
        fileFor(accountPublicId).delete()
    }

    private fun getExistingKey(alias: String): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return keyStore.getKey(alias, null) as? SecretKey
            ?: throw IllegalStateException("account_master_key_keystore_key_missing")
    }

    private fun getOrCreateKey(alias: String, allowCreate: Boolean): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        check(allowCreate) { "account_master_key_keystore_key_missing" }

        val generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE,
        )
        generator.init(
            KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    private fun fileFor(accountPublicId: String): File {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(accountPublicId.toByteArray(StandardCharsets.UTF_8))
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        digest.fill(0)
        val directory = File(appContext.noBackupFilesDir, "sky-account-keys")
            .apply { mkdirs() }
        return File(directory, encoded + ".bin")
    }

    private fun aliasFor(accountPublicId: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(accountPublicId.toByteArray(StandardCharsets.UTF_8))
        val short = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(digest.copyOfRange(0, 18))
        digest.fill(0)
        return appContext.packageName + ".sky.master." + short
    }

    private fun aadFor(accountPublicId: String): ByteArray =
        ("SKY-MESSENGER|ANDROID-MASTER-KEY|v1|" +
            appContext.packageName + "|" + accountPublicId)
            .toByteArray(StandardCharsets.UTF_8)

    private fun validateAccountId(value: String) {
        require(ACCOUNT_ID_PATTERN.matches(value)) { "account_public_id_invalid" }
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val FORMAT_VERSION: Byte = 1
        const val MASTER_KEY_BYTES = 32
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
        const val RECORD_BYTES = 1 + GCM_IV_BYTES + MASTER_KEY_BYTES + 16
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
    }
}
