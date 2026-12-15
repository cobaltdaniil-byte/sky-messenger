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
}
