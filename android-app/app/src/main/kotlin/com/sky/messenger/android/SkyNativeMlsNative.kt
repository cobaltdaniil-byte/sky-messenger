package com.sky.messenger.android

/**
 * Narrow JNI boundary for the native OpenMLS SQLCipher provider.
 *
 * The current operation only inspects an existing encrypted store. It cannot
 * create, reset, delete, or migrate a user's database. The caller must pass a
 * short-lived per-device SQLCipher key and zero its ByteArray after the call.
 */
internal object SkyNativeMlsNative {
    init {
        System.loadLibrary("sky_native_mls")
    }

    @JvmStatic
    external fun inspectExistingStore(databasePath: String, sqlCipherKey: ByteArray): String

    /** Creates a brand-new encrypted database and fails without touching an existing path. */
    @JvmStatic
    external fun initializeNewStore(databasePath: String, sqlCipherKey: ByteArray): String

    /** Loads the persistent OpenMLS Ed25519 signer; creation is allowed only on first store initialization. */
    @JvmStatic
    external fun ensureSigningIdentity(databasePath: String, sqlCipherKey: ByteArray, allowCreate: Boolean): String

    /** Generates a device-bound OpenMLS KeyPackage and stores its private HPKE material in SQLCipher. */
    @JvmStatic
    external fun generateKeyPackage(
        databasePath: String,
        sqlCipherKey: ByteArray,
        signerCallback: Any,
        accountPublicId: String,
        deviceId: String,
        signingKeyFingerprint: String,
        signingPublicKey: ByteArray,
    ): ByteArray
    /** Creates an MLS group and returns the SKYMLS1 length-prefixed group/commit/welcome frame. */
    @JvmStatic
    external fun createGroupAndAddMember(
        databasePath: String,
        sqlCipherKey: ByteArray,
        signerCallback: Any,
        accountPublicId: String,
        deviceId: String,
        signingKeyFingerprint: String,
        signingPublicKey: ByteArray,
        recipientAccountPublicId: String,
        recipientDeviceId: String,
        recipientSigningKeyFingerprint: String,
        recipientSigningPublicKey: ByteArray,
        recipientKeyPackage: ByteArray,
    ): ByteArray

    /** Joins a local SQLCipher store from a recipient-only MLS Welcome. */
    @JvmStatic
    external fun joinGroupFromWelcome(
        databasePath: String,
        sqlCipherKey: ByteArray,
        welcome: ByteArray,
    ): ByteArray

    /** Joins Welcome and atomically stages its server ACK in SQLCipher. */
    @JvmStatic
    external fun joinGroupFromWelcomeAndStageAck(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String,
        deliveryId: String, messageDigest: String, welcome: ByteArray,
    ): ByteArray

    /** Encrypts application plaintext with the persisted MLS group and AndroidKeyStore signer. */
    @JvmStatic
    external fun encryptApplicationMessage(
        databasePath: String,
        sqlCipherKey: ByteArray,
        signerCallback: Any,
        groupId: ByteArray,
        plaintext: ByteArray,
    ): ByteArray

    /** Encrypts and atomically stages a send with the MLS ratchet update. */
    @JvmStatic
    external fun encryptApplicationMessageAndStageOutbox(
        databasePath: String,
        sqlCipherKey: ByteArray,
        signerCallback: Any,
        conversationId: String,
        clientMessageId: String,
        senderPublicId: String,
        createdAt: Long,
        groupId: ByteArray,
        plaintext: ByteArray,
    ): ByteArray

    /** Loads the oldest staged outgoing messages as one strict SKYO1 frame. */
    @JvmStatic
    external fun loadPendingMlsOutgoingMessages(
        databasePath: String,
        sqlCipherKey: ByteArray,
        conversationId: String,
    ): ByteArray

    /** Promotes a server-accepted outbox item to local history and removes its queue row. */
    @JvmStatic
    external fun completePendingMlsOutgoingMessage(
        databasePath: String,
        sqlCipherKey: ByteArray,
        conversationId: String,
        clientMessageId: String,
    ): Boolean

