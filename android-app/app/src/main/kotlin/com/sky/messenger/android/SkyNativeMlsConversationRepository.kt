package com.sky.messenger.android

import android.content.Context
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.UUID

internal data class SkyNativeMlsOutgoingMessage(
    val clientMessageId: String,
    val delivery: SkyNativeMlsSendResult,
)

internal data class SkyNativeMlsReceiveResult(
    val messages: List<SkyNativeDecryptedMlsMessage>,
    val quarantinedCount: Int,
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
     * Opens only an already-existing local SQLCipher history database.
     * This method performs no network calls, MLS ratchet operations, key-package
     * publication, Welcome processing, or database initialization.
     */
    fun loadExistingLocalHistory(
        accountPublicId: String,
        conversationId: String,
    ): List<SkyNativeDecryptedMlsMessage> {
        require(accountPublicId.matches(Regex("^(1|[0-9]{9})$"))) {
            "native_mls_account_public_id_invalid"
        }
        require(runCatching { UUID.fromString(conversationId).toString() == conversationId.lowercase() }.getOrDefault(false)) {
            "mls_conversation_id_invalid"
        }
        if (!stores.hasExistingStore(accountPublicId)) return emptyList()
        return stores.loadConversationMessages(accountPublicId, conversationId, 500)
    }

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
        // Never advance the sender ratchet for a new message while an older
        // ciphertext is still awaiting idempotent transport acceptance.
        flushPendingOutgoing(accountPublicId, conversation.id)

        val clientMessageId = UUID.randomUUID().toString()
        val createdAt = System.currentTimeMillis()
        val plaintext = text.toByteArray(Charsets.UTF_8)
        var groupId: ByteArray? = null
        var ciphertext: ByteArray? = null
        try {
            groupId = stores.loadConversationGroupMapping(accountPublicId, conversation.id)
                ?: throw SkyNativeMlsKeyPackageException("mls_conversation_not_initialized")
            // Ratchet advancement and outbox persistence are one SQLCipher transaction.
            ciphertext = stores.encryptApplicationMessageAndStageOutbox(
                accountPublicId, conversation.id, clientMessageId, accountPublicId,
                createdAt, groupId, plaintext,
            )
            val delivery = transport.sendDelivery(
                accountPublicId = accountPublicId,
                conversationId = conversation.id,
                packetType = "application",
                clientMessageId = clientMessageId,
                payload = ciphertext,
            )
            // The completion transaction moves plaintext into local history and
            // removes the queue row only after the server's acceptance response.
            stores.completePendingMlsOutgoingMessage(
                accountPublicId, conversation.id, clientMessageId,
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
    ): SkyNativeMlsReceiveResult {
        val cursorKey = accountPublicId + ":" + conversation.id
        var quarantinedCount = 0

        // Resume persisted ciphertexts before polling more deliveries or
        // encrypting later messages; each retry reuses its original ID and bytes.
        flushPendingOutgoing(accountPublicId, conversation.id)

        // Recover joined Welcomes first. Group state, mapping and the pending
        // ACK marker were committed together; acknowledged markers are retained
        // to make replayed poll pages idempotent.
        while (true) {
            val welcomeAckIds = stores.loadPendingMlsWelcomeAckIds(accountPublicId, conversation.id)
            if (welcomeAckIds.isEmpty()) break
            for (deliveryId in welcomeAckIds) {
                val ack = transport.acknowledgeDelivery(accountPublicId, conversation.id, deliveryId)
                if (!ack.optBoolean("ok", false)) {
                    throw SkyNativeMlsTransportException("mls_delivery_ack_not_confirmed")
                }
                val digestBytes = stores.loadPendingMlsWelcomeAckDigest(
                    accountPublicId, conversation.id, deliveryId,
                )
                val digest = try {
                    String(digestBytes, Charsets.US_ASCII)
                } finally {
                    digestBytes.fill(0)
                }
                stores.markPendingMlsWelcomeAckAcknowledged(
                    accountPublicId, conversation.id, deliveryId, digest,
                )
            }
        }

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
                            val groupId = stores.joinGroupFromWelcomeAndStageAck(
                                accountPublicId, conversation.id, delivery.deliveryId,
                                delivery.digest, delivery.payload,
                            )
                            try {
                                val ack = transport.acknowledgeDelivery(
                                    accountPublicId, conversation.id, delivery.deliveryId,
                                )
                                if (!ack.optBoolean("ok", false)) {
                                    throw SkyNativeMlsTransportException("mls_delivery_ack_not_confirmed")
                                }
                                stores.markPendingMlsWelcomeAckAcknowledged(
                                    accountPublicId, conversation.id, delivery.deliveryId, delivery.digest,
                                )
                            } finally {
                                groupId.fill(0)
                            }
                        }
                        "application" -> {
                            if (!receiveApplicationDelivery(accountPublicId, conversation, delivery)) {
                                // The delivery remains unacknowledged and quarantined locally.
                                // Advancing the page cursor prevents one rejected sender
                                // from blocking unrelated messages in this conversation.
                                quarantinedCount += 1
                            }
                        }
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

        // Always reload from SQLCipher; network polling only advances the
        // authenticated local message history.
        return SkyNativeMlsReceiveResult(
            stores.loadConversationMessages(accountPublicId, conversation.id, 500),
            quarantinedCount,
        )
    }


    /**
     * Retries durable sender outbox entries in ratchet order. A failure leaves
     * the current and later rows intact; previously accepted rows are completed
     * atomically into history. No plaintext is sent over the transport.
     */
    private fun flushPendingOutgoing(accountPublicId: String, conversationId: String) {
        while (true) {
            val pending = stores.loadPendingMlsOutgoingMessages(accountPublicId, conversationId)
            if (pending.isEmpty()) return
            try {
                for (item in pending) {
                    try {
                        transport.sendDelivery(
                            accountPublicId = accountPublicId,
                            conversationId = conversationId,
                            packetType = "application",
                            clientMessageId = item.clientMessageId,
                            payload = item.ciphertext,
                        )
                        stores.completePendingMlsOutgoingMessage(
                            accountPublicId, conversationId, item.clientMessageId,
                        )
                    } finally {
                        item.erase()
                    }
                }
            } finally {
                // erase() is deliberately idempotent for rows already processed.
                pending.forEach { it.erase() }
            }
        }
    }

    private fun receiveApplicationDelivery(
        accountPublicId: String,
        conversation: SkyNativeConversation,
        delivery: SkyNativeMlsDelivery,
    ): Boolean {
        var pending = stores.loadPendingMlsValidation(
            accountPublicId, conversation.id, delivery.deliveryId,
        )
        if (pending == null) {
            val groupId = stores.loadConversationGroupMapping(accountPublicId, conversation.id)
                ?: throw SkyNativeMlsKeyPackageException("mls_conversation_not_initialized")
            try {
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

            val senderPublicId = try {
                SkyNativeMlsSenderCredentialIdentity.accountPublicId(
                    record.credentialIdentity,
                    record.signaturePublicKey,
                )
            } catch (_: Exception) {
                stores.rejectPendingMlsValidation(
                    accountPublicId, conversation.id, delivery.deliveryId,
                    delivery.digest, "invalid_credential_identity",
                )
                return false
            }

            when (record.state) {
                0 -> {
                    if (senderPublicId != delivery.senderPublicId) {
                        stores.rejectPendingMlsValidation(
                            accountPublicId, conversation.id, delivery.deliveryId,
                            delivery.digest, "delivery_sender_mismatch",
                        )
                        return false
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
                        return false
                    }
                    stores.markPendingMlsValidationValidated(
                        accountPublicId, conversation.id, delivery.deliveryId,
                        delivery.digest, senderPublicId,
                    )
                }
                1 -> Unit
                // Previously rejected records remain quarantined. They are never
                // promoted to history or acknowledged, but they no longer block
                // newer deliveries after the page cursor advances.
                2 -> return false
                else -> throw SkyNativeMlsTransportException("mls_pending_validation_state_invalid")
            }

            val ack = transport.acknowledgeDelivery(
                accountPublicId, conversation.id, delivery.deliveryId,
            )
            if (!ack.optBoolean("ok", false)) {
                throw SkyNativeMlsTransportException("mls_delivery_ack_not_confirmed")
            }
            stores.deletePendingMlsValidationAfterAck(
                accountPublicId, conversation.id, delivery.deliveryId,
            )
            return true
        } finally {
            record.close()
        }
    }

}
