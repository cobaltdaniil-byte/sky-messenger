package com.sky.messenger.nativeapp.security

import android.content.Context
import android.util.Base64
import java.security.MessageDigest

/**
 * Small encrypted local-value store for secrets and short records such as
 * session cookies and drafts. Values are encrypted before SharedPreferences
 * sees them. Call this class from an IO dispatcher, never the main thread.
 *
 * The per-account key-provisioned marker prevents silently creating a new
 * AndroidKeyStore key after a previously provisioned key disappears. In that
 * case reads/writes fail closed and preserve the ciphertext for recovery.
 */
class EncryptedLocalValueStore(
    context: Context,
    private val keyProvider: AndroidKeyStoreVaultKeyProvider = AndroidKeyStoreVaultKeyProvider(),
    preferencesName: String = "sky_native_encrypted_vault_v1",
) {
    private val preferences = context.applicationContext.getSharedPreferences(
        preferencesName,
        Context.MODE_PRIVATE,
    )
    private val lock = Any()

    fun read(accountPublicId: String, recordId: String): ByteArray? = synchronized(lock) {
        validateScope(accountPublicId, recordId)
        if (!preferences.getBoolean(markerKey(accountPublicId), false)) return@synchronized null

        val key = keyProvider.getExisting(accountPublicId)
            ?: throw VaultCryptoException("vault_key_missing_or_unavailable")
        val encoded = preferences.getString(valueKey(accountPublicId, recordId), null)
            ?: return@synchronized null
        val encrypted = try {
            Base64.decode(encoded, Base64.NO_WRAP)
        } catch (error: IllegalArgumentException) {
            throw VaultCryptoException("vault_record_encoding_invalid", error)
        }
        val aad = associatedData(accountPublicId, recordId)
        try {
            AesGcmLocalRecordCipher.decrypt(key, encrypted, aad)
        } finally {
            encrypted.fill(0)
            aad.fill(0)
        }
    }

    /**
     * Persists one encrypted value synchronously. The caller must invoke this
     * from a background dispatcher because SharedPreferences.commit() blocks.
     */
    fun write(accountPublicId: String, recordId: String, plaintext: ByteArray) = synchronized(lock) {
        validateScope(accountPublicId, recordId)

        val marker = markerKey(accountPublicId)
        val key = if (preferences.getBoolean(marker, false)) {
            keyProvider.getExisting(accountPublicId)
                ?: throw VaultCryptoException("vault_key_missing_or_unavailable")
        } else {
            val firstProvisionedKey = keyProvider.getOrCreate(accountPublicId)
            if (!preferences.edit().putBoolean(marker, true).commit()) {
                throw VaultCryptoException("vault_marker_persist_failed")
            }
            firstProvisionedKey
        }

        val aad = associatedData(accountPublicId, recordId)
        val encrypted = try {
            AesGcmLocalRecordCipher.encrypt(key, plaintext, aad)
        } finally {
            aad.fill(0)
        }
        val encoded = try {
            Base64.encodeToString(encrypted, Base64.NO_WRAP)
        } finally {
            encrypted.fill(0)
        }
        if (!preferences.edit().putString(valueKey(accountPublicId, recordId), encoded).commit()) {
            throw VaultCryptoException("vault_record_persist_failed")
        }
    }

    /** Removes one value only; there is deliberately no account-wide clear operation. */
    fun remove(accountPublicId: String, recordId: String): Boolean = synchronized(lock) {
        validateScope(accountPublicId, recordId)
        if (!preferences.getBoolean(markerKey(accountPublicId), false)) return@synchronized true
        keyProvider.getExisting(accountPublicId)
            ?: throw VaultCryptoException("vault_key_missing_or_unavailable")
        preferences.edit().remove(valueKey(accountPublicId, recordId)).commit()
    }

    private fun validateScope(accountPublicId: String, recordId: String) {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) { "Invalid account public ID" }
        require(RECORD_ID_PATTERN.matches(recordId)) { "Invalid local record ID" }
    }

    private fun associatedData(accountPublicId: String, recordId: String): ByteArray =
        listOf(
            "SKY-LOCAL-VALUE-v1",
            accountPublicId,
            recordId,
        ).joinToString("\n").toByteArray(Charsets.UTF_8)

    private fun markerKey(accountPublicId: String): String =
        "provisioned_" + digestName("account\n$accountPublicId")

    private fun valueKey(accountPublicId: String, recordId: String): String =
        "value_" + digestName("account\n$accountPublicId\nrecord\n$recordId")

    private fun digestName(value: String): String {
        val bytes = value.toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        bytes.fill(0)
        return try {
            Base64.encodeToString(
                digest,
                Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
            )
        } finally {
            digest.fill(0)
        }
    }

    private companion object {
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val RECORD_ID_PATTERN = Regex("^[A-Za-z0-9._:-]{1,160}$")
    }
}
