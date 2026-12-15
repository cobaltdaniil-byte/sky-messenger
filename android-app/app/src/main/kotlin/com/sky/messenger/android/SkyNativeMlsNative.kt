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
}

    /** Verifies an untrusted KeyPackage's OpenMLS signature and SKY device credential. */
    @JvmStatic
    external fun validateKeyPackage(
        encodedKeyPackage: ByteArray,
        accountPublicId: String,
        deviceId: String,
        signingKeyFingerprint: String,
        signingPublicKey: ByteArray,
    ): Boolean
