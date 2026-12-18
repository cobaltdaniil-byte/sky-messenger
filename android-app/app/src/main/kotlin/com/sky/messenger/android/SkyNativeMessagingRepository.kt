package com.sky.messenger.android

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

data class SkyNativeContact(
    val status: String,
    val createdAt: Long,
    val publicId: String,
    val displayName: String,
    val verified: Boolean,
    val avatarUpdatedAt: Long?,
    val direction: String,
)

data class SkyNativeContactProfile(
    val publicId: String,
    val displayName: String,
    val verified: Boolean,
    val avatarUpdatedAt: Long?,
    val isContact: Boolean,
    val blockedByMe: Boolean,
    val blockedByThem: Boolean,
    val conversationId: String?,
)

data class SkyNativeContactActionResult(
    val conversationId: String?,
    val status: String?,
)

data class SkyNativeConversation(
    val id: String,
    val kind: String,
    val createdAt: Long,
    val otherPublicId: String?,
    val otherDisplayName: String?,
    val otherVerified: Boolean?,
    val groupName: String?,
    val memberCount: Int,
    val latestMessageAt: Long?,
)

data class SkyNativeStoredMessage(
    val id: String,
    val senderIsSelf: Boolean,
    val clientMessageId: String,
    /** Opaque encrypted envelope JSON. Never interpret this as plaintext. */
    val encryptedEnvelopeJson: String,
    val createdAt: Long,
    val deliveredCount: Int,
    val readCount: Int,
)

data class SkyNativeCloudEncryptionConfig(
    val keyId: String,
    val publicKey: String,
)

data class SkyNativeCloudMessage(
    val id: String,
    val clientMessageId: String,
    val senderPublicId: String,
    val senderIsSelf: Boolean,
    /** Null only for legacy MLS ciphertext that the cloud server cannot decrypt. */
    val text: String?,
    val legacyEncrypted: Boolean,
    val createdAt: Long,
    val deliveredCount: Int,
    val readCount: Int,
    val mediaId: String? = null,
    val mediaContentType: String? = null,
    val mediaDurationMs: Long? = null,
    val mediaSizeBytes: Long? = null,
)

data class SkyNativeCloudMessageSendResult(
    val messageId: String,
    val createdAt: Long,
)

class SkyNativeMessagingException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)

/**
 * Read-only native adapter for the existing SKY VDS API.
 *
 * It reuses the authenticated session created by SkyNativeAuthRepository and
 * fetches existing contacts, conversations and encrypted message envelopes.
 * It never connects to PostgreSQL directly. Note: the existing GET history
 * endpoint intentionally records delivered receipts as a server-side effect.
 *
 * Methods are blocking and must run on a background thread. The existing
 * GET /messages endpoint records delivery receipts as part of its contract.
 */
class SkyNativeMessagingRepository(context: Context) {
    private val sessionStore = SkySessionStore(context.applicationContext)

    fun contacts(): List<SkyNativeContact> {
        val root = get("/api/v1/contacts")
        return parseArray(root, "contacts") { item ->
            SkyNativeContact(
                status = requiredString(item, "status"),
                createdAt = requiredLong(item, "created_at"),
                publicId = requiredString(item, "other_public_id"),
                displayName = requiredString(item, "other_display_name"),
                verified = item.optInt("other_verified", 0) == 1 ||
                    item.optString("other_verified") == "1",
                avatarUpdatedAt = nullableLong(item, "other_avatar_updated_at"),
                direction = requiredString(item, "direction"),
            ).also {
                require(it.status in setOf("pending", "accepted", "blocked"))
                require(it.direction == "incoming" || it.direction == "outgoing")
            }
        }
    }

    fun profile(publicId: String): SkyNativeContactProfile {
        require(PUBLIC_ID_PATTERN.matches(publicId)) { "invalid_public_id" }
        val root = get("/api/v1/contacts/profile?publicId=" + publicId)
        val item = root.optJSONObject("profile")
            ?: throw SkyNativeMessagingException("invalid_profile")
        return SkyNativeContactProfile(
            publicId = requiredString(item, "publicId"),
            displayName = requiredString(item, "displayName"),
            verified = item.optBoolean("verified", false),
            avatarUpdatedAt = nullableLong(item, "avatarUpdatedAt"),
            isContact = item.optBoolean("isContact", false),
            blockedByMe = item.optBoolean("blockedByMe", false),
            blockedByThem = item.optBoolean("blockedByThem", false),
            conversationId = nullableString(item, "conversationId"),
        ).also {
            require(PUBLIC_ID_PATTERN.matches(it.publicId))
            require(it.conversationId == null || UUID_PATTERN.matches(it.conversationId))
        }
    }

