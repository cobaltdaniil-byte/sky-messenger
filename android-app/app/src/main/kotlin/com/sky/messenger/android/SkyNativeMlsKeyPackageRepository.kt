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

data class SkyNativeMlsKeyPackageDescriptor(
    val packageId: String,
    val ownerPublicId: String,
    val deviceId: String,
    val signingKeyFingerprint: String,
    val signingPublicKey: String,
    val digest: String,
    val createdAt: Long,
    val expiresAt: Long,
)

data class SkyNativeMlsPublishedKeyPackage(
    val packageId: String,
    val digest: String,
    val createdAt: Long,
    val expiresAt: Long,
    val duplicate: Boolean,
)

data class SkyNativeMlsClaimedKeyPackage(
    val descriptor: SkyNativeMlsKeyPackageDescriptor,
    /** Exact opaque TLS wire bytes. Caller owns and must zero this buffer when done. */
    val payload: ByteArray,
)

class SkyNativeMlsKeyPackageException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)

/** Native client for the existing VDS KeyPackage publish/list/claim contract. */
class SkyNativeMlsKeyPackageRepository(context: Context) {
    private val app = context.applicationContext
    private val sessionStore = SkySessionStore(app)
    private val deviceRegistration = SkyNativeDeviceRegistrationRepository(app)
    private val identityStore = SkyNativeDeviceIdentityStore(app)
    private val signingKeyStore = SkyDeviceSigningKeyStore()

    fun publish(
        accountPublicId: String,
        packageId: String,
        publicKeyPackage: ByteArray,
    ): SkyNativeMlsPublishedKeyPackage {
        validateAccount(accountPublicId)
        validateUuid(packageId, "invalid_key_package_id")
        require(publicKeyPackage.isNotEmpty() && publicKeyPackage.size <= MAX_PAYLOAD_BYTES) {
            "invalid_key_package_size"
        }
        val device = try {
            deviceRegistration.ensureRegistered(accountPublicId)
        } catch (error: SkyNativeDeviceRegistrationException) {
            throw SkyNativeMlsKeyPackageException(error.code, error.httpStatus)
        }
        val identity = identityStore.read(accountPublicId)
            ?: throw SkyNativeMlsKeyPackageException("registered_device_identity_missing")
        if (identity.deviceId != device.deviceId) {
            throw SkyNativeMlsKeyPackageException("registered_device_identity_mismatch")
        }
        val signingPublicKey = signingKeyStore.publicKey(
            NativeDeviceKeyScope(accountPublicId, identity.deviceId),
            identity.handle,
        )
        try {
            if (!SkyNativeMlsNative.validateKeyPackage(
                    publicKeyPackage,
                    accountPublicId,
                    device.deviceId,
                    device.signingKeyFingerprint,
                    signingPublicKey,
                )) {
                throw SkyNativeMlsKeyPackageException("key_package_credential_or_signature_invalid")
            }
        } finally {
            signingPublicKey.fill(0)
        }
        val digestBytes = sha256(publicKeyPackage)
        val digest = encodeBase64Url(digestBytes)
        digestBytes.fill(0)
        val canonical = SkyNativeMlsKeyPackageProof.attestationPayload(
            accountPublicId, device.deviceId, packageId, digest,
        )
        val signature = try {
            deviceRegistration.signDevicePayload(accountPublicId, canonical)
        } catch (error: SkyNativeDeviceRegistrationException) {
            throw SkyNativeMlsKeyPackageException(error.code, error.httpStatus)
        } finally {
            canonical.fill(0)
        }
        val attestation = try {
            encodeBase64Url(signature)
        } finally {
            signature.fill(0)
        }
        val response = request(
            "POST",
            KEY_PACKAGE_PATH,
            publicKeyPackage,
            mapOf(
                "Content-Type" to "application/octet-stream",
                "Accept" to "application/json",
                "Cache-Control" to "no-store",
                "X-SKY-Device-ID" to device.deviceId,
                "X-SKY-Package-ID" to packageId,
                "X-SKY-Attestation" to attestation,
            ),
        )
        if (!response.optBoolean("ok", false) || response.optString("packageId") != packageId ||
            response.optString("digest") != digest) {
            throw SkyNativeMlsKeyPackageException("key_package_publish_response_invalid")
        }
        return SkyNativeMlsPublishedKeyPackage(
            packageId = packageId,
            digest = digest,
            createdAt = requiredPositiveLong(response, "createdAt"),
            expiresAt = requiredPositiveLong(response, "expiresAt"),
            duplicate = response.optBoolean("duplicate", false),
        )
    }

