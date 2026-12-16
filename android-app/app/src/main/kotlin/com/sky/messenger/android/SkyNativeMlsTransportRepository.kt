package com.sky.messenger.android

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

data class SkyNativeMlsDelivery(
    val deliveryId: String,
    val clientMessageId: String,
    val type: String,
    val senderPublicId: String,
    val keyPackageId: String?,
    val digest: String,
    /** Exact opaque MLS wire bytes. Caller owns and must zero this buffer when done. */
    val payload: ByteArray,
    val createdAt: Long,
    val expiresAt: Long,
)

data class SkyNativeMlsPollResult(
    val deliveries: List<SkyNativeMlsDelivery>,
    val nextCursor: String?,
)

data class SkyNativeMlsSendResult(
    val deliveryId: String,
    val digest: String,
    val createdAt: Long,
    val expiresAt: Long,
    val duplicate: Boolean,
)

data class SkyNativeMlsWelcomeRouting(
    val recipientPublicId: String,
    val keyPackageId: String,
)

data class SkyNativeMlsCommitExclusion(
    val recipientPublicId: String,
    val keyPackageId: String,
)

class SkyNativeMlsTransportException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)

/**
 * Native client for the existing opaque MLS transport on the SKY VDS.
 *
 * It transports RFC 9420 wire bytes only. It does not create, decrypt, or
 * process MLS messages; that requires the separate native MLS engine.
 * Every send/poll/ack request is bound to the registered AndroidKeyStore
 * Ed25519 device key using the exact server proof canonicalization.
 */
class SkyNativeMlsTransportRepository(context: Context) {
    private val app = context.applicationContext
    private val sessionStore = SkySessionStore(app)
    private val deviceRegistration = SkyNativeDeviceRegistrationRepository(app)

    fun sendDelivery(
        accountPublicId: String,
        conversationId: String,
        packetType: String,
        clientMessageId: String,
        payload: ByteArray,
        welcome: SkyNativeMlsWelcomeRouting? = null,
        commitExclusion: SkyNativeMlsCommitExclusion? = null,
        revocationTargetDeviceId: String? = null,
        groupMemberRemovalTargetPublicId: String? = null,
    ): SkyNativeMlsSendResult {
        validateConversation(conversationId)
        require(packetType in PACKET_TYPES) { "invalid_mls_packet_type" }
        require(CLIENT_MESSAGE_ID_PATTERN.matches(clientMessageId)) { "invalid_client_message_id" }
        require(payload.isNotEmpty() && payload.size <= MAX_PAYLOAD_BYTES) { "invalid_mls_payload_size" }
        validateRouting(packetType, welcome, commitExclusion, revocationTargetDeviceId, groupMemberRemovalTargetPublicId)

        val path = "/api/v1/conversations/$conversationId/mls/deliveries"
        val binding = listOf(
            packetType,
            clientMessageId,
            welcome?.recipientPublicId.orEmpty(),
            (welcome?.keyPackageId ?: commitExclusion?.keyPackageId).orEmpty(),
            commitExclusion?.recipientPublicId.orEmpty(),
            revocationTargetDeviceId.orEmpty(),
            groupMemberRemovalTargetPublicId.orEmpty(),
        ).joinToString("\n")
        val headers = deviceRegistration.signedRequestHeaders(
            accountPublicId, "POST", path, payload, binding,
        ).toMutableMap().apply {
            put("Content-Type", "application/octet-stream")
            put("Accept", "application/json")
            put("Cache-Control", "no-store")
            put("X-SKY-MLS-Type", packetType)
            put("Idempotency-Key", clientMessageId)
            welcome?.let {
                put("X-SKY-Recipient-ID", it.recipientPublicId)
                put("X-SKY-KeyPackage-ID", it.keyPackageId)
            }
            commitExclusion?.let {
                put("X-SKY-Exclude-Recipient-ID", it.recipientPublicId)
                put("X-SKY-KeyPackage-ID", it.keyPackageId)
            }
            revocationTargetDeviceId?.let { put("X-SKY-MLS-Revocation-Target-ID", it) }
            groupMemberRemovalTargetPublicId?.let { put("X-SKY-MLS-Group-Removal-Target-ID", it) }
        }
        val root = request("POST", path, payload, headers)
        if (!root.optBoolean("ok", false)) throw SkyNativeMlsTransportException("mls_delivery_not_accepted")
        val deliveryId = requiredUuid(root, "deliveryId")
        val digest = requiredBase64Url(root, "digest", 43)
        val createdAt = requiredPositiveLong(root, "createdAt")
        val expiresAt = requiredPositiveLong(root, "expiresAt")
        return SkyNativeMlsSendResult(
            deliveryId, digest, createdAt, expiresAt, root.optBoolean("duplicate", false),
        )
    }