    fun requestContact(publicId: String) = postContactAction("request", publicId)
    fun acceptContact(publicId: String) = postContactAction("accept", publicId)
    fun cancelContactRequest(publicId: String) = postContactAction("cancel", publicId)
    fun declineContactRequest(publicId: String) = postContactAction("decline", publicId)
    fun blockContact(publicId: String) = postContactAction("block", publicId)
    fun unblockContact(publicId: String) = postContactAction("unblock", publicId)
    fun deleteContact(publicId: String) = postContactAction("delete", publicId)

    fun openDirectConversation(publicId: String): SkyNativeContactActionResult {
        val root = post("/api/v1/contacts/open", JSONObject().put("publicId", publicId))
        return SkyNativeContactActionResult(
            conversationId = requiredString(root, "conversationId"),
            status = null,
        ).also { require(UUID_PATTERN.matches(it.conversationId!!)) }
    }

    private fun postContactAction(action: String, publicId: String): SkyNativeContactActionResult {
        require(action in CONTACT_ACTIONS) { "invalid_contact_action" }
        require(PUBLIC_ID_PATTERN.matches(publicId)) { "invalid_public_id" }
        val root = post("/api/v1/contacts/" + action, JSONObject().put("publicId", publicId))
        return SkyNativeContactActionResult(
            conversationId = nullableString(root, "conversationId"),
            status = nullableString(root, "status"),
        )
    }

    fun conversations(): List<SkyNativeConversation> {
        val root = get("/api/v1/conversations")
        return parseArray(root, "conversations") { item ->
            SkyNativeConversation(
                id = requiredString(item, "conversation_uuid"),
                kind = requiredString(item, "kind"),
                createdAt = requiredLong(item, "created_at"),
                otherPublicId = nullableString(item, "other_public_id"),
                otherDisplayName = nullableString(item, "other_display_name"),
                otherVerified = nullableBoolean(item, "other_verified"),
                groupName = nullableString(item, "group_name"),
                memberCount = item.optInt("member_count", 0),
                latestMessageAt = nullableLong(item, "latest_message_at"),
            ).also {
                require(UUID_PATTERN.matches(it.id))
                require(it.kind == "direct" || it.kind == "group")
                require(it.memberCount >= 0)
            }
        }
    }

    /**
     * Fetches one existing conversation history page.
     * before is an exclusive millisecond timestamp cursor; null loads newest.
     */
    fun messages(
        conversationId: String,
        before: Long? = null,
        limit: Int = 50,
    ): List<SkyNativeStoredMessage> {
        require(UUID_PATTERN.matches(conversationId)) { "invalid_conversation_id" }
        require(limit in 1..100) { "invalid_message_page_size" }
        require(before == null || before > 0L) { "invalid_message_cursor" }

        val path = buildString {
            append("/api/v1/conversations/")
            append(conversationId)
            append("/messages?limit=")
            append(limit)
            if (before != null) {
                append("&before=")
                append(before)
            }
        }
        val root = get(path)
        return parseArray(root, "messages") { item ->
            val senderFlag = item.optInt("sender_is_self", -1)
            require(senderFlag == 0 || senderFlag == 1)
            SkyNativeStoredMessage(
                id = requiredString(item, "message_uuid"),
                senderIsSelf = senderFlag == 1,
                clientMessageId = requiredString(item, "client_message_id"),
                encryptedEnvelopeJson = requiredString(item, "envelope_json"),
                createdAt = requiredLong(item, "created_at"),
                deliveredCount = item.optInt("delivered_count", 0),
                readCount = item.optInt("read_count", 0),
            ).also {
                require(UUID_PATTERN.matches(it.id))
                require(it.clientMessageId.matches(CLIENT_MESSAGE_ID_PATTERN))
                require(it.deliveredCount >= 0 && it.readCount >= 0)
                // Validate JSON framing only. The envelope remains ciphertext.
                JSONObject(it.encryptedEnvelopeJson)
            }
        }
    }

