package com.sky.messenger.android

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID

internal object SkyNativeMlsKeyPackageProof {
    private const val MAX_SIGNED_PAYLOAD_BYTES = 16 * 1024

    fun attestationPayload(
        accountPublicId: String,
        deviceId: String,
        packageId: String,
        digest: String,
    ): ByteArray {
        require(Regex("^(?:1|[0-9]{9})$").matches(accountPublicId)) { "invalid_account_id" }
        require(UUID_PATTERN.matches(deviceId) && UUID_PATTERN.matches(packageId)) { "invalid_key_package_id" }
        require(Regex("^[A-Za-z0-9_-]{43}$").matches(digest)) { "invalid_key_package_digest" }
        return listOf(
            "SKY-MLS-KEYPACKAGE-ATTESTATION-v1",
            accountPublicId,
            deviceId,
            packageId,
            digest,
        ).joinToString("\n").toByteArray(StandardCharsets.UTF_8)
    }

    private val UUID_PATTERN = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
}

internal object SkyNativeDeviceProof {
    fun registrationPayload(accountPublicId: String, deviceId: String, publicKeyBase64Url: String, challenge: String): ByteArray =
        listOf("SKY-DEVICE-REGISTRATION-v1", accountPublicId, deviceId, publicKeyBase64Url, challenge)
            .joinToString("\n").toByteArray(StandardCharsets.UTF_8)

    fun requestPayload(
        accountPublicId: String, deviceId: String, method: String, pathAndQuery: String,
        timestamp: String, nonce: String, bodyDigest: String, requestBinding: String = "",
    ): ByteArray = listOf(
        "SKY-DEVICE-REQUEST-v1", accountPublicId, deviceId, method.uppercase(),
        pathAndQuery, timestamp, nonce, bodyDigest, requestBinding,
    ).joinToString("\n").toByteArray(StandardCharsets.UTF_8)
}

data class SkyNativeDeviceSession internal constructor(
    val accountPublicId: String,
    val deviceId: String,
    val signingKeyFingerprint: String,
)

data class SkyNativeRegisteredDevice(
    val id: String,
    val fingerprint: String,
    val createdAt: Long,
    val lastSeenAt: Long,
    val revokedAt: Long?,
    val isCurrentDevice: Boolean,
)

/**
 * Native counterpart of src/client/device-registration.ts and
 * src/device-identity.ts. It registers one account-scoped AndroidKeyStore
 * Ed25519 key, binds the authenticated server session to that device, and
 * creates the exact request proof required by the existing MLS transport.
 *
 * It never rotates/revokes a device automatically and never deletes keys.
 */
class SkyNativeDeviceRegistrationRepository(context: Context) {
    private val app = context.applicationContext
    private val sessionStore = SkySessionStore(app)
    private val identityStore = SkyNativeDeviceIdentityStore(app)
    private val keyStore = SkyDeviceSigningKeyStore()

    @Synchronized
    fun ensureRegistered(accountPublicId: String): SkyNativeDeviceSession {
        if (!ACCOUNT_PATTERN.matches(accountPublicId)) {
            throw SkyNativeDeviceRegistrationException("invalid_account_id")
        }
        val session = sessionStore.read()
            ?: throw SkyNativeDeviceRegistrationException("session_missing")

        var identity = identityStore.read(accountPublicId)
        if (identity == null) {
            val deviceId = UUID.randomUUID().toString()
            val scope = NativeDeviceKeyScope(accountPublicId, deviceId)
            val generated = keyStore.generate(scope)
            try {
                identity = StoredNativeDeviceIdentity(deviceId, generated.handle)
                // Persist before network registration so a timeout can retry the
                // same identity rather than orphaning a server-side device record.
                identityStore.save(accountPublicId, identity)
            } finally {
                generated.publicKey.fill(0)
            }
        }

        val current = identity
        val scope = NativeDeviceKeyScope(accountPublicId, current.deviceId)
        val publicKey = keyStore.publicKey(scope, current.handle)
        try {
            val publicKeyEncoded = encodeBase64Url(publicKey)
            val fingerprint = encodeBase64Url(MessageDigest.getInstance("SHA-256").digest(publicKey))
            val challengeReply = postJson(
                "/api/v1/devices/challenge",
                JSONObject(),
                session,
            )
            val challenge = challengeReply.optString("challenge")
            val expiresAt = challengeReply.optLong("expiresAt", 0L)
            val now = System.currentTimeMillis()
            if (!CHALLENGE_PATTERN.matches(challenge) || expiresAt <= now ||
                expiresAt - now > MAX_CHALLENGE_TTL_MS) {
                throw SkyNativeDeviceRegistrationException("invalid_device_challenge")
            }

            val registrationPayload = SkyNativeDeviceProof.registrationPayload(
                accountPublicId, current.deviceId, publicKeyEncoded, challenge,
            )
            val signature = try {
                keyStore.sign(scope, current.handle, registrationPayload)
            } finally {
                registrationPayload.fill(0)
            }
            val signatureEncoded = encodeBase64Url(signature)
            signature.fill(0)

            val registration = postJson(
                "/api/v1/devices/register",
                JSONObject()
                    .put("deviceId", current.deviceId)
                    .put("publicKey", publicKeyEncoded)
                    .put("challenge", challenge)
                    .put("signature", signatureEncoded),
                session,
            )
            val device = registration.optJSONObject("device")
                ?: throw SkyNativeDeviceRegistrationException("device_registration_response_invalid")
            if (registration.optBoolean("ok") != true ||
                device.optString("id") != current.deviceId ||
                device.optString("fingerprint") != fingerprint) {
                throw SkyNativeDeviceRegistrationException("device_registration_response_mismatch")
            }
            return SkyNativeDeviceSession(accountPublicId, current.deviceId, fingerprint)
        } finally {
            publicKey.fill(0)
            // Do not clear the session or local identity on network/registration errors.
        }
    }