    /**
     * Polls one device-specific page. The initial cursor is "0:".
     * Each returned payload is SHA-256 verified before it leaves this class.
     */
    fun pollDeliveries(
        accountPublicId: String,
        conversationId: String,
        after: String = "0:",
        limit: Int = 25,
    ): SkyNativeMlsPollResult {
        validateConversation(conversationId)
        require(limit in 1..MAX_PAGE_SIZE) { "invalid_mls_page_size" }
        require(CURSOR_PATTERN.matches(after)) { "invalid_mls_cursor" }
        val encodedCursor = URLEncoder.encode(after, "UTF-8")
        val path = "/api/v1/conversations/$conversationId/mls/deliveries?after=$encodedCursor&limit=$limit"
        val headers = deviceRegistration.signedRequestHeaders(
            accountPublicId, "GET", path, EMPTY_BODY,
        ) + mapOf("Accept" to "application/json", "Cache-Control" to "no-store")
        val root = request("GET", path, EMPTY_BODY, headers)
        val array = root.optJSONArray("deliveries")
            ?: throw SkyNativeMlsTransportException("invalid_mls_delivery_page")
        if (array.length() > limit) throw SkyNativeMlsTransportException("mls_delivery_page_overflow")
        val parsed = ArrayList<SkyNativeMlsDelivery>(array.length())
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index)
                ?: throw SkyNativeMlsTransportException("invalid_mls_delivery")
            val type = item.optString("type")
            if (type !in PACKET_TYPES) throw SkyNativeMlsTransportException("invalid_mls_packet_type")
            val payload = decodeBase64Url(item.optString("payload"), MAX_PAYLOAD_BYTES)
            val digestBytes = MessageDigest.getInstance("SHA-256").digest(payload)
            val actualDigest = encodeBase64Url(digestBytes)
            digestBytes.fill(0)
            val expectedDigest = requiredBase64Url(item, "digest", 43)
            if (!MessageDigest.isEqual(
                    actualDigest.toByteArray(StandardCharsets.US_ASCII),
                    expectedDigest.toByteArray(StandardCharsets.US_ASCII),
                )) {
                payload.fill(0)
                throw SkyNativeMlsTransportException("mls_delivery_digest_mismatch")
            }
            val delivery = try {
                val keyPackageId = nullableString(item, "keyPackageId")
                if ((type == "welcome") != (keyPackageId != null) ||
                    (keyPackageId != null && !UUID_PATTERN.matches(keyPackageId))) {
                    throw SkyNativeMlsTransportException("mls_welcome_routing_invalid")
                }
                val senderPublicId = requiredString(item, "senderPublicId")
                if (!PUBLIC_ID_PATTERN.matches(senderPublicId)) {
                    throw SkyNativeMlsTransportException("invalid_sender_public_id")
                }
                SkyNativeMlsDelivery(
                    deliveryId = requiredUuid(item, "deliveryId"),
                    clientMessageId = requiredString(item, "clientMessageId").also {
                        if (!CLIENT_MESSAGE_ID_PATTERN.matches(it)) throw SkyNativeMlsTransportException("invalid_client_message_id")
                    },
                    type = type,
                    senderPublicId = senderPublicId,
                    keyPackageId = keyPackageId,
                    digest = expectedDigest,
                    payload = payload,
                    createdAt = requiredPositiveLong(item, "createdAt"),
                    expiresAt = requiredPositiveLong(item, "expiresAt"),
                )
            } catch (error: Exception) {
                // A malformed descriptor must not leave the decoded ciphertext buffer live.
                payload.fill(0)
                throw error
            }
            parsed += delivery
        }
        val cursor = nullableString(root, "nextCursor")
        if (cursor != null && !CURSOR_PATTERN.matches(cursor)) {
            parsed.forEach { it.payload.fill(0) }
            throw SkyNativeMlsTransportException("invalid_mls_next_cursor")
        }
        return SkyNativeMlsPollResult(parsed, cursor)
    }

    fun acknowledgeDelivery(
        accountPublicId: String,
        conversationId: String,
        deliveryId: String,
    ): JSONObject {
        validateConversation(conversationId)
        require(UUID_PATTERN.matches(deliveryId)) { "invalid_delivery_id" }
        val path = "/api/v1/conversations/$conversationId/mls/deliveries/$deliveryId/ack"
        val headers = deviceRegistration.signedRequestHeaders(
            accountPublicId, "POST", path, EMPTY_BODY,
        ) + mapOf("Accept" to "application/json", "Cache-Control" to "no-store")
        return request("POST", path, EMPTY_BODY, headers)
    }

    private fun validateRouting(
        packetType: String,
        welcome: SkyNativeMlsWelcomeRouting?,
        exclusion: SkyNativeMlsCommitExclusion?,
        revocationTarget: String?,
        removalTarget: String?,
    ) {
        if (welcome != null) {
            require(packetType == "welcome" && exclusion == null &&
                revocationTarget == null && removalTarget == null) { "invalid_welcome_routing" }
            require(PUBLIC_ID_PATTERN.matches(welcome.recipientPublicId) &&
                UUID_PATTERN.matches(welcome.keyPackageId)) { "invalid_welcome_routing" }
        } else if (packetType == "welcome") {
            throw IllegalArgumentException("welcome_routing_required")
        }
        if (exclusion != null) {
            require(packetType == "commit" && welcome == null &&
                revocationTarget == null && removalTarget == null) { "invalid_commit_exclusion" }
            require(PUBLIC_ID_PATTERN.matches(exclusion.recipientPublicId) &&
                UUID_PATTERN.matches(exclusion.keyPackageId)) { "invalid_commit_exclusion" }
        }
        if (revocationTarget != null) {
            require(packetType == "commit" && welcome == null && exclusion == null &&
                removalTarget == null && UUID_PATTERN.matches(revocationTarget)) {
                "invalid_revocation_commit_routing"
            }
        }
        if (removalTarget != null) {
            require(packetType == "commit" && welcome == null && exclusion == null &&
                revocationTarget == null && PUBLIC_ID_PATTERN.matches(removalTarget)) {
                "invalid_group_removal_commit_routing"
            }
        }
    }

    private fun request(
        method: String,
        path: String,
        body: ByteArray,
        headers: Map<String, String>,
    ): JSONObject {
        val token = sessionStore.read() ?: throw SkyNativeMlsTransportException("session_missing")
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
            val result = try {
                JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeMlsTransportException("invalid_mls_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeMlsTransportException(
                    result.optString("error", "mls_request_failed"), status,
                )
            }
            return result
        } catch (error: SkyNativeMlsTransportException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMlsTransportException("mls_transport_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMlsTransportException("mls_transport_request_failed")
        } finally {
            bodyCopy?.fill(0)
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            if (total > MAX_RESPONSE_BYTES) {
                buffer.fill(0)
                throw SkyNativeMlsTransportException("mls_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun requiredString(value: JSONObject, key: String): String {
        val result = value.optString(key, "")
        if (result.isBlank() || result == "null") throw SkyNativeMlsTransportException("invalid_$key")
        return result
    }

    private fun nullableString(value: JSONObject, key: String): String? =
        if (value.isNull(key)) null else value.optString(key).takeIf { it.isNotBlank() && it != "null" }

    private fun requiredPositiveLong(value: JSONObject, key: String): Long =
        value.optLong(key, -1L).takeIf { it > 0L }
            ?: throw SkyNativeMlsTransportException("invalid_$key")

    private fun requiredUuid(value: JSONObject, key: String): String =
        requiredString(value, key).also {
            if (!UUID_PATTERN.matches(it)) throw SkyNativeMlsTransportException("invalid_$key")
        }

    private fun requiredBase64Url(value: JSONObject, key: String, expectedLength: Int): String =
        requiredString(value, key).also {
            if (it.length != expectedLength || !BASE64URL_PATTERN.matches(it)) {
                throw SkyNativeMlsTransportException("invalid_$key")
            }
        }

    private fun decodeBase64Url(value: String, maxBytes: Int): ByteArray {
        if (value.isEmpty() || value.length > ((maxBytes + 2) / 3) * 4 ||
            !BASE64URL_PATTERN.matches(value)) {
            throw SkyNativeMlsTransportException("invalid_mls_payload")
        }
        val decoded = try {
            Base64.decode(value, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        } catch (_: Exception) {
            throw SkyNativeMlsTransportException("invalid_mls_payload")
        }
        if (decoded.isEmpty() || decoded.size > maxBytes || encodeBase64Url(decoded) != value) {
            decoded.fill(0)
            throw SkyNativeMlsTransportException("invalid_mls_payload")
        }
        return decoded
    }

    private fun encodeBase64Url(value: ByteArray): String = Base64.encodeToString(
        value, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
    )

    private fun validateConversation(value: String) {
        require(UUID_PATTERN.matches(value)) { "invalid_conversation_id" }
    }

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 20_000
        const val MAX_PAYLOAD_BYTES = 256 * 1024
        const val MAX_RESPONSE_BYTES = 20 * 1024 * 1024
        const val MAX_PAGE_SIZE = 50
        val EMPTY_BODY = ByteArray(0)
        val PACKET_TYPES = setOf("proposal", "commit", "welcome", "application")
        val UUID_PATTERN = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
        val PUBLIC_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val CLIENT_MESSAGE_ID_PATTERN = Regex("^[A-Za-z0-9_-]{16,80}$")
        val CURSOR_PATTERN = Regex("^(?:0:|[0-9]{1,16}:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$", RegexOption.IGNORE_CASE)
        val BASE64URL_PATTERN = Regex("^[A-Za-z0-9_-]+$")
    }
}
