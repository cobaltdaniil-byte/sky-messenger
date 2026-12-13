package com.sky.messenger.nativeapp.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec

data class NativeDeviceKeyScope(
    val accountPublicId: String,
    val deviceId: String,
)

data class NativeDeviceSigningHandle(
    val version: Int,
    val algorithm: String,
    val purpose: String,
    val handleId: String,
)

data class NativeDeviceKeyInfo(
    val algorithm: String,
    val purpose: String,
    val securityLevel: String,
    val hardwareBacked: Boolean,
)

data class NativeDeviceKeyPairResult(
    val handle: NativeDeviceSigningHandle,
    val publicKey: ByteArray,
    val info: NativeDeviceKeyInfo,
)

class NativeKeyStorePocException(
    val code: String,
    cause: Throwable? = null,
) : Exception(code, cause)

/**
 * Isolated AndroidKeyStore adapter for the long-lived Ed25519 SKY device key.
 *
 * The native alias is derived locally from the account/device scope and a
 * random handle ID. Neither the alias nor private-key bytes leave this class.
 * The application persists only the opaque handle inside its encrypted vault.
 */
class SkyDeviceSigningKeyStore {
    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val SIGNATURE_ALGORITHM = "Ed25519"
        private const val HANDLE_VERSION = 1
        private const val HANDLE_ALGORITHM = "Ed25519"
        private const val HANDLE_PURPOSE = "device-signing"
        private const val ALIAS_PREFIX = "sky_device_ed25519_v1_"
        private const val MAX_MESSAGE_BYTES = 64 * 1024

