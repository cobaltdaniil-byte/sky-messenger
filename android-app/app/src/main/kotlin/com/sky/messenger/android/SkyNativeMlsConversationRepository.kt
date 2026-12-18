package com.sky.messenger.android

import android.content.Context
import java.util.UUID

/**
 * Read-only compatibility bridge for messages from the old local SQLCipher
 * history. This class has no MLS send, receive, group, KeyPackage or transport
 * operations. New conversations always use the Cloud Chat repository.
 */
internal data class SkyNativeDecryptedMlsMessage(
    val clientMessageId: String,
    val senderPublicId: String,
    val text: String,
    val createdAt: Long,
)

internal class SkyLegacyMlsHistoryRepository(context: Context) {
    private val stores = SkyNativeMlsStoreManager(context.applicationContext)

    fun loadExistingLocalHistory(
        accountPublicId: String,
        conversationId: String,
    ): List<SkyNativeDecryptedMlsMessage> {
        require(accountPublicId.matches(Regex("^(1|[0-9]{9})$"))) {
            "legacy_history_account_id_invalid"
        }
        require(runCatching {
            UUID.fromString(conversationId).toString() == conversationId.lowercase()
        }.getOrDefault(false)) {
            "legacy_history_conversation_id_invalid"
        }
        return stores.loadExistingConversationMessages(accountPublicId, conversationId, 500)
    }
}