    /** Lists public metadata only; this endpoint uses the authenticated session cookie. */
    fun list(
        conversationId: String,
        limit: Int = 20,
    ): List<SkyNativeMlsKeyPackageDescriptor> {
        validateUuid(conversationId, "invalid_conversation_id")
        require(limit in 1..MAX_LIST_SIZE) { "invalid_key_package_limit" }
        val path = "/api/v1/conversations/$conversationId/mls/key-packages?limit=$limit"
        val response = request("GET", path, EMPTY_BODY, mapOf("Accept" to "application/json", "Cache-Control" to "no-store"))
        val array = response.optJSONArray("keyPackages")
            ?: throw SkyNativeMlsKeyPackageException("invalid_key_package_list")
        if (array.length() > limit) throw SkyNativeMlsKeyPackageException("key_package_list_overflow")
        return (0 until array.length()).map { index ->
            val item = array.optJSONObject(index)
                ?: throw SkyNativeMlsKeyPackageException("invalid_key_package_metadata")
            parseDescriptor(item)
        }
    }

    /** Claims one package using a device-signed request and verifies both server digests. */
    fun claim(
        accountPublicId: String,
        conversationId: String,
        packageId: String,
    ): SkyNativeMlsClaimedKeyPackage {
        validateAccount(accountPublicId)
        validateUuid(conversationId, "invalid_conversation_id")
        validateUuid(packageId, "invalid_key_package_id")
        try {
            deviceRegistration.ensureRegistered(accountPublicId)
        } catch (error: SkyNativeDeviceRegistrationException) {
            throw SkyNativeMlsKeyPackageException(error.code, error.httpStatus)
        }
        val path = "/api/v1/conversations/$conversationId/mls/key-packages/$packageId/claim"
        val proofHeaders = try {
            deviceRegistration.signedRequestHeaders(accountPublicId, "POST", path, EMPTY_BODY)
        } catch (error: SkyNativeDeviceRegistrationException) {
            throw SkyNativeMlsKeyPackageException(error.code, error.httpStatus)
        }
        val response = request("POST", path, EMPTY_BODY, proofHeaders + mapOf(
            "Accept" to "application/json", "Cache-Control" to "no-store",
        ))
        val item = response.optJSONObject("keyPackage")
            ?: throw SkyNativeMlsKeyPackageException("invalid_key_package_claim")
        val descriptor = parseDescriptor(item)
        if (descriptor.packageId != packageId) throw SkyNativeMlsKeyPackageException("key_package_id_mismatch")
        val encodedPayload = requiredString(item, "payload")
        val payload = decodeBase64Url(encodedPayload, MAX_PAYLOAD_BYTES)
        val expectedDigest = descriptor.digest
        val actualDigestBytes = sha256(payload)
        val actualDigest = try { encodeBase64Url(actualDigestBytes) } finally { actualDigestBytes.fill(0) }
        if (!constantTimeAsciiEquals(actualDigest, expectedDigest)) {
            payload.fill(0)
            throw SkyNativeMlsKeyPackageException("key_package_digest_mismatch")
        }
        val signingPublicKey = decodeBase64Url(descriptor.signingPublicKey, 32)
        try {
            if (!SkyNativeMlsNative.validateKeyPackage(
                    payload,
                    descriptor.ownerPublicId,
                    descriptor.deviceId,
                    descriptor.signingKeyFingerprint,
                    signingPublicKey,
                )) {
                payload.fill(0)
                throw SkyNativeMlsKeyPackageException("key_package_credential_or_signature_invalid")
            }
        } finally {
            signingPublicKey.fill(0)
        }
        return SkyNativeMlsClaimedKeyPackage(descriptor, payload)
    }

