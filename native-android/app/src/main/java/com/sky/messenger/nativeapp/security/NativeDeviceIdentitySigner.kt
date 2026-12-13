package com.sky.messenger.nativeapp.security

import java.security.MessageDigest

/**
 * Synchronous signing boundary used by the native Android client.
 *
 * Implementations must keep private-key material inside Android Keystore.
 * Only the public key and resulting signatures may leave the implementation.
 */
interface NativeDeviceIdentitySigner {
    fun publicKey(): ByteArray
    fun sign(payload: ByteArray): ByteArray

    fun fingerprintBase64Url(): String {
        val rawPublicKey = publicKey()
        return try {
            val digest = MessageDigest.getInstance("SHA-256").digest(rawPublicKey)
            try {
                NativeBase64Url.encode(digest)
            } finally {
                digest.fill(0)
            }
        } finally {
            rawPublicKey.fill(0)
        }
    }
}

/**
 * Native adapter over the account/device-scoped, non-exportable AndroidKeyStore key.
 * It deliberately exposes no key-export operation.
 */
class AndroidKeyStoreDeviceIdentitySigner(
    private val keyStore: SkyDeviceSigningKeyStore,
    private val scope: NativeDeviceKeyScope,
    private val handle: NativeDeviceSigningHandle,
) : NativeDeviceIdentitySigner {
    override fun publicKey(): ByteArray = keyStore.publicKey(scope, handle)

    override fun sign(payload: ByteArray): ByteArray = keyStore.sign(scope, handle, payload)
}

/** Canonical unpadded base64url encoding shared with the SKY TypeScript client. */
internal object NativeBase64Url {
    fun encode(bytes: ByteArray): String =
        java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}
