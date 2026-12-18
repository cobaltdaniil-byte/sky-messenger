package com.sky.messenger.android

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.Base64 as JavaBase64

internal data class SkyNativeMlsStoreStatus(
    val databasePath: String,
    val created: Boolean,
    val ciphersuite: Int,
    val storage: String,
)

/**
 * Account/device-scoped OpenMLS SQLCipher store bootstrap.
 *
 * The account master key is restored from its existing AndroidKeyStore-backed
 * envelope, combined with the registered device UUID using HKDF, and erased
 * immediately. Existing database files are only inspected; they are never
 * recreated, truncated, reset, or deleted after an open failure.
 */
internal class SkyNativeMlsStoreManager(context: Context) {
    private val app = context.applicationContext
    private val auth = SkyNativeAuthRepository(app)
    private val identities = SkyNativeDeviceIdentityStore(app)
    private val deviceRegistration = SkyNativeDeviceRegistrationRepository(app)
    private val deviceKeys = SkyDeviceSigningKeyStore()

    private data class ExistingDatabase(val deviceId: String, val file: File)

    /**
     * Read-only existence check for legacy local history. Unlike ensureReady(),
     * this never creates a directory/database, derives a storage key, or opens
     * an AndroidKeyStore alias. Cloud-only accounts therefore stay cloud-only.
     */
    @Synchronized
    fun hasExistingStore(accountPublicId: String): Boolean {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "native_mls_account_public_id_invalid"
        }
        return existingDatabase(accountPublicId) != null
    }

    /**
     * Resolve only an already-present database file. This helper never creates
     * directories, files, AndroidKeyStore aliases or SQLCipher state.
     */
    private fun existingDatabase(accountPublicId: String): ExistingDatabase? {
        val identity = identities.read(accountPublicId) ?: return null
        val directory = File(app.noBackupFilesDir, "sky-mls-state-v1")
        if (!directory.exists() || !directory.isDirectory) return null
        val accountHash = MessageDigest.getInstance("SHA-256")
            .digest(accountPublicId.toByteArray(Charsets.UTF_8))
            .let { digest ->
                try {
                    JavaBase64.getUrlEncoder().withoutPadding().encodeToString(digest)
                } finally {
                    digest.fill(0)
                }
            }
        val database = File(directory, "$accountHash-${identity.deviceId}.db")
        require(database.canonicalFile.parentFile == directory.canonicalFile) {
            "native_mls_database_path_invalid"
        }
        if (!database.isFile || database.length() <= 0L) return null
        return ExistingDatabase(identity.deviceId, database)
    }

    @Synchronized
    fun ensureReady(accountPublicId: String): SkyNativeMlsStoreStatus {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "native_mls_account_public_id_invalid"
        }
        val identity = identities.read(accountPublicId)
            ?: throw IllegalStateException("native_mls_device_identity_missing")
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("native_mls_account_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(
                masterKey,
                accountPublicId,
                identity.deviceId,
            )
            val directory = File(app.noBackupFilesDir, "sky-mls-state-v1")
            if (!directory.exists() && !directory.mkdirs()) {
                throw IllegalStateException("native_mls_storage_directory_unavailable")
            }
            if (!directory.isDirectory) {
                throw IllegalStateException("native_mls_storage_directory_invalid")
            }
            val accountHash = MessageDigest.getInstance("SHA-256")
                .digest(accountPublicId.toByteArray(Charsets.UTF_8))
                .let { digest ->
                    try {
                        JavaBase64.getUrlEncoder().withoutPadding().encodeToString(digest)
                    } finally {
                        digest.fill(0)
                    }
                }
            val database = File(directory, "$accountHash-${identity.deviceId}.db")
            if (database.canonicalFile.parentFile != directory.canonicalFile) {
                throw IllegalStateException("native_mls_database_path_invalid")
            }

            val response = if (database.exists()) {
                SkyNativeMlsNative.inspectExistingStore(database.absolutePath, storageKey)
            } else {
                SkyNativeMlsNative.initializeNewStore(database.absolutePath, storageKey)
            }
            val json = JSONObject(response)
            if (!json.optBoolean("ok", false)) {
                val error = json.optString("error", "native_mls_store_unavailable")
                throw IllegalStateException(error)
            }
            val ciphersuite = json.optInt("ciphersuite", -1)
            val storage = json.optString("storage")
            if (ciphersuite != 1 || storage != "sqlcipher") {
                throw IllegalStateException("native_mls_store_parameters_invalid")
            }
            val storeCreated = json.optBoolean("created", false)
            return SkyNativeMlsStoreStatus(
                databasePath = database.absolutePath,
                created = storeCreated,
                ciphersuite = ciphersuite,
                storage = storage,
            )
        } finally {
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    /**
     * Generates one device-bound KeyPackage. The registered AndroidKeyStore key
     * is revalidated before native signing; SQLCipher stores the HPKE private
     * material. The caller owns and must zero the returned TLS bytes.
     */
    @Synchronized
    fun generateKeyPackage(accountPublicId: String): ByteArray {
        val store = ensureReady(accountPublicId)
        val session = deviceRegistration.ensureRegistered(accountPublicId)
        val identity = identities.read(accountPublicId)
            ?: throw IllegalStateException("native_mls_device_identity_missing")
        check(identity.deviceId == session.deviceId) {
            "native_mls_registered_device_identity_mismatch"
        }

        val publicKey = deviceKeys.publicKey(
            NativeDeviceKeyScope(accountPublicId, identity.deviceId),
            identity.handle,
        )
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            val fingerprintBytes = MessageDigest.getInstance("SHA-256").digest(publicKey)
            val fingerprint = try {
                Base64.encodeToString(
                    fingerprintBytes,
                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                )
            } finally {
                fingerprintBytes.fill(0)
            }
            check(fingerprint == session.signingKeyFingerprint) {
                "native_mls_registered_signing_key_mismatch"
            }
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("native_mls_account_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(
                masterKey,
                accountPublicId,
                identity.deviceId,
            )
            val callback = SkyNativeMlsSigningCallback(
                accountPublicId = accountPublicId,
                readIdentity = { identities.read(accountPublicId) },
                readPublicKey = { current ->
                    deviceKeys.publicKey(
                        NativeDeviceKeyScope(accountPublicId, current.deviceId),
                        current.handle,
                    )
                },
                signWithKeyStore = { current, payload ->
                    deviceKeys.sign(
                        NativeDeviceKeyScope(accountPublicId, current.deviceId),
                        current.handle,
                        payload,
                    )
                },
                expectedRegisteredPublicKey = publicKey,
            )
            return SkyNativeMlsNative.generateKeyPackage(
                store.databasePath,
                storageKey,
                callback,
                accountPublicId,
                identity.deviceId,
                fingerprint,
                publicKey,
            )
        } finally {
            publicKey.fill(0)
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    /**
     * Creates a new local MLS group with one claimed remote device.
     * The returned SKYMLS1 frame contains group ID, Commit and recipient-only Welcome.
     * The caller must route the Welcome only to the claimed package owner.
     */
    @Synchronized
    fun createGroupAndAddMember(
        accountPublicId: String,
        recipient: SkyNativeMlsClaimedKeyPackage,
    ): ByteArray = withRegisteredSigner(accountPublicId) { store, identity, publicKey, fingerprint, storageKey, callback ->
        val recipientPublicKey = Base64.decode(
            recipient.descriptor.signingPublicKey,
            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
        )
        try {
            SkyNativeMlsNative.createGroupAndAddMember(
                store.databasePath,
                storageKey,
                callback,
                accountPublicId,
                identity.deviceId,
                fingerprint,
                publicKey,
                recipient.descriptor.ownerPublicId,
                recipient.descriptor.deviceId,
                recipient.descriptor.signingKeyFingerprint,
                recipientPublicKey,
                recipient.payload,
            )
        } finally {
            recipientPublicKey.fill(0)
        }
    }

    /** Atomically joins a Welcome, binds its conversation, and stages its server ACK. */
    @Synchronized
    fun joinGroupFromWelcomeAndStageAck(
        accountPublicId: String, conversationId: String, deliveryId: String,
        messageDigest: String, welcome: ByteArray,
    ): ByteArray = withStorageKey(accountPublicId) { store, storageKey ->
        SkyNativeMlsNative.joinGroupFromWelcomeAndStageAck(
            store.databasePath, storageKey, conversationId, deliveryId, messageDigest, welcome,
        )
    }

    /** Loads Welcome ACKs which must be retried after process/network interruption. */
    @Synchronized
    fun loadPendingMlsWelcomeAckIds(accountPublicId: String, conversationId: String): List<String> =
        withStorageKey(accountPublicId) { store, storageKey ->
            val frame = SkyNativeMlsNative.loadPendingMlsWelcomeAckIds(
                store.databasePath, storageKey, conversationId,
            )
            SkyNativeMlsPendingAckIdsFrame.decodeAndErase(frame)
        }

    /** Reads the stored digest for the exact Welcome delivery awaiting ACK. */
    @Synchronized
    fun loadPendingMlsWelcomeAckDigest(
        accountPublicId: String, conversationId: String, deliveryId: String,
    ): ByteArray = withStorageKey(accountPublicId) { store, storageKey ->
        SkyNativeMlsNative.loadPendingMlsWelcomeAckDigest(
            store.databasePath, storageKey, conversationId, deliveryId,
        )
    }

    /** Mark a Welcome delivery complete only after the VDS confirms its ACK. */
    @Synchronized
    fun markPendingMlsWelcomeAckAcknowledged(
        accountPublicId: String, conversationId: String, deliveryId: String, messageDigest: String,
    ) = withStorageKey(accountPublicId) { store, storageKey ->
        check(SkyNativeMlsNative.markPendingMlsWelcomeAckAcknowledged(
            store.databasePath, storageKey, conversationId, deliveryId, messageDigest,
        )) { "mls_welcome_ack_transition_failed" }
    }

    /** Encrypts one UTF-8 message using the account/device's persisted MLS group. */
    @Synchronized
    fun encryptApplicationMessage(
        accountPublicId: String,
        groupId: ByteArray,
        plaintext: ByteArray,
    ): ByteArray = withRegisteredSigner(accountPublicId) { store, _, _, _, storageKey, callback ->
        SkyNativeMlsNative.encryptApplicationMessage(
            store.databasePath, storageKey, callback, groupId, plaintext,
        )
    }

    /** Encrypts and stages ciphertext/plaintext atomically with the MLS sender ratchet. */
    @Synchronized
    fun encryptApplicationMessageAndStageOutbox(
        accountPublicId: String,
        conversationId: String,
        clientMessageId: String,
        senderPublicId: String,
        createdAt: Long,
        groupId: ByteArray,
        plaintext: ByteArray,
    ): ByteArray = withRegisteredSigner(accountPublicId) { store, _, _, _, storageKey, callback ->
        SkyNativeMlsNative.encryptApplicationMessageAndStageOutbox(
            store.databasePath, storageKey, callback, conversationId, clientMessageId,
            senderPublicId, createdAt, groupId, plaintext,
        )
    }

    /** Returns the oldest staged ciphertexts; each returned byte buffer must be erased. */
    @Synchronized
    fun loadPendingMlsOutgoingMessages(
        accountPublicId: String,
        conversationId: String,
    ): List<SkyNativeMlsPendingOutgoingMessage> = withStorageKey(accountPublicId) { store, storageKey ->
        val frame = SkyNativeMlsNative.loadPendingMlsOutgoingMessages(
            store.databasePath, storageKey, conversationId,
        )
        SkyNativeMlsOutgoingQueueFrame.decodeAndErase(frame)
    }

    /** Completes a staged send only after the VDS confirms acceptance. */
    @Synchronized
    fun completePendingMlsOutgoingMessage(
        accountPublicId: String,
        conversationId: String,
        clientMessageId: String,
    ) = withStorageKey(accountPublicId) { store, storageKey ->
        check(SkyNativeMlsNative.completePendingMlsOutgoingMessage(
            store.databasePath, storageKey, conversationId, clientMessageId,
        )) { "mls_outgoing_outbox_completion_failed" }
    }

    /** Decrypts one incoming MLS application message. Caller must erase returned plaintext. */
    @Synchronized
    fun decryptApplicationMessage(
        accountPublicId: String,
        groupId: ByteArray,
        ciphertext: ByteArray,
    ): ByteArray = withStorageKey(accountPublicId) { store, storageKey ->
        SkyNativeMlsNative.decryptApplicationMessage(
            store.databasePath, storageKey, groupId, ciphertext,
        )
    }

    /** Extracts an authenticated sender frame without changing live conversation handling. */
    fun decryptApplicationMessageWithSenderFrame(
        accountPublicId: String,
        groupId: ByteArray,
        ciphertext: ByteArray,
    ): ByteArray = withStorageKey(accountPublicId) { store, storageKey ->
        SkyNativeMlsNative.decryptApplicationMessageWithSenderFrame(
            store.databasePath, storageKey, groupId, ciphertext,
        )
    }

    /**
     * Advances the MLS ratchet and persists the pending sender-validation record
     * in one SQLCipher transaction. Not connected to the live receive loop yet.
     */
    @Synchronized
    fun processApplicationMessageIntoPendingValidation(
        accountPublicId: String,
        conversationId: String,
        groupId: ByteArray,
        deliveryId: String,
        clientMessageId: String,
        messageDigest: String,
        createdAt: Long,
        ciphertext: ByteArray,
    ) {
        require(ciphertext.isNotEmpty() && ciphertext.size <= 256 * 1024) {
            "mls_application_ciphertext_size_invalid"
        }
        withStorageKey(accountPublicId) { store, storageKey ->
            check(SkyNativeMlsNative.processApplicationMessageIntoPendingValidation(
                store.databasePath, storageKey, groupId, conversationId, deliveryId,
                clientMessageId, messageDigest, createdAt, ciphertext,
            )) { "mls_pending_validation_stage_failed" }
        }
    }

    @Synchronized
    fun loadPendingMlsValidation(
        accountPublicId: String,
        conversationId: String,
        deliveryId: String,
    ): SkyNativeMlsPendingValidation? = withStorageKey(accountPublicId) { store, storageKey ->
        val frame = SkyNativeMlsNative.loadPendingMlsValidation(
            store.databasePath, storageKey, conversationId, deliveryId,
        )
        SkyNativeMlsPendingValidationFrame.decodeAndErase(frame, conversationId)
    }

    @Synchronized
    fun loadPendingMlsValidationAckIds(
        accountPublicId: String,
        conversationId: String,
    ): List<String> = withStorageKey(accountPublicId) { store, storageKey ->
        val frame = SkyNativeMlsNative.loadPendingMlsValidationAckIds(
            store.databasePath, storageKey, conversationId,
        )
        SkyNativeMlsPendingAckIdsFrame.decodeAndErase(frame)
    }

    @Synchronized
    fun markPendingMlsValidationValidated(
        accountPublicId: String,
        conversationId: String,
        deliveryId: String,
        messageDigest: String,
        senderPublicId: String,
    ) = withStorageKey(accountPublicId) { store, storageKey ->
        check(SkyNativeMlsNative.markPendingMlsValidationValidated(
            store.databasePath, storageKey, conversationId, deliveryId,
            messageDigest, senderPublicId,
        )) { "mls_pending_validation_promotion_failed" }
    }

    @Synchronized
    fun rejectPendingMlsValidation(
        accountPublicId: String,
        conversationId: String,
        deliveryId: String,
        messageDigest: String,
        failureCode: String,
    ) = withStorageKey(accountPublicId) { store, storageKey ->
        check(SkyNativeMlsNative.rejectPendingMlsValidation(
            store.databasePath, storageKey, conversationId, deliveryId,
            messageDigest, failureCode,
        )) { "mls_pending_validation_rejection_failed" }
    }

    @Synchronized
    fun deletePendingMlsValidationAfterAck(
        accountPublicId: String,
        conversationId: String,
        deliveryId: String,
    ) = withStorageKey(accountPublicId) { store, storageKey ->
        check(SkyNativeMlsNative.deletePendingMlsValidationAfterAck(
            store.databasePath, storageKey, conversationId, deliveryId,
        )) { "mls_pending_validation_delete_failed" }
    }

    /** Saves the local immutable conversation-to-MLS-group binding. */
    @Synchronized
    fun saveConversationGroupMapping(accountPublicId: String, conversationId: String, groupId: ByteArray) {
        withStorageKey(accountPublicId) { store, storageKey ->
            check(SkyNativeMlsNative.saveConversationGroupMapping(
                store.databasePath, storageKey, conversationId, groupId,
            )) { "mls_conversation_group_mapping_save_failed" }
        }
    }

    /** Loads the local MLS group ID for a conversation, if it has been joined or created. */
    @Synchronized
    fun loadConversationGroupMapping(accountPublicId: String, conversationId: String): ByteArray? =
        withStorageKey(accountPublicId) { store, storageKey ->
            SkyNativeMlsNative.loadConversationGroupMapping(store.databasePath, storageKey, conversationId)
        }

    /** Persists only plaintext that has already passed MLS authentication or server acceptance. */
    @Synchronized
    fun saveConversationMessage(
        accountPublicId: String,
        conversationId: String,
        clientMessageId: String,
        senderPublicId: String,
        createdAt: Long,
        plaintext: ByteArray,
    ) {
        require(plaintext.isNotEmpty() && plaintext.size <= 64 * 1024) {
            "mls_history_message_invalid"
        }
        withStorageKey(accountPublicId) { store, storageKey ->
            check(SkyNativeMlsNative.saveConversationMessage(
                store.databasePath, storageKey, conversationId, clientMessageId,
                senderPublicId, createdAt, plaintext,
            )) { "mls_history_message_save_failed" }
        }
    }

    /**
     * Reads history only from a database file that already exists. Unlike
     * ensureReady()/withStorageKey(), this path cannot initialize or migrate
     * the store and never opens it with write access.
     */
    @Synchronized
    fun loadExistingConversationMessages(
        accountPublicId: String,
        conversationId: String,
        limit: Long = 500,
    ): List<SkyNativeDecryptedMlsMessage> {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "native_mls_account_public_id_invalid"
        }
        require(UUID_PATTERN.matches(conversationId)) { "mls_conversation_id_invalid" }
        require(limit in 1..500) { "mls_history_query_invalid" }
        val existing = existingDatabase(accountPublicId) ?: return emptyList()
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("native_mls_account_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(
                masterKey, accountPublicId, existing.deviceId,
            )
            val frame = SkyNativeMlsNative.loadConversationMessages(
                existing.file.absolutePath, storageKey, conversationId, limit,
            )
            return SkyNativeMlsHistoryFrame.decodeAndErase(frame)
        } finally {
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    /** Legacy alias kept read-only for callers that display old history. */
    @Synchronized
    fun loadConversationMessages(
        accountPublicId: String,
        conversationId: String,
        limit: Long = 500,
    ): List<SkyNativeDecryptedMlsMessage> =
        loadExistingConversationMessages(accountPublicId, conversationId, limit)

    private fun <T> withStorageKey(
        accountPublicId: String,
        action: (SkyNativeMlsStoreStatus, ByteArray) -> T,
    ): T {
        val store = ensureReady(accountPublicId)
        val identity = identities.read(accountPublicId)
            ?: throw IllegalStateException("native_mls_device_identity_missing")
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("native_mls_account_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(masterKey, accountPublicId, identity.deviceId)
            return action(store, storageKey)
        } finally {
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    private fun <T> withRegisteredSigner(
        accountPublicId: String,
        action: (
            SkyNativeMlsStoreStatus,
            StoredNativeDeviceIdentity,
            ByteArray,
            String,
            ByteArray,
            SkyNativeMlsSigningCallback,
        ) -> T,
    ): T {
        val store = ensureReady(accountPublicId)
        val session = deviceRegistration.ensureRegistered(accountPublicId)
        val identity = identities.read(accountPublicId)
            ?: throw IllegalStateException("native_mls_device_identity_missing")
        check(identity.deviceId == session.deviceId) {
            "native_mls_registered_device_identity_mismatch"
        }
        val publicKey = deviceKeys.publicKey(
            NativeDeviceKeyScope(accountPublicId, identity.deviceId), identity.handle,
        )
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            val fingerprintBytes = MessageDigest.getInstance("SHA-256").digest(publicKey)
            val fingerprint = try {
                Base64.encodeToString(
                    fingerprintBytes,
                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                )
            } finally {
                fingerprintBytes.fill(0)
            }
            check(fingerprint == session.signingKeyFingerprint) {
                "native_mls_registered_signing_key_mismatch"
            }
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("native_mls_account_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(masterKey, accountPublicId, identity.deviceId)
            val callback = SkyNativeMlsSigningCallback(
                accountPublicId = accountPublicId,
                readIdentity = { identities.read(accountPublicId) },
                readPublicKey = { current ->
                    deviceKeys.publicKey(
                        NativeDeviceKeyScope(accountPublicId, current.deviceId), current.handle,
                    )
                },
                signWithKeyStore = { current, payload ->
                    deviceKeys.sign(
                        NativeDeviceKeyScope(accountPublicId, current.deviceId), current.handle, payload,
                    )
                },
                expectedRegisteredPublicKey = publicKey,
            )
            return action(store, identity, publicKey, fingerprint, storageKey, callback)
        } finally {
            publicKey.fill(0)
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    private companion object {
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
    }
}
