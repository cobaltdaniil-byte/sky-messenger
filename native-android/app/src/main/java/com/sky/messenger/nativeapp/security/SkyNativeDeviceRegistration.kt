package com.sky.messenger.nativeapp.security

import android.os.Build
import com.sky.messenger.nativeapp.network.SkyHttpClient
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

data class SkyRegisteredNativeDevice(
    val deviceId: String,
    val fingerprint: String,
    val existing: Boolean,
)

data class SkyNativeMlsIdentity(
    val deviceId: String,
    val fingerprint: String,
    val publicKeyBase64Url: String,
    val handleId: String,
)

/**
 * Registers this Android installation with the existing challenge/signature API.
 * The private Ed25519 key never leaves AndroidKeyStore; only an opaque handle is
 * persisted in the encrypted account vault. Missing/revoked keys fail closed.
 */
class SkyNativeDeviceRegistration(
    private val http: SkyHttpClient,
    private val vault: EncryptedLocalValueStore,
    private val keyStore: SkyDeviceSigningKeyStore = SkyDeviceSigningKeyStore(),
) {
    suspend fun ensureRegistered(accountPublicId: String): SkyRegisteredNativeDevice {
        require(ACCOUNT_PATTERN.matches(accountPublicId)) { "native_device_account_id_invalid" }

        val stored = vault.read(accountPublicId, DEVICE_RECORD)
        val record = if (stored == null) {
            createAndPersist(accountPublicId)
        } else {
            try {
                parseRecord(stored)
            } finally {
                stored.fill(0)
            }
        }

        val scope = NativeDeviceKeyScope(accountPublicId, record.deviceId)
        val handle = record.handle
        // This lookup intentionally fails if the AndroidKeyStore alias vanished.
        val publicKeyBytes = keyStore.publicKey(scope, handle)
        try {
            val publicKey = NativeBase64Url.encode(publicKeyBytes)
            val challengeResponse = http.postJson("/api/v1/devices/challenge", JSONObject())
            val challenge = challengeResponse.optString("challenge")
            val expiresAt = challengeResponse.optLong("expiresAt", 0L)
            if (!TOKEN_PATTERN.matches(challenge) || expiresAt <= System.currentTimeMillis()) {
                throw IllegalStateException("native_device_challenge_invalid")
            }

            val payload = listOf(
                "SKY-DEVICE-REGISTRATION-v1",
                accountPublicId,
                record.deviceId,
                publicKey,
                challenge,
            ).joinToString("\n").toByteArray(Charsets.UTF_8)
            val signer = AndroidKeyStoreDeviceIdentitySigner(keyStore, scope, handle)
            val signatureBytes = try {
                signer.sign(payload)
            } finally {
                payload.fill(0)
            }
            val signature = try {
                NativeBase64Url.encode(signatureBytes)
            } finally {
                signatureBytes.fill(0)
            }

            val request = JSONObject()
                .put("deviceId", record.deviceId)
                .put("publicKey", publicKey)
                .put("challenge", challenge)
                .put("signature", signature)
                .put(
                    "deviceInfo",
                    JSONObject()
                        .put("deviceType", "phone")
                        .put("platformName", "Android")
                        .put("modelName", Build.MODEL.orEmpty().take(100)),
                )
            val registration = http.postJson("/api/v1/devices/register", request)
            val device = registration.optJSONObject("device")
                ?: throw IllegalStateException("native_device_registration_response_invalid")
            val expectedFingerprint = fingerprint(publicKeyBytes)
            val returnedId = device.optString("id")
            val returnedFingerprint = device.optString("fingerprint")
            if (!registration.optBoolean("ok", false) ||
                returnedId != record.deviceId ||
                returnedFingerprint != expectedFingerprint
            ) {
                throw IllegalStateException("native_device_registration_response_mismatch")
            }
            return SkyRegisteredNativeDevice(
                deviceId = record.deviceId,
                fingerprint = expectedFingerprint,
                existing = device.optBoolean("existing", false),
            )
        } finally {
            publicKeyBytes.fill(0)
        }
    }

    /**
     * Exposes only the registered device's public identity and opaque KeyStore handle
     * to the bundled MLS runtime. The Ed25519 private key never leaves AndroidKeyStore.
     */
    fun mlsIdentity(accountPublicId: String): SkyNativeMlsIdentity {
        require(ACCOUNT_PATTERN.matches(accountPublicId)) { "native_device_account_id_invalid" }
        val stored = vault.read(accountPublicId, DEVICE_RECORD)
            ?: throw NativeKeyStorePocException("native_device_record_missing")
        val record = try {
            parseRecord(stored)
        } finally {
            stored.fill(0)
        }
        val scope = NativeDeviceKeyScope(accountPublicId, record.deviceId)
        val publicKey = keyStore.publicKey(scope, record.handle)
        return try {
            SkyNativeMlsIdentity(
                deviceId = record.deviceId,
                fingerprint = fingerprint(publicKey),
                publicKeyBase64Url = NativeBase64Url.encode(publicKey),
                handleId = record.handle.handleId,
            )
        } finally {
            publicKey.fill(0)
        }
    }

    /** Signs MLS/device proofs through the exact account/device-scoped KeyStore alias. */
    fun signMlsPayload(
        accountPublicId: String,
        deviceId: String,
        handleId: String,
        payload: ByteArray,
    ): ByteArray {
        require(ACCOUNT_PATTERN.matches(accountPublicId)) { "native_device_account_id_invalid" }
        require(DEVICE_ID_PATTERN.matches(deviceId)) { "native_device_id_invalid" }
        require(handleId.matches(HANDLE_ID_PATTERN)) { "native_device_handle_invalid" }
        require(payload.isNotEmpty() && payload.size <= 64 * 1024) {
            "native_device_signing_payload_invalid"
        }
        val stored = vault.read(accountPublicId, DEVICE_RECORD)
            ?: throw NativeKeyStorePocException("native_device_record_missing")
        val record = try {
            parseRecord(stored)
        } finally {
            stored.fill(0)
        }
        if (record.deviceId != deviceId || record.handle.handleId != handleId) {
            throw NativeKeyStorePocException("native_device_signing_scope_mismatch")
        }
        return keyStore.sign(
            NativeDeviceKeyScope(accountPublicId, deviceId),
            record.handle,
            payload,
        )
    }

    private fun createAndPersist(accountPublicId: String): DeviceRecord {
        val deviceId = UUID.randomUUID().toString().lowercase()
        val scope = NativeDeviceKeyScope(accountPublicId, deviceId)
        val generated = keyStore.generate(scope)
        val record = DeviceRecord(deviceId, generated.handle)
        val bytes = JSONObject()
            .put("version", 1)
            .put("deviceId", deviceId)
            .put("handleVersion", generated.handle.version)
            .put("algorithm", generated.handle.algorithm)
            .put("purpose", generated.handle.purpose)
            .put("handleId", generated.handle.handleId)
            .toString()
            .toByteArray(Charsets.UTF_8)
        try {
            vault.write(accountPublicId, DEVICE_RECORD, bytes)
        } catch (error: Exception) {
            try {
                keyStore.delete(scope, generated.handle)
            } catch (_: Exception) {
                // Preserve the vault write failure; never return an unpersisted handle.
            }
            throw error
        } finally {
            bytes.fill(0)
            generated.publicKey.fill(0)
        }
        return record
    }

    private fun parseRecord(bytes: ByteArray): DeviceRecord {
        val json = try {
            JSONObject(String(bytes, Charsets.UTF_8))
        } catch (error: Exception) {
            throw IllegalStateException("native_device_record_invalid", error)
        }
        if (json.optInt("version", 0) != 1) {
            throw IllegalStateException("native_device_record_version_unsupported")
        }
        val deviceId = json.optString("deviceId")
        if (!DEVICE_ID_PATTERN.matches(deviceId)) {
            throw IllegalStateException("native_device_record_id_invalid")
        }
        val handle = NativeDeviceSigningHandle(
            version = json.optInt("handleVersion", 0),
            algorithm = json.optString("algorithm"),
            purpose = json.optString("purpose"),
            handleId = json.optString("handleId"),
        )
        return DeviceRecord(deviceId, handle)
    }

    private fun fingerprint(publicKey: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(publicKey)
        return try {
            NativeBase64Url.encode(digest)
        } finally {
            digest.fill(0)
        }
    }

    private data class DeviceRecord(
        val deviceId: String,
        val handle: NativeDeviceSigningHandle,
    )

    private companion object {
        const val DEVICE_RECORD = "sky-native-device-registration-v1"
        val HANDLE_ID_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        val ACCOUNT_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val DEVICE_ID_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        )
        val TOKEN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}