    /** Saves the FCM token encrypted and scoped to the currently registered device. */
    fun registerPushToken(accountPublicId: String, token: String): Boolean {
        if (!ACCOUNT_PATTERN.matches(accountPublicId) ||
            token.length !in 20..4096 ||
            !Regex("^[A-Za-z0-9:_-]+$").matches(token)) {
            throw SkyNativeDeviceRegistrationException("invalid_push_token")
        }
        ensureRegistered(accountPublicId)
        val session = sessionStore.read()
            ?: throw SkyNativeDeviceRegistrationException("session_missing")
        val response = postJson(
            "/api/v1/devices/push-token",
            JSONObject().put("token", token),
            session,
        )
        if (!response.optBoolean("ok") || !response.optBoolean("registered")) {
            throw SkyNativeDeviceRegistrationException("push_token_registration_failed")
        }
        return true
    }

    /** Removes this device's stored push token without revoking its identity. */
    fun removePushToken(): Boolean {
        val session = sessionStore.read()
            ?: throw SkyNativeDeviceRegistrationException("session_missing")
        val response = postJson("/api/v1/devices/push-token/remove", JSONObject(), session)
        return response.optBoolean("ok") && response.optBoolean("removed")
    }

    /** Reads the authenticated account's registered-device list. */
    fun listDevices(accountPublicId: String): List<SkyNativeRegisteredDevice> {
        if (!ACCOUNT_PATTERN.matches(accountPublicId)) {
            throw SkyNativeDeviceRegistrationException("invalid_account_id")
        }
        val session = sessionStore.read()
            ?: throw SkyNativeDeviceRegistrationException("session_missing")
        val root = getJson("/api/v1/devices", session)
        val items = root.optJSONArray("devices")
            ?: throw SkyNativeDeviceRegistrationException("device_list_response_invalid")
        // The server may not yet have bound this login session to the local
        // device. Protect the locally-held identity even in that state.
        val localDeviceId = identityStore.read(accountPublicId)?.deviceId
        return List(items.length()) { index ->
            val item = items.optJSONObject(index)
                ?: throw SkyNativeDeviceRegistrationException("device_list_response_invalid")
            val id = item.optString("id")
            val fingerprint = item.optString("fingerprint")
            val createdAt = item.optLong("createdAt", 0L)
            val lastSeenAt = item.optLong("lastSeenAt", 0L)
            val revokedAt = if (item.isNull("revokedAt")) null else item.optLong("revokedAt", 0L)
            if (!DEVICE_ID_PATTERN.matches(id) ||
                !FINGERPRINT_PATTERN.matches(fingerprint) ||
                createdAt <= 0L || lastSeenAt <= 0L ||
                (revokedAt != null && revokedAt <= 0L)) {
                throw SkyNativeDeviceRegistrationException("device_list_response_invalid")
            }
            SkyNativeRegisteredDevice(
                id = id,
                fingerprint = fingerprint,
                createdAt = createdAt,
                lastSeenAt = lastSeenAt,
                revokedAt = revokedAt,
                isCurrentDevice = item.optBoolean("isCurrentDevice", false) || id == localDeviceId,
            )
        }
    }

    /** Revokes another device only; the current Android installation is protected. */
    fun revokeDevice(accountPublicId: String, deviceId: String): Boolean {
        if (!ACCOUNT_PATTERN.matches(accountPublicId) || !DEVICE_ID_PATTERN.matches(deviceId)) {
            throw SkyNativeDeviceRegistrationException("device_revoke_context_invalid")
        }
        val identity = identityStore.read(accountPublicId)
        if (identity?.deviceId == deviceId) {
            throw SkyNativeDeviceRegistrationException("current_device_cannot_be_revoked")
        }
        val session = sessionStore.read()
            ?: throw SkyNativeDeviceRegistrationException("session_missing")
        val reply = postJson("/api/v1/devices/$deviceId/revoke", JSONObject(), session)
        if (reply.optBoolean("ok") != true) {
            throw SkyNativeDeviceRegistrationException(reply.optString("error", "device_revoke_failed"))
        }
        return reply.optBoolean("revoked", false)
    }

