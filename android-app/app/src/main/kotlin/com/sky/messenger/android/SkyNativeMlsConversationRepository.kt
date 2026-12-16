package com.sky.messenger.android

import android.content.Context
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.UUID

internal data class SkyNativeMlsOutgoingMessage(
    val clientMessageId: String,
    val delivery: SkyNativeMlsSendResult,
)

internal data class SkyNativeDecryptedMlsMessage(
    val clientMessageId: String,
    val senderPublicId: String,
    val text: String,
    val createdAt: Long,
)

internal class SkyNativeMlsConversationRepository(context: Context) {
    private val app = context.applicationContext
    private val stores = SkyNativeMlsStoreManager(app)
    private val keyPackages = SkyNativeMlsKeyPackageRepository(app)
    private val transport = SkyNativeMlsTransportRepository(app)
    private val preferences = app.getSharedPreferences("sky_native_mls_delivery_v1", Context.MODE_PRIVATE)

    /**
     * Establishes the first direct MLS epoch using an already-published,
     * authenticated recipient KeyPackage. It never publishes a local package.
     */
    fun establishDirectGroup(
        accountPublicId: String,
        conversation: SkyNativeConversation,
    ) {
        require(conversation.kind == "direct") { "mls_direct_conversation_required" }
        val recipientPublicId = conversation.otherPublicId
            ?: throw IllegalStateException("mls_recipient_public_id_missing")
        val existing = stores.loadConversationGroupMapping(accountPublicId, conversation.id)
        if (existing != null) {
            existing.fill(0)
            return
        }

        val descriptor = keyPackages.list(conversation.id)
            .firstOrNull { it.ownerPublicId == recipientPublicId }
            ?: throw SkyNativeMlsKeyPackageException("mls_recipient_key_package_unavailable")
        val claimed = keyPackages.claim(accountPublicId, conversation.id, descriptor.packageId)
        var frame: ByteArray? = null
        var bootstrap: SkyNativeMlsGroupBootstrap? = null
        try {
            frame = stores.createGroupAndAddMember(accountPublicId, claimed)
            bootstrap = SkyNativeMlsGroupBootstrap.decodeAndErase(frame)
            frame = null
            // A one-member creator group has no pre-existing remote members to
            // receive its Commit. The Welcome carries the resulting epoch to
            // the new member and is routed only to the claimed package owner.
            transport.sendDelivery(
                accountPublicId = accountPublicId,
                conversationId = conversation.id,
                packetType = "welcome",
                clientMessageId = UUID.randomUUID().toString(),
                payload = bootstrap.welcome,
                welcome = SkyNativeMlsWelcomeRouting(recipientPublicId, descriptor.packageId),
            )
            stores.saveConversationGroupMapping(accountPublicId, conversation.id, bootstrap.groupId)
        } finally {
            claimed.payload.fill(0)
            frame?.fill(0)
            bootstrap?.commit?.fill(0)
            bootstrap?.welcome?.fill(0)
            bootstrap?.groupId?.fill(0)
        }
    }

    /** Encrypts locally before handing only MLS ciphertext to the existing VDS transport. */
    fun sendText(
        accountPublicId: String,
        conversation: SkyNativeConversation,
        text: String,
    ): SkyNativeMlsOutgoingMessage {
        require(text.isNotBlank()) { "mls_message_empty" }
        val plaintext = text.toByteArray(Charsets.UTF_8)
        var groupId: ByteArray? = null
        var ciphertext: ByteArray? = null
        try {
            groupId = stores.loadConversationGroupMapping(accountPublicId, conversation.id)
                ?: throw SkyNativeMlsKeyPackageException("mls_conversation_not_initialized")
            ciphertext = stores.encryptApplicationMessage(accountPublicId, groupId, plaintext)
            val clientMessageId = UUID.randomUUID().toString()
            val delivery = transport.sendDelivery(
                accountPublicId = accountPublicId,
                conversationId = conversation.id,
                packetType = "application",
                clientMessageId = clientMessageId,
                payload = ciphertext,
            )
            // Persist only after the existing transport confirms acceptance.
            stores.saveConversationMessage(
                accountPublicId, conversation.id, clientMessageId, accountPublicId,
                System.currentTimeMillis(), plaintext,
            )
            return SkyNativeMlsOutgoingMessage(clientMessageId, delivery)
        } finally {
            plaintext.fill(0)
            groupId?.fill(0)
            ciphertext?.fill(0)
        }
    }

    /**
     * Receives and authenticates a page of MLS deliveries. Unknown control
     * packets are left unacknowledged rather than silently discarded.
     */
    fun receive(
        accountPublicId: String,
        conversation: SkyNativeConversation,
        limit: Int = 25,
    ): List<SkyNativeDecryptedMlsMessage> {
        val cursorKey = accountPublicId + ":" + conversation.id
        val after = preferences.getString(cursorKey, "0:") ?: "0:"
        val page = transport.pollDeliveries(accountPublicId, conversation.id, after, limit)
        val decoded = ArrayList<SkyNativeDecryptedMlsMessage>()
        try {
            for (delivery in page.deliveries) {
                try {
                    when (delivery.type) {
                        "welcome" -> {
                            val groupId = stores.joinGroupFromWelcome(accountPublicId, delivery.payload)
                            try {
                                stores.saveConversationGroupMapping(accountPublicId, conversation.id, groupId)
                            } finally {
                                groupId.fill(0)
                            }
                        }
                        "application" -> {
                            val groupId = stores.loadConversationGroupMapping(accountPublicId, conversation.id)
                                ?: throw SkyNativeMlsKeyPackageException("mls_conversation_not_initialized")
                            val plaintext = try {
                                stores.decryptApplicationMessage(accountPublicId, groupId, delivery.payload)
                            } finally {
                                groupId.fill(0)
                            }
                            try {
                                val messageText = Charsets.UTF_8.newDecoder()
                                    .onMalformedInput(CodingErrorAction.REPORT)
                                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                                    .decode(ByteBuffer.wrap(plaintext))
                                    .toString()
                                // Persist the authenticated plaintext before acknowledging its delivery.
                                stores.saveConversationMessage(
                                    accountPublicId, conversation.id, delivery.clientMessageId,
                                    delivery.senderPublicId, delivery.createdAt, plaintext,
                                )
                                decoded += SkyNativeDecryptedMlsMessage(
                                    delivery.clientMessageId,
                                    delivery.senderPublicId,
                                    messageText,
                                    delivery.createdAt,
                                )
                            } finally {
                                plaintext.fill(0)
                            }
                        }
                        else -> throw SkyNativeMlsTransportException("mls_control_packet_processing_not_available")
                    }
                    transport.acknowledgeDelivery(accountPublicId, conversation.id, delivery.deliveryId)
                } finally {
                    delivery.payload.fill(0)
                }
            }
            page.nextCursor?.let { preferences.edit().putString(cursorKey, it).apply() }
            // Reload from SQLCipher so the same screen path restores old history
            // after process death; the cursor is only a transport optimization.
            return stores.loadConversationMessages(accountPublicId, conversation.id, 500)
        } catch (error: Exception) {
            decoded.clear()
            throw error
        } finally {
            page.deliveries.forEach { it.payload.fill(0) }
        }
    }
}