    /** Authenticates/decrypts one MLS application message. Caller must erase plaintext. */
    @JvmStatic
    external fun decryptApplicationMessage(
        databasePath: String,
        sqlCipherKey: ByteArray,
        groupId: ByteArray,
        ciphertext: ByteArray,
    ): ByteArray

    /** Extracts authenticated current-epoch MLS sender credential metadata (SKYA1); not used in live receive yet. */
    @JvmStatic
    external fun decryptApplicationMessageWithSenderFrame(
        databasePath: String,
        sqlCipherKey: ByteArray,
        groupId: ByteArray,
        ciphertext: ByteArray,
    ): ByteArray

    /** Processes and atomically stages an incoming application message for device validation. */
    @JvmStatic
    external fun processApplicationMessageIntoPendingValidation(
        databasePath: String,
        sqlCipherKey: ByteArray,
        groupId: ByteArray,
        conversationId: String,
        deliveryId: String,
        clientMessageId: String,
        messageDigest: String,
        createdAt: Long,
        ciphertext: ByteArray,
    ): Boolean

    /** Loads one exact pending delivery frame, or an empty array when absent. */
    @JvmStatic
    external fun loadPendingMlsValidation(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String, deliveryId: String,
    ): ByteArray

    /** Lists delivery IDs already validated locally but not yet deleted after ACK. */
    @JvmStatic
    external fun loadPendingMlsValidationAckIds(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String,
    ): ByteArray

    /** Lists Welcome deliveries whose server ACK still needs retry. */
    @JvmStatic
    external fun loadPendingMlsWelcomeAckIds(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String,
    ): ByteArray

    /** Reads the SHA-256 digest for one exact pending Welcome ACK ID. */
    @JvmStatic
    external fun loadPendingMlsWelcomeAckDigest(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String, deliveryId: String,
    ): ByteArray

    /** Marks a Welcome ACK complete while retaining a replay marker. */
    @JvmStatic
    external fun markPendingMlsWelcomeAckAcknowledged(
        databasePath: String, sqlCipherKey: ByteArray,
        conversationId: String, deliveryId: String, messageDigest: String,
    ): Boolean

    @JvmStatic
    external fun markPendingMlsValidationValidated(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String,
        deliveryId: String, messageDigest: String, senderPublicId: String,
    ): Boolean

    @JvmStatic
    external fun rejectPendingMlsValidation(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String,
        deliveryId: String, messageDigest: String, failureCode: String,
    ): Boolean

    @JvmStatic
    external fun deletePendingMlsValidationAfterAck(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String, deliveryId: String,
    ): Boolean

    /** Saves an immutable conversation-to-MLS-group binding inside SQLCipher. */
    @JvmStatic
    external fun saveConversationGroupMapping(
        databasePath: String,
        sqlCipherKey: ByteArray,
        conversationId: String,
        groupId: ByteArray,
    ): Boolean

    /** Returns the serialized MLS GroupId, or null when no binding exists. */
    @JvmStatic
    external fun loadConversationGroupMapping(
        databasePath: String,
        sqlCipherKey: ByteArray,
        conversationId: String,
    ): ByteArray?

    /** Saves authenticated plaintext in the device's encrypted SQLCipher history. */
    @JvmStatic
    external fun saveConversationMessage(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String,
        clientMessageId: String, senderPublicId: String, createdAt: Long, plaintext: ByteArray,
    ): Boolean

    /** Loads up to 500 encrypted-at-rest messages as a SKYH1 binary frame. */
    @JvmStatic
    external fun loadConversationMessages(
        databasePath: String, sqlCipherKey: ByteArray, conversationId: String, limit: Long,
    ): ByteArray

    /** Verifies an untrusted KeyPackage's OpenMLS signature and SKY device credential. */
    @JvmStatic
    external fun validateKeyPackage(
        encodedKeyPackage: ByteArray,
        accountPublicId: String,
        deviceId: String,
        signingKeyFingerprint: String,
        signingPublicKey: ByteArray,
    ): Boolean
}
