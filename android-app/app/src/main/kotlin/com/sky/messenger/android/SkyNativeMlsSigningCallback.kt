package com.sky.messenger.android

/**
 * JNI callback for OpenMLS signing. It resolves the persisted account/device
 * handle for each operation and delegates directly to AndroidKeyStore.
 * The private key is never copied into Rust or application-managed storage.
 */
internal class SkyNativeMlsSigningCallback(
    private val accountPublicId: String,
    private val identityStore: SkyNativeDeviceIdentityStore,
    private val keyStore: SkyDeviceSigningKeyStore,
    expectedRegisteredPublicKey: ByteArray,
) {
    init {
        require(expectedRegisteredPublicKey.size == 32) {
            "mls_registered_device_public_key_invalid"
        }
        val identity = identityStore.read(accountPublicId)
            ?: throw IllegalStateException("mls_registered_device_identity_missing")
        val actual = keyStore.publicKey(
            NativeDeviceKeyScope(accountPublicId, identity.deviceId),
            identity.handle,
        )
        try {
            check(actual.contentEquals(expectedRegisteredPublicKey)) {
                "mls_registered_device_public_key_mismatch"
            }
        } finally {
            actual.fill(0)
        }
    }

    /** Called synchronously by the native OpenMLS Signer adapter. */
    fun sign(payload: ByteArray): ByteArray {
        require(payload.isNotEmpty() && payload.size <= MAX_SIGNED_PAYLOAD_BYTES) {
            "mls_signing_payload_invalid"
        }
        val identity = identityStore.read(accountPublicId)
            ?: throw IllegalStateException("mls_registered_device_identity_missing")
        return keyStore.sign(
            NativeDeviceKeyScope(accountPublicId, identity.deviceId),
            identity.handle,
            payload,
        )
    }

    private companion object {
        const val MAX_SIGNED_PAYLOAD_BYTES = 64 * 1024
    }
}