    private fun parseDescriptor(item: JSONObject): SkyNativeMlsKeyPackageDescriptor {
        val descriptor = SkyNativeMlsKeyPackageDescriptor(
            packageId = requiredString(item, "packageId"),
            ownerPublicId = requiredString(item, "ownerPublicId"),
            deviceId = requiredString(item, "deviceId"),
            signingKeyFingerprint = requiredString(item, "signingKeyFingerprint"),
            signingPublicKey = requiredString(item, "signingPublicKey"),
            digest = requiredString(item, "digest"),
            createdAt = requiredPositiveLong(item, "createdAt"),
            expiresAt = requiredPositiveLong(item, "expiresAt"),
        )
        validateUuid(descriptor.packageId, "invalid_key_package_id")
        validateUuid(descriptor.deviceId, "invalid_key_package_device")
        if (!PUBLIC_ID_PATTERN.matches(descriptor.ownerPublicId) ||
            !BASE64URL_32_PATTERN.matches(descriptor.signingPublicKey) ||
            !BASE64URL_32_PATTERN.matches(descriptor.signingKeyFingerprint) ||
            !BASE64URL_32_PATTERN.matches(descriptor.digest)) {
            throw SkyNativeMlsKeyPackageException("invalid_key_package_metadata")
        }
        val publicKey = decodeBase64Url(descriptor.signingPublicKey, 32)
        val fingerprintBytes = sha256(publicKey)
        publicKey.fill(0)
        val fingerprint = try { encodeBase64Url(fingerprintBytes) } finally { fingerprintBytes.fill(0) }
        if (!constantTimeAsciiEquals(fingerprint, descriptor.signingKeyFingerprint)) {
            throw SkyNativeMlsKeyPackageException("key_package_signing_key_mismatch")
        }
        return descriptor
    }

    private fun request(method: String, path: String, body: ByteArray, headers: Map<String, String>): JSONObject {
        val token = sessionStore.read() ?: throw SkyNativeMlsKeyPackageException("session_missing")
        var connection: HttpURLConnection? = null
        var bodyCopy: ByteArray? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
                headers.forEach { (name, value) -> setRequestProperty(name, value) }
                if (body.isNotEmpty()) doOutput = true
            }
            if (body.isNotEmpty()) {
                bodyCopy = body.copyOf()
                connection.outputStream.use { it.write(bodyCopy) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it) } ?: ByteArray(0)
            val response = try {
                JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeMlsKeyPackageException("invalid_key_package_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeMlsKeyPackageException(response.optString("error", "key_package_request_failed"), status)
            }
            return response
        } catch (error: SkyNativeMlsKeyPackageException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMlsKeyPackageException("key_package_transport_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMlsKeyPackageException("key_package_request_failed")
        } finally {
            bodyCopy?.fill(0)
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
                throw SkyNativeMlsKeyPackageException("key_package_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun requiredString(item: JSONObject, key: String): String = item.optString(key).takeIf { it.isNotBlank() }
        ?: throw SkyNativeMlsKeyPackageException("invalid_key_package_metadata")

    private fun requiredPositiveLong(item: JSONObject, key: String): Long = item.optLong(key, 0L).takeIf { it > 0L }
        ?: throw SkyNativeMlsKeyPackageException("invalid_key_package_metadata")

    private fun validateAccount(value: String) {
        if (!PUBLIC_ID_PATTERN.matches(value)) throw SkyNativeMlsKeyPackageException("invalid_account_id")
    }

    private fun validateUuid(value: String, code: String) {
        if (!UUID_PATTERN.matches(value)) throw SkyNativeMlsKeyPackageException(code)
    }

    private fun sha256(value: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(value)

    private fun encodeBase64Url(value: ByteArray): String = Base64.encodeToString(
        value, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
    )

    private fun decodeBase64Url(value: String, maxBytes: Int): ByteArray {
        val decoded = try {
            Base64.decode(value, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        } catch (_: Exception) {
            throw SkyNativeMlsKeyPackageException("invalid_key_package_payload")
        }
        if (decoded.isEmpty() || decoded.size > maxBytes || encodeBase64Url(decoded) != value) {
            decoded.fill(0)
            throw SkyNativeMlsKeyPackageException("invalid_key_package_payload")
        }
        return decoded
    }

    private fun constantTimeAsciiEquals(left: String, right: String): Boolean = MessageDigest.isEqual(
        left.toByteArray(StandardCharsets.US_ASCII), right.toByteArray(StandardCharsets.US_ASCII),
    )

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 20_000
        const val MAX_PAYLOAD_BYTES = 256 * 1024
        const val MAX_RESPONSE_BYTES = 1024 * 1024
        const val MAX_LIST_SIZE = 20
        val EMPTY_BODY = ByteArray(0)
        val UUID_PATTERN = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
        val PUBLIC_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val BASE64URL_32_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        const val KEY_PACKAGE_PATH = "/api/v1/mls/key-packages"
    }
}