    /** Fetches and pins the VDS cloud-message encryption key for this session. */
    fun messageEncryptionConfig(): SkyNativeCloudEncryptionConfig {
        val root = get("/api/v1/messages/crypto-config")
        if (root.optInt("version", -1) != 1 ||
            requiredString(root, "algorithm") != SkyCloudMessageCrypto.ALGORITHM) {
            throw SkyNativeMessagingException("message_encryption_unsupported")
        }
        val publicKey = requiredString(root, "publicKey")
        val keyId = requiredString(root, "keyId")
        val actualKeyId = try {
            SkyCloudMessageCrypto.keyId(publicKey)
        } catch (_: Exception) {
            throw SkyNativeMessagingException("message_encryption_config_invalid")
        }
        if (actualKeyId != keyId) {
            throw SkyNativeMessagingException("message_encryption_key_mismatch")
        }
        return SkyNativeCloudEncryptionConfig(keyId, publicKey)
    }

    /**
     * Fetches one bounded cloud-history page. The VDS decrypts only the
     * server-readable cloud envelope and returns plaintext over this HTTPS
     * session. Legacy MLS rows remain opaque and are represented with text=null.
     */
    fun cloudMessages(
        conversationId: String,
        before: Long? = null,
        limit: Int = 50,
    ): List<SkyNativeCloudMessage> {
        require(UUID_PATTERN.matches(conversationId)) { "invalid_conversation_id" }
        require(limit in 1..100) { "invalid_message_page_size" }
        require(before == null || before > 0L) { "invalid_message_cursor" }
        val path = buildString {
            append("/api/v1/conversations/")
            append(conversationId)
            append("/messages?limit=")
            append(limit)
            if (before != null) {
                append("&before=")
                append(before)
            }
        }
        val root = get(path)
        return parseArray(root, "messages") { item ->
            val senderFlag = item.optInt("sender_is_self", -1)
            require(senderFlag == 0 || senderFlag == 1)
            val legacy = item.optBoolean("legacy_encrypted", false)
            val text = nullableString(item, "text")
            require(legacy || !text.isNullOrBlank())
            SkyNativeCloudMessage(
                id = requiredString(item, "message_uuid"),
                clientMessageId = requiredString(item, "client_message_id"),
                senderPublicId = requiredString(item, "sender_public_id"),
                senderIsSelf = senderFlag == 1,
                text = text,
                legacyEncrypted = legacy,
                createdAt = requiredLong(item, "created_at"),
                deliveredCount = item.optInt("delivered_count", 0),
                readCount = item.optInt("read_count", 0),
                mediaId = nullableString(item, "media_id"),
                mediaContentType = nullableString(item, "media_content_type"),
                mediaDurationMs = nullableLong(item, "media_duration_ms"),
                mediaSizeBytes = nullableLong(item, "media_size_bytes"),
            ).also {
                require(UUID_PATTERN.matches(it.id))
                require(it.clientMessageId.matches(CLIENT_MESSAGE_ID_PATTERN))
                require(PUBLIC_ID_PATTERN.matches(it.senderPublicId))
                require(it.deliveredCount >= 0 && it.readCount >= 0)
                require(it.legacyEncrypted == (it.text == null))
                val mediaId = it.mediaId
                val mediaContentType = it.mediaContentType
                val mediaDurationMs = it.mediaDurationMs
                val mediaSizeBytes = it.mediaSizeBytes
                val mediaFields = listOf(mediaId, mediaContentType, mediaDurationMs, mediaSizeBytes)
                require(mediaFields.all { field -> field == null } || mediaFields.all { field -> field != null })
                if (mediaId != null) {
                    val safeContentType = requireNotNull(mediaContentType)
                    val safeDuration = requireNotNull(mediaDurationMs)
                    val safeSize = requireNotNull(mediaSizeBytes)
                    require(UUID_PATTERN.matches(mediaId))
                    require(safeContentType in VOICE_CONTENT_TYPES)
                    require(safeDuration in 1_000L..120_000L)
                    require(safeSize in 1L..MAX_VOICE_MEDIA_BYTES.toLong())
                    require(SkyVoiceMessageFormat.parse(it.text)?.let { marker ->
                        marker.mediaId == mediaId.lowercase() &&
                            marker.contentType == safeContentType &&
                            marker.durationMs == safeDuration &&
                            marker.sizeBytes.toLong() == safeSize
                    } == true)
                }
            }
        }
    }