        private val ACCOUNT_PATTERN = Regex("^(?:1|[0-9]{9})$")
        private val DEVICE_ID_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )
        private val HANDLE_ID_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        private val ED25519_SPKI_PREFIX = byteArrayOf(
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03,
            0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        )
        private val SELF_TEST_MESSAGE =
            "SKY-ANDROID-KEYSTORE-POC-v1".toByteArray(Charsets.UTF_8)
    }

    /**
     * Generates a non-exportable Ed25519 key in AndroidKeyStore, then proves
     * that the generated key can be retrieved again by its alias and can sign.
     *
     * The EC + ECGenParameterSpec("ed25519") form follows Android CTS. This
     * test intentionally fails when alias retrieval or provider support is
     * broken; it never creates a software-key fallback.
     */
    @Synchronized
    fun generate(scope: NativeDeviceKeyScope): NativeDeviceKeyPairResult {
        validateScope(scope)

        val handleIdBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val handle = NativeDeviceSigningHandle(
            version = HANDLE_VERSION,
            algorithm = HANDLE_ALGORITHM,
            purpose = HANDLE_PURPOSE,
            handleId = encodeBase64Url(handleIdBytes),
        )
        val alias = aliasFor(scope, handle)
        var generationAttempted = false

        try {
            val keyStore = loadKeyStore()
            if (keyStore.containsAlias(alias)) {
                throw NativeKeyStorePocException("native_key_alias_collision")
            }

            val generator = KeyPairGenerator.getInstance("EC", ANDROID_KEYSTORE)
            val keySpec = KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
            )
                .setAlgorithmParameterSpec(ECGenParameterSpec("ed25519"))
                .setDigests(KeyProperties.DIGEST_NONE)
                .setUserAuthenticationRequired(false)
                .build()

            generator.initialize(keySpec)
            generationAttempted = true
            val generatedPair = generator.generateKeyPair()

            val generatedPublic = extractRawEd25519PublicKey(generatedPair.public.encoded)
            val restoredPublic = publicKey(scope, handle)
            if (!generatedPublic.contentEquals(restoredPublic)) {
                generatedPublic.fill(0)
                restoredPublic.fill(0)
                throw NativeKeyStorePocException("native_ed25519_alias_public_key_mismatch")
            }
            restoredPublic.fill(0)

            val probe = SELF_TEST_MESSAGE.copyOf()
            val signature = sign(scope, handle, probe)
            val verified = verify(scope, handle, probe, signature)
            probe.fill(0)
            signature.fill(0)
            if (!verified) {
                generatedPublic.fill(0)
                throw NativeKeyStorePocException("native_ed25519_alias_signing_self_test_failed")
            }

            val keyInfo = inspect(scope, handle)
            return NativeDeviceKeyPairResult(
                handle = handle,
                publicKey = generatedPublic,
                info = keyInfo,
            )
        } catch (error: NativeKeyStorePocException) {
            if (generationAttempted) deleteAliasQuietly(alias)
            throw error
        } catch (error: Exception) {
            if (generationAttempted) deleteAliasQuietly(alias)
            throw NativeKeyStorePocException("native_ed25519_keystore_unavailable", error)
        } finally {
            handleIdBytes.fill(0)
        }
    }

    /** Signs using the AndroidKeyStore private key. Private-key bytes never leave the provider. */
    fun sign(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
        message: ByteArray,
    ): ByteArray {
        validateScope(scope)
        validateMessage(message)
        val privateKey = loadPrivateKey(scope, handle)
        return try {
            val signer = Signature.getInstance(SIGNATURE_ALGORITHM)
            signer.initSign(privateKey)
            signer.update(message)
            signer.sign()
        } catch (error: Exception) {
            throw NativeKeyStorePocException("native_ed25519_sign_failed", error)
        }
    }

    /** Verifies with the public key returned by the exact scoped KeyStore alias. */
    fun verify(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
        message: ByteArray,
        signature: ByteArray,
    ): Boolean {
        validateScope(scope)
        validateMessage(message)
        if (signature.size != 64) {
            throw NativeKeyStorePocException("native_ed25519_signature_length_invalid")
        }
        val publicKey = loadPublicKey(scope, handle)
        return try {
            val verifier = Signature.getInstance(SIGNATURE_ALGORITHM)
            verifier.initVerify(publicKey)
            verifier.update(message)
            verifier.verify(signature)
        } catch (error: Exception) {
            throw NativeKeyStorePocException("native_ed25519_verify_failed", error)
        }
    }

    /** Returns the raw 32-byte public key, never any private-key material. */
    fun publicKey(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ): ByteArray {
        validateScope(scope)
        return extractRawEd25519PublicKey(loadPublicKey(scope, handle).encoded)
    }

    /** Reads the actual KeyMint security level. Android API level is not used as a proxy. */
    fun inspect(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ): NativeDeviceKeyInfo {
        validateScope(scope)
        val privateKey = loadPrivateKey(scope, handle)

        return try {
            // AndroidKeyStore Ed25519 private-key objects report algorithm "EdDSA".
            // The provider exposes KeyFactory.EC (and on newer releases ED25519), but
            // does not expose a KeyFactory.EdDSA service. Its KeyFactory SPI is generic:
            // KeyInfo is returned for any AndroidKeyStorePrivateKey, independent of the
            // requested factory's algorithm name. Use the long-supported EC service so
            // this also works on Android 13 devices without an ED25519 KeyFactory service.
            // This does not export private material or invoke a software provider.
            val keyFactory = KeyFactory.getInstance("EC", ANDROID_KEYSTORE)
            val keyInfo = keyFactory.getKeySpec(privateKey, KeyInfo::class.java)
            val securityLevel = when (keyInfo.securityLevel) {
                KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
                KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "trusted-environment"
                KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
                else -> "unknown"
            }
            NativeDeviceKeyInfo(
                algorithm = HANDLE_ALGORITHM,
                purpose = HANDLE_PURPOSE,
                securityLevel = securityLevel,
                hardwareBacked = securityLevel == "strongbox" ||
                    securityLevel == "trusted-environment",
            )
        } catch (error: Exception) {
            throw NativeKeyStorePocException("native_key_security_level_unavailable", error)
        }
    }

    /** Idempotently deletes only the exact account/device-scoped alias. */
    fun delete(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ) {
        validateScope(scope)
        validateHandle(handle)
        val alias = aliasFor(scope, handle)
        try {
            val keyStore = loadKeyStore()
            if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias)
        } catch (error: Exception) {
            throw NativeKeyStorePocException("native_key_delete_failed", error)
        }
    }

    private fun loadPrivateKey(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ): PrivateKey {
        validateHandle(handle)
        val alias = aliasFor(scope, handle)
        val key = try {
            loadKeyStore().getKey(alias, null)
        } catch (error: Exception) {
            throw NativeKeyStorePocException("native_key_alias_restore_failed", error)
        }
        return key as? PrivateKey
            ?: throw NativeKeyStorePocException("native_key_handle_missing_or_unavailable")
    }

    private fun loadPublicKey(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ) = try {
        loadKeyStore().getCertificate(aliasFor(scope, handle))?.publicKey
            ?: throw NativeKeyStorePocException("native_key_certificate_missing")
    } catch (error: NativeKeyStorePocException) {
        throw error
    } catch (error: Exception) {
        throw NativeKeyStorePocException("native_key_public_key_restore_failed", error)
    }

    private fun loadKeyStore(): KeyStore {
        return try {
            KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null, null) }
        } catch (error: Exception) {
            throw NativeKeyStorePocException("native_keystore_unavailable", error)
        }
    }

    private fun validateScope(scope: NativeDeviceKeyScope) {
        if (
            !ACCOUNT_PATTERN.matches(scope.accountPublicId) ||
            !DEVICE_ID_PATTERN.matches(scope.deviceId)
        ) {
            throw NativeKeyStorePocException("native_key_scope_invalid")
        }
    }

    private fun validateHandle(handle: NativeDeviceSigningHandle) {
        if (
            handle.version != HANDLE_VERSION ||
            handle.algorithm != HANDLE_ALGORITHM ||
            handle.purpose != HANDLE_PURPOSE ||
            !HANDLE_ID_PATTERN.matches(handle.handleId)
        ) {
            throw NativeKeyStorePocException("native_key_handle_metadata_invalid")
        }

        val decoded = try {
            Base64.decode(
                handle.handleId,
                Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
            )
        } catch (error: IllegalArgumentException) {
            throw NativeKeyStorePocException("native_key_handle_id_invalid", error)
        }
        val canonical = encodeBase64Url(decoded)
        val allZero = decoded.all { it == 0.toByte() }
        val invalidLength = decoded.size != 32
        decoded.fill(0)
        if (invalidLength || canonical != handle.handleId || canonical.length != 43 || allZero) {
            throw NativeKeyStorePocException("native_key_handle_id_invalid")
        }
    }

    private fun validateMessage(message: ByteArray) {
        if (message.size > MAX_MESSAGE_BYTES) {
            throw NativeKeyStorePocException("native_key_message_too_large")
        }
    }

    /**
     * The alias is deterministic, local-only and not returned from this class.
     * A handle used with another account/device scope resolves to another alias
     * and fails closed because that alias will not exist.
     */
    private fun aliasFor(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ): String {
        validateHandle(handle)
        val input = listOf(
            "SKY-ANDROID-KEY-ALIAS-v1",
            scope.accountPublicId,
            scope.deviceId,
            handle.handleId,
        ).joinToString("\n").toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(input)
        input.fill(0)
        val suffix = encodeBase64Url(digest)
        digest.fill(0)
        return ALIAS_PREFIX + suffix
    }

    private fun extractRawEd25519PublicKey(encoded: ByteArray?): ByteArray {
        if (encoded == null || encoded.size != ED25519_SPKI_PREFIX.size + 32) {
            throw NativeKeyStorePocException("native_ed25519_public_key_encoding_invalid")
        }
        for (index in ED25519_SPKI_PREFIX.indices) {
            if (encoded[index] != ED25519_SPKI_PREFIX[index]) {
                throw NativeKeyStorePocException("native_ed25519_public_key_encoding_invalid")
            }
        }
        return encoded.copyOfRange(ED25519_SPKI_PREFIX.size, encoded.size)
    }

    private fun encodeBase64Url(bytes: ByteArray): String {
        return Base64.encodeToString(
            bytes,
            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
        )
    }

    private fun deleteAliasQuietly(alias: String) {
        try {
            val keyStore = loadKeyStore()
            if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias)
        } catch (_: Exception) {
            // Preserve the original generation error.
        }
    }
}
