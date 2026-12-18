package com.sky.messenger.android

import android.content.Context
import java.io.File
import java.security.MessageDigest
import java.util.Base64 as JavaBase64

/**
 * Narrow read-only compatibility access for messages stored by the former
 * local MLS client. This class has no initialization, migration, group,
 * KeyPackage, send, receive, or delete operations.
 */
internal class SkyLegacyMlsHistoryStore(context: Context) {
    private val app = context.applicationContext
    private val auth = SkyNativeAuthRepository(app)
    private val identities = SkyNativeDeviceIdentityStore(app)

    private data class ExistingDatabase(val deviceId: String, val file: File)

    /**
     * Load messages only when the old account/device SQLCipher file is already
     * present. The database is opened by the native layer using SQLite
     * READ_ONLY flags; no schema or directory is created on this path.
     */
    @Synchronized
    fun loadExistingConversationMessages(
        accountPublicId: String,
        conversationId: String,
        limit: Long = 500,
    ): List<SkyNativeDecryptedMlsMessage> {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "legacy_history_account_id_invalid"
        }
        require(UUID_PATTERN.matches(conversationId)) {
            "legacy_history_conversation_id_invalid"
        }
        require(limit in 1..500) { "legacy_history_limit_invalid" }
        val existing = existingDatabase(accountPublicId) ?: return emptyList()
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("legacy_history_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(
                masterKey, accountPublicId, existing.deviceId,
            )
            val frame = SkyNativeMlsNative.loadConversationMessages(
                existing.file.absolutePath,
                storageKey,
                conversationId,
                limit,
            )
            return SkyNativeMlsHistoryFrame.decodeAndErase(frame)
        } finally {
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    private fun existingDatabase(accountPublicId: String): ExistingDatabase? {
        val identity = identities.read(accountPublicId) ?: return null
        val directory = File(app.noBackupFilesDir, "sky-mls-state-v1")
        if (!directory.exists() || !directory.isDirectory) return null
        val accountHashBytes = MessageDigest.getInstance("SHA-256")
            .digest(accountPublicId.toByteArray(Charsets.UTF_8))
        val accountHash = try {
            JavaBase64.getUrlEncoder().withoutPadding().encodeToString(accountHashBytes)
        } finally {
            accountHashBytes.fill(0)
        }
        val database = File(directory, "$accountHash-${identity.deviceId}.db")
        require(database.canonicalFile.parentFile == directory.canonicalFile) {
            "legacy_history_database_path_invalid"
        }
        if (!database.isFile || database.length() <= 0L) return null
        return ExistingDatabase(identity.deviceId, database)
    }

    private companion object {
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val UUID_PATTERN = Regex(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
        )
    }
}
