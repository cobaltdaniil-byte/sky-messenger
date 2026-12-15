package com.sky.messenger.android

/**
 * JNI entry point for the pinned OPAQUE 1.1.0 Rust implementation.
 * This is a cryptographic library call, not a WebView/Capacitor bridge.
 */
internal object SkyOpaqueNative {
    init {
        System.loadLibrary("sky_opaque")
    }

    @JvmStatic
    external fun invoke(operation: String, payloadJson: String): String
}