    /**
     * Downloads a voice attachment through the authenticated conversation media endpoint.
     * The server returns the verified audio bytes; this method never accepts arbitrary URLs.
     */
    fun voiceMessageMedia(
        conversationId: String,
        clientMessageId: String,
        expectedContentType: String,
        expectedSizeBytes: Int,
    ): ByteArray {
        require(UUID_PATTERN.matches(conversationId)) { "invalid_conversation_id" }
        require(clientMessageId.matches(CLIENT_MESSAGE_ID_PATTERN)) { "invalid_client_message_id" }
        require(expectedContentType in VOICE_CONTENT_TYPES) { "invalid_voice_content_type" }
        require(expectedSizeBytes in 1..MAX_VOICE_MEDIA_BYTES) { "invalid_voice_size" }
        val path = "/api/v1/conversations/" + conversationId +
            "/messages/" + clientMessageId + "/media"
        return getBinary(path, expectedContentType, expectedSizeBytes)
    }

    /** Sends only the opaque encrypted envelope; no plaintext is placed in the request body. */
    fun sendCloudMessage(
        conversationId: String,
        clientMessageId: String,
        envelope: JSONObject,
    ): SkyNativeCloudMessageSendResult {
        require(UUID_PATTERN.matches(conversationId)) { "invalid_conversation_id" }
        require(clientMessageId.matches(CLIENT_MESSAGE_ID_PATTERN)) { "invalid_client_message_id" }
        require(envelope.optInt("version", -1) == 1)
        require(envelope.optString("algorithm") == SkyCloudMessageCrypto.ALGORITHM)
        require(envelope.optString("wrappedKey").length == 512)
        val root = post(
            "/api/v1/conversations/" + conversationId + "/messages",
            JSONObject()
                .put("clientMessageId", clientMessageId)
                .put("envelope", envelope),
        )
        return SkyNativeCloudMessageSendResult(
            messageId = requiredString(root, "messageId"),
            createdAt = requiredLong(root, "createdAt"),
        ).also { require(UUID_PATTERN.matches(it.messageId)) }
    }


    /** Confirms that this registered Android device received a generic FCM wake-up. */
    fun markMessageDelivered(conversationId: String, messageId: String) {
        require(UUID_PATTERN.matches(conversationId) && UUID_PATTERN.matches(messageId)) {
            "invalid_delivery_receipt_context"
        }
        post(
            "/api/v1/conversations/" + conversationId + "/messages/" + messageId + "/delivered",
            JSONObject(),
        )
    }

    fun markConversationRead(conversationId: String) {
        require(UUID_PATTERN.matches(conversationId)) { "invalid_conversation_id" }
        post("/api/v1/conversations/" + conversationId + "/read", JSONObject())
    }

    private fun get(path: String): JSONObject = request(path, "GET", null)

    private fun post(path: String, body: JSONObject): JSONObject = request(path, "POST", body)

