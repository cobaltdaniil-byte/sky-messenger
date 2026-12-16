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
    private val credentialValidation = SkyNativeMlsCredentialValidationRepository(app)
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
        val decoded = ArrayList<SkyNativeDecryptedMlsMessage>()
        try {
            // Recover rows where the server ACK may have succeeded but the app
            // died before deleting the local state=1 row.
            while (true) {
                val ackIds = stores.loadPendingMlsValidationAckIds(accountPublicId, conversation.id)
                if (ackIds.isEmpty()) break
                for (deliveryId in ackIds) {
                    val ack = transport.acknowledgeDelivery(accountPublicId, conversation.id, deliveryId)
                    if (!ack.optBoolean("ok", false)) {
                        throw SkyNativeMlsTransportException("mls_delivery_ack_not_confirmed")
                    }
                    stores.deletePendingMlsValidationAfterAck(accountPublicId, conversation.id, deliveryId)
                }
            }

            val after = preferences.getString(cursorKey, "0:") ?: "0:"
            val page = transport.pollDeliveries(accountPublicId, conversation.id, after, limit)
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
                                transport.acknowledgeDelivery(accountPublicId, conversation.id, delivery.deliveryId)
                            }
                            "application" -> receiveApplicationDelivery(accountPublicId, conversation, delivery)
                            else -> throw SkyNativeMlsTransportException(
                                "mls_control_packet_processing_not_available",
                            )
                        }
                    } finally {
                        delivery.payload.fill(0)
                    }
                }
                page.nextCursor?.let { preferences.edit().putString(cursorKey, it).apply() }
            } finally {
                page.deliveries.forEach { it.payload.fill(0) }
            }

            // The UI always reloads from SQLCipher; network polling is only the
            // mechanism for advancing the local, authenticated message history.
            return stores.loadConversationMessages(accountPublicId, conversation.id, 500)
        } catch (error: Exception) {
            decoded.clear()
            throw error
        }
    }

    private fun receiveApplicationDelivery(
        accountPublicId: String,
        conversation: SkyNativeConversation,
        delivery: SkyNativeMlsDelivery,
    ) {
        var pending = stores.loadPendingMlsValidation(
            accountPublicId, conversation.id, delivery.deliveryId,
        )
        if (pending == null) {
            val groupId = stores.loadConversationGroupMapping(accountPublicId, conversation.id)
                ?: throw SkyNativeMlsKeyPackageException("mls_conversation_not_initialized")
            try {
                // processMessage(), ratchet persistence and the pending row are
                // committed atomically inside native SQLCipher storage.
                stores.processApplicationMessageIntoPendingValidation(
                    accountPublicId,
                    conversation.id,
                    groupId,
                    delivery.deliveryId,
                    delivery.clientMessageId,
                    delivery.digest,
                    delivery.createdAt,
                    delivery.payload,
                )
            } finally {
                groupId.fill(0)
            }
            pending = stores.loadPendingMlsValidation(
                accountPublicId, conversation.id, delivery.deliveryId,
            ) ?: throw SkyNativeMlsTransportException("mls_pending_validation_record_missing")
        }

        val record = pending
        try {
            if (record.deliveryId != delivery.deliveryId ||
                record.clientMessageId != delivery.clientMessageId ||
                record.messageDigest != delivery.digest ||
                record.createdAt != delivery.createdAt ||
                record.conversationId != conversation.id) {
                throw SkyNativeMlsTransportException("mls_pending_validation_delivery_mismatch")
            }

            val senderPublicId = SkyNativeMlsSenderCredentialIdentity.accountPublicId(
                record.credentialIdentity,
                record.signaturePublicKey,
            )
            when (record.state) {
                0 -> {
                    if (senderPublicId != delivery.senderPublicId) {
                        stores.rejectPendingMlsValidation(
                            accountPublicId, conversation.id, delivery.deliveryId,
                            delivery.digest, "delivery_sender_mismatch",
                        )
                        throw SkyNativeMlsCredentialValidationException("mls_delivery_sender_mismatch")
                    }
                    val valid = credentialValidation.validate(
                        accountPublicId,
                        listOf(
                            SkyNativeMlsCredentialWithKey(
                                record.credentialIdentity,
                                record.signaturePublicKey,
                            ),
                        ),
                    )
                    if (!valid) {
                        stores.rejectPendingMlsValidation(
                            accountPublicId, conversation.id, delivery.deliveryId,
                            delivery.digest, "credential_rejected",
                        )
                        throw SkyNativeMlsCredentialValidationException("mls_credential_rejected")
                    }
                    stores.markPendingMlsValidationValidated(
                        accountPublicId, conversation.id, delivery.deliveryId,
                        delivery.digest, senderPublicId,
                    )
                }
                1 -> Unit
                2 -> throw SkyNativeMlsCredentialValidationException(
                    SkyNativeMlsCredentialValidationFailure.fromStored(record.failureCode),
                )
                else -> throw SkyNativeMlsTransportException("mls_pending_validation_state_invalid")
            }

            // State=1 means the message is already visible in SQLCipher history.
            // Delete the pending row only after the idempotent server ACK succeeds.
            val ack = transport.acknowledgeDelivery(
                accountPublicId, conversation.id, delivery.deliveryId,
            )
            if (!ack.optBoolean("ok", false)) {
                throw SkyNativeMlsTransportException("mls_delivery_ack_not_confirmed")
            }
            stores.deletePendingMlsValidationAfterAck(
                accountPublicId, conversation.id, delivery.deliveryId,
            )
        } finally {
            record.close()
        }
    }
}
