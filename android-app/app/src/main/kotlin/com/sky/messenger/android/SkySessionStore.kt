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
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores only the opaque SKY session token, encrypted with a non-exportable
 * AndroidKeyStore AES-GCM key. No cookie value is written to preferences or logs.
 */
internal class SkySessionStore(context: Context) {
    private val appContext = context.applicationContext
    private val sessionFile = File(appContext.noBackupFilesDir, "sky-session-v1.bin")
    private val keyAlias = appContext.packageName + ".sky.session.aesgcm.v1"
    private val aad = ("SKY-MESSENGER|ANDROID-SESSION|v1|" + appContext.packageName)
        .toByteArray(StandardCharsets.UTF_8)

    @Synchronized
    fun save(cookieValue: String) {
        require(COOKIE_PATTERN.matches(cookieValue)) {
            "The SKY session cookie has an invalid format."
        }

        val plaintext = cookieValue.toByteArray(StandardCharsets.US_ASCII)
        var ciphertext: ByteArray? = null
        var record: ByteArray? = null
        val temporary = File(sessionFile.parentFile, sessionFile.name + ".tmp")

        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey(allowCreate = !sessionFile.isFile))
            cipher.updateAAD(aad)
            val ciphertextBytes = cipher.doFinal(plaintext)
            ciphertext = ciphertextBytes

            val iv = cipher.iv
            require(iv.size == GCM_IV_BYTES) { "Unexpected AndroidKeyStore IV length." }

            val recordBytes = ByteArray(1 + iv.size + ciphertextBytes.size)
            record = recordBytes
            recordBytes[0] = FORMAT_VERSION
            iv.copyInto(recordBytes, 1)
            ciphertextBytes.copyInto(recordBytes, 1 + iv.size)

            FileOutputStream(temporary).use { output ->
                output.write(recordBytes)
                output.fd.sync()
            }
            Files.move(
                temporary.toPath(),
                sessionFile.toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        } finally {
            plaintext.fill(0)
            ciphertext?.fill(0)
            record?.fill(0)
            temporary.delete()
        }
    }

    @Synchronized
    fun read(): String? {
        if (!sessionFile.isFile) return null

        var record: ByteArray? = null
        var plaintext: ByteArray? = null
        var iv: ByteArray? = null
        var ciphertext: ByteArray? = null

        try {
            val recordBytes = sessionFile.readBytes()
            record = recordBytes
            if (
                recordBytes.size !in (1 + GCM_IV_BYTES + GCM_TAG_BYTES)..MAX_RECORD_BYTES ||
                recordBytes[0] != FORMAT_VERSION
            ) {
                throw IllegalStateException("Stored SKY session record is invalid.")
            }

            val ivBytes = recordBytes.copyOfRange(1, 1 + GCM_IV_BYTES)
            iv = ivBytes
            val ciphertextBytes = recordBytes.copyOfRange(1 + GCM_IV_BYTES, recordBytes.size)
            ciphertext = ciphertextBytes

            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                getExistingKey(),
                GCMParameterSpec(GCM_TAG_BITS, ivBytes),
            )
            cipher.updateAAD(aad)
            plaintext = cipher.doFinal(ciphertextBytes)

            val value = String(plaintext, StandardCharsets.US_ASCII)
            if (!COOKIE_PATTERN.matches(value)) {
                throw IllegalStateException("Stored SKY session token is invalid.")
            }
            return value
        } catch (_: Exception) {
            // Fail closed without destroying the encrypted record or its key.
            // A later successful authentication may atomically replace the record.
            return null
        } finally {
            record?.fill(0)
            plaintext?.fill(0)
            iv?.fill(0)
            ciphertext?.fill(0)
        }
    }

    @Synchronized
    fun clear() {
        // Clear only the session token. Never delete AndroidKeyStore keys here.
        sessionFile.delete()
    }

    private fun getExistingKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return keyStore.getKey(keyAlias, null) as? SecretKey
            ?: throw IllegalStateException("session_keystore_key_missing")
    }

    private fun getOrCreateKey(allowCreate: Boolean): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing
        check(allowCreate) { "session_keystore_key_missing" }

        val generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE,
        )
        generator.init(
            KeyGenParameterSpec.Builder(
                keyAlias,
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

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val FORMAT_VERSION: Byte = 1
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
        const val GCM_TAG_BYTES = 16
        const val MAX_RECORD_BYTES = 512
        val COOKIE_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}