    private fun getBinary(path: String, expectedContentType: String, expectedSizeBytes: Int): ByteArray {
        require(path.startsWith("/api/v1/") && !path.contains("..")) { "api_path_rejected" }
        val token = sessionStore.read() ?: throw SkyNativeMessagingException("session_missing")
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", expectedContentType)
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Pragma", "no-cache")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                val errorBytes = connection.errorStream?.use { readBounded(it, MAX_BINARY_ERROR_BYTES) }
                    ?: ByteArray(0)
                val code = try {
                    JSONObject(String(errorBytes, StandardCharsets.UTF_8))
                        .optString("error", "voice_message_media_unavailable")
                } catch (_: Exception) {
                    "voice_message_media_unavailable"
                } finally {
                    errorBytes.fill(0)
                }
                throw SkyNativeMessagingException(code, status)
            }
            val responseType = connection.contentType
                ?.substringBefore(';')
                ?.trim()
                ?.lowercase()
            if (responseType != expectedContentType) {
                throw SkyNativeMessagingException("voice_message_media_content_type_mismatch", status)
            }
            val declaredLength = connection.contentLengthLong
            if (declaredLength > 0L && declaredLength != expectedSizeBytes.toLong()) {
                throw SkyNativeMessagingException("voice_message_media_size_mismatch", status)
            }
            val bytes = connection.inputStream.use { readBounded(it, MAX_VOICE_MEDIA_BYTES) }
            if (bytes.size != expectedSizeBytes) {
                bytes.fill(0)
                throw SkyNativeMessagingException("voice_message_media_size_mismatch", status)
            }
            return bytes
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMessagingException("voice_message_media_download_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun request(path: String, method: String, body: JSONObject?): JSONObject {
        require(path.startsWith("/api/v1/") && !path.contains("..")) {
            "api_path_rejected"
        }
        require(method == "GET" || method == "POST") { "api_method_rejected" }
        val token = sessionStore.read() ?: throw SkyNativeMessagingException("session_missing")
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Pragma", "no-cache")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            if (body != null) {
                val payload = body.toString().toByteArray(StandardCharsets.UTF_8)
                try {
                    connection.outputStream.use { it.write(payload) }
                } finally {
                    payload.fill(0)
                }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it) } ?: ByteArray(0)
            val response = try {
                JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeMessagingException("invalid_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeMessagingException(response.optString("error", "request_failed"), status)
            }
            return response
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMessagingException("native_api_request_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBounded(
        input: java.io.InputStream,
        maxBytes: Int = MAX_RESPONSE_BYTES,
    ): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            if (total > maxBytes) {
                buffer.fill(0)
                throw SkyNativeMessagingException("server_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun <T> parseArray(root: JSONObject, key: String, parse: (JSONObject) -> T): List<T> {
        val array = root.optJSONArray(key) ?: throw SkyNativeMessagingException("invalid_$key")
        if (array.length() > MAX_ITEMS) throw SkyNativeMessagingException("too_many_$key")
        return (0 until array.length()).map { index ->
            val item = array.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_$key")
            try {
                parse(item)
            } catch (_: Exception) {
                throw SkyNativeMessagingException("invalid_$key")
            }
        }
    }

    private fun requiredString(value: JSONObject, key: String): String {
        val result = value.optString(key, "")
        require(result.isNotBlank() && result != "null")
        return result
    }

    private fun nullableString(value: JSONObject, key: String): String? {
        if (value.isNull(key)) return null
        return value.optString(key).takeIf { it.isNotBlank() && it != "null" }
    }

    private fun requiredLong(value: JSONObject, key: String): Long {
        val result = value.optLong(key, -1L)
        require(result > 0L)
        return result
    }

    private fun nullableLong(value: JSONObject, key: String): Long? =
        if (value.isNull(key)) null else value.optLong(key).takeIf { it > 0L }

    private fun nullableBoolean(value: JSONObject, key: String): Boolean? {
        if (value.isNull(key)) return null
        return when (value.opt(key)) {
            is Boolean -> value.optBoolean(key)
            is Number -> value.optInt(key) == 1
            is String -> value.optString(key) == "1" || value.optString(key).equals("true", true)
            else -> null
        }
    }

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 15_000
        const val MAX_RESPONSE_BYTES = 8 * 1024 * 1024
        const val MAX_VOICE_MEDIA_BYTES = 6 * 1024 * 1024
        const val MAX_BINARY_ERROR_BYTES = 16 * 1024
        const val MAX_ITEMS = 200
        val VOICE_CONTENT_TYPES = setOf("audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg")
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
        val PUBLIC_ID_PATTERN = Regex("^(1|[0-9]{9})$")
        val CONTACT_ACTIONS = setOf("request", "accept", "cancel", "decline", "block", "unblock", "delete")
        val CLIENT_MESSAGE_ID_PATTERN = Regex("^[A-Za-z0-9_-]{16,80}$")
    }
}