    /** Signs a domain-separated protocol payload with the existing device key. */
    fun signDevicePayload(accountPublicId: String, payload: ByteArray): ByteArray {
        if (!ACCOUNT_PATTERN.matches(accountPublicId) || payload.isEmpty() || payload.size > MAX_SIGNED_PAYLOAD_BYTES) {
            throw SkyNativeDeviceRegistrationException("device_signing_payload_invalid")
        }
        val identity = identityStore.read(accountPublicId)
            ?: throw SkyNativeDeviceRegistrationException("device_not_registered")
        val scope = NativeDeviceKeyScope(accountPublicId, identity.deviceId)
        return keyStore.sign(scope, identity.handle, payload)
    }

    /**
     * Produces headers for the exact SKY-DEVICE-REQUEST-v1 proof format.
     * path must include the query string exactly as sent on the wire.
     */
    fun signedRequestHeaders(
        accountPublicId: String,
        method: String,
        path: String,
        body: ByteArray,
        requestBinding: String = "",
    ): Map<String, String> {
        if (!ACCOUNT_PATTERN.matches(accountPublicId) ||
            !path.startsWith("/api/v1/") || path.contains("\n") ||
            method.isBlank() || method.contains("\n") ||
            requestBinding.contains("\r")) {
            throw SkyNativeDeviceRegistrationException("device_request_context_invalid")
        }
        val identity = identityStore.read(accountPublicId)
            ?: throw SkyNativeDeviceRegistrationException("device_not_registered")
        val scope = NativeDeviceKeyScope(accountPublicId, identity.deviceId)
        val timestamp = System.currentTimeMillis().toString()
        val nonce = UUID.randomUUID().toString()
        val digest = MessageDigest.getInstance("SHA-256").digest(body)
        val bodyDigest = encodeBase64Url(digest)
        digest.fill(0)
        val proof = SkyNativeDeviceProof.requestPayload(
            accountPublicId, identity.deviceId, method, path,
            timestamp, nonce, bodyDigest, requestBinding,
        )
        val signature = try {
            keyStore.sign(scope, identity.handle, proof)
        } finally {
            proof.fill(0)
        }
        val encodedSignature = encodeBase64Url(signature)
        signature.fill(0)
        return mapOf(
            "X-SKY-Device-ID" to identity.deviceId,
            "X-SKY-Device-Timestamp" to timestamp,
            "X-SKY-Device-Nonce" to nonce,
            "X-SKY-Device-Signature" to encodedSignature,
        )
    }

    private fun getJson(path: String, cookie: String): JSONObject {
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + cookie)
                setRequestProperty("Connection", "close")
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it) } ?: ByteArray(0)
            val result = try {
                JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeDeviceRegistrationException("invalid_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeDeviceRegistrationException(
                    result.optString("error", "device_api_request_failed"),
                    status,
                )
            }
            return result
        } catch (error: SkyNativeDeviceRegistrationException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeDeviceRegistrationException("device_api_unavailable")
        } catch (_: Exception) {
            throw SkyNativeDeviceRegistrationException("device_api_request_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun postJson(path: String, payload: JSONObject, cookie: String): JSONObject {
        var connection: HttpURLConnection? = null
        var requestBytes: ByteArray? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                doOutput = true
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + cookie)
                setRequestProperty("Connection", "close")
            }
            val body = payload.toString().toByteArray(StandardCharsets.UTF_8)
            requestBytes = body
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it) } ?: ByteArray(0)
            val result = try {
                JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeDeviceRegistrationException("invalid_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeDeviceRegistrationException(
                    result.optString("error", "device_registration_failed"),
                    status,
                )
            }
            return result
        } catch (error: SkyNativeDeviceRegistrationException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeDeviceRegistrationException("device_api_unavailable")
        } catch (_: Exception) {
            throw SkyNativeDeviceRegistrationException("device_api_request_failed")
        } finally {
            requestBytes?.fill(0)
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            if (total > MAX_RESPONSE_BYTES) {
                buffer.fill(0)
                throw SkyNativeDeviceRegistrationException("server_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun encodeBase64Url(value: ByteArray): String = Base64.encodeToString(
        value, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
    )

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 15_000
        const val MAX_RESPONSE_BYTES = 64 * 1024
        const val MAX_SIGNED_PAYLOAD_BYTES = 16 * 1024
        const val MAX_CHALLENGE_TTL_MS = 5 * 60 * 1000L
        val ACCOUNT_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val CHALLENGE_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        val DEVICE_ID_PATTERN = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
        val FINGERPRINT_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}

class SkyNativeDeviceRegistrationException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)
