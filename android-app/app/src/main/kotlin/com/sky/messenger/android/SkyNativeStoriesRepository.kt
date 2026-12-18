package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.UUID

data class SkyNativeStory(
    val id: String,
    val kind: String,
    val contentType: String,
    val authorPublicId: String,
    val authorName: String,
    val authorVerified: Boolean,
    val createdAt: Long,
    val expiresAt: Long,
    val viewed: Boolean,
    val reactionCount: Int,
    val myReaction: String?,
    val viewerCount: Int?,
)

data class SkyNativeStoryViewer(
    val publicId: String,
    val displayName: String,
    val verified: Boolean,
    val viewedAt: Long,
)

class SkyNativeStoriesRepository(context: Context) {
    private val sessionStore = SkySessionStore(context.applicationContext)

    fun listStories(): List<SkyNativeStory> {
        val root = request("/api/v1/stories", "GET")
        val rows = root.optJSONArray("stories") ?: throw SkyNativeMessagingException("invalid_stories")
        if (rows.length() > MAX_STORIES) throw SkyNativeMessagingException("too_many_stories")
        return (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_story")
            val story = SkyNativeStory(
                id = item.optString("id"),
                kind = item.optString("kind"),
                contentType = item.optString("contentType"),
                authorPublicId = item.optString("authorPublicId"),
                authorName = item.optString("authorName"),
                authorVerified = item.optBoolean("authorVerified", false),
                createdAt = item.optLong("createdAt", -1L),
                expiresAt = item.optLong("expiresAt", -1L),
                viewed = item.optBoolean("viewed", false),
                reactionCount = item.optInt("reactionCount", 0),
                myReaction = item.optString("myReaction").takeIf { it.isNotBlank() && it != "null" },
                viewerCount = if (item.isNull("viewerCount")) null else item.optInt("viewerCount"),
            )
            require(UUID_PATTERN.matches(story.id))
            require(story.kind in setOf("photo", "video", "text"))
            require(story.authorPublicId.matches(PUBLIC_ID_PATTERN))
            require(story.authorName.isNotBlank())
            require(story.createdAt > 0L && story.expiresAt > story.createdAt)
            require(story.reactionCount >= 0)
            story
        }
    }

    fun createStory(
        kind: String,
        contentType: String,
        content: ByteArray,
        thumbnail: ByteArray? = null,
    ): SkyNativeStory {
        require(kind in setOf("text", "photo", "video")) { "story_kind_invalid" }
        require(content.isNotEmpty() && content.size <= MAX_CONTENT_BYTES) { "story_content_size_invalid" }
        if (kind == "text") {
            require(contentType == "text/plain" && thumbnail == null)
            val value = String(content, StandardCharsets.UTF_8).trim()
            require(value.isNotBlank() && value.codePointCount(0, value.length) <= 2_000) {
                "story_text_invalid"
            }
        } else {
            require(thumbnail != null && thumbnail.isNotEmpty() && thumbnail.size <= MAX_THUMBNAIL_BYTES) {
                "story_thumbnail_required"
            }
            if (kind == "photo") require(contentType in setOf("image/jpeg", "image/png", "image/webp"))
            if (kind == "video") require(contentType in setOf("video/mp4", "video/webm"))
        }

        val account = SkyNativeAuthRepositoryAccount.read(sessionStore)
        val keyConfig = request("/api/v1/messages/crypto-config", "GET")
        require(keyConfig.optInt("version", -1) == 1 &&
            keyConfig.optString("algorithm") == SkyCloudMessageCrypto.ALGORITHM) {
            "message_encryption_unsupported"
        }
        val publicKey = keyConfig.optString("publicKey")
        val keyId = keyConfig.optString("keyId")
        require(SkyCloudMessageCrypto.keyId(publicKey) == keyId) { "message_encryption_key_mismatch" }

        val storyId = UUID.randomUUID().toString()
        val contentEnvelope = SkyCloudMediaCrypto.encrypt(
            publicKey, keyId, storyId, account, "content", content,
        )
        val body = JSONObject()
            .put("storyId", storyId)
            .put("kind", kind)
            .put("contentType", contentType)
            .put("contentEnvelope", contentEnvelope)
            .put("audienceMode", "contacts")
        if (thumbnail != null) {
            body.put(
                "thumbnailEnvelope",
                SkyCloudMediaCrypto.encrypt(publicKey, keyId, storyId, account, "thumbnail", thumbnail),
            )
        }
        val result = request("/api/v1/stories", "POST", body)
        val created = result.optJSONObject("story") ?: throw SkyNativeMessagingException("invalid_story_response")
        return SkyNativeStory(
            id = created.optString("id"),
            kind = created.optString("kind"),
            contentType = created.optString("contentType"),
            authorPublicId = account,
            authorName = "",
            authorVerified = false,
            createdAt = created.optLong("createdAt", System.currentTimeMillis()),
            expiresAt = created.optLong("expiresAt", System.currentTimeMillis() + 86_400_000L),
            viewed = true,
            reactionCount = 0,
            myReaction = null,
            viewerCount = created.optInt("viewerCount", 0),
        ).also { require(UUID_PATTERN.matches(it.id)) }
    }

    fun content(storyId: String): ByteArray {
        require(UUID_PATTERN.matches(storyId)) { "story_id_invalid" }
        return requestBytes("/api/v1/stories/$storyId/content", MAX_CONTENT_BYTES)
    }

    fun react(storyId: String, reaction: String?) {
        require(UUID_PATTERN.matches(storyId)) { "story_id_invalid" }
        if (reaction != null) require(reaction in REACTIONS) { "story_reaction_invalid" }
        if (reaction == null) request("/api/v1/stories/$storyId/reaction", "DELETE")
        else request(
            "/api/v1/stories/$storyId/reaction",
            "PUT",
            JSONObject().put("reaction", reaction),
        )
    }

    fun viewers(storyId: String): List<SkyNativeStoryViewer> {
        require(UUID_PATTERN.matches(storyId)) { "story_id_invalid" }
        val root = request("/api/v1/stories/$storyId/viewers", "GET")
        val rows = root.optJSONArray("viewers") ?: throw SkyNativeMessagingException("invalid_story_viewers")
        if (rows.length() > MAX_VIEWERS) throw SkyNativeMessagingException("too_many_story_viewers")
        return (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_story_viewer")
            SkyNativeStoryViewer(
                publicId = item.optString("publicId"),
                displayName = item.optString("displayName"),
                verified = item.optBoolean("verified", false),
                viewedAt = item.optLong("viewedAt", -1L),
            ).also {
                require(it.publicId.matches(PUBLIC_ID_PATTERN))
                require(it.displayName.isNotBlank() && it.viewedAt > 0L)
            }
        }
    }

    fun delete(storyId: String) {
        require(UUID_PATTERN.matches(storyId)) { "story_id_invalid" }
        request("/api/v1/stories/$storyId", "DELETE")
    }

    private fun request(
        path: String,
        method: String,
        body: JSONObject? = null,
    ): JSONObject {
        require(path.startsWith("/api/v1/") && !path.contains(".."))
        require(method in setOf("GET", "POST", "PUT", "DELETE"))
        val token = sessionStore.read() ?: throw SkyNativeMessagingException("session_missing")
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                doInput = true
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            if (body != null) {
                val bytes = body.toString().toByteArray(StandardCharsets.UTF_8)
                try { connection.outputStream.use { it.write(bytes) } }
                finally { bytes.fill(0) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it, MAX_JSON_BYTES) } ?: ByteArray(0)
            val result = try {
                if (bytes.isEmpty()) JSONObject() else JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeMessagingException("invalid_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeMessagingException(result.optString("error", "request_failed"), status)
            }
            return result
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

    private fun requestBytes(path: String, maximumBytes: Int): ByteArray {
        require(path.startsWith("/api/v1/") && !path.contains(".."))
        val token = sessionStore.read() ?: throw SkyNativeMessagingException("session_missing")
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/octet-stream")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                val stream = connection.errorStream
                val bytes = stream?.use { readBounded(it, 16 * 1024) } ?: ByteArray(0)
                val code = try { JSONObject(String(bytes, StandardCharsets.UTF_8)).optString("error", "request_failed") }
                    catch (_: Exception) { "request_failed" }
                bytes.fill(0)
                throw SkyNativeMessagingException(code, status)
            }
            val stream = connection.inputStream ?: throw SkyNativeMessagingException("empty_story_content")
            return stream.use { readBounded(it, maximumBytes) }.also {
                if (it.isEmpty()) throw SkyNativeMessagingException("empty_story_content")
            }
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream, maxBytes: Int): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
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

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 30_000
        const val MAX_JSON_BYTES = 9 * 1024 * 1024
        const val MAX_CONTENT_BYTES = 6 * 1024 * 1024
        const val MAX_THUMBNAIL_BYTES = 256 * 1024
        const val MAX_STORIES = 300
        const val MAX_VIEWERS = 500
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
        val PUBLIC_ID_PATTERN = Regex("^(1|[0-9]{9})$")
        val REACTIONS = setOf("❤️", "👍", "😂", "🔥", "👏", "😮", "😢")
    }
}

/** Resolve the authenticated public ID without exposing the session token. */
private object SkyNativeAuthRepositoryAccount {
    fun read(store: SkySessionStore): String {
        val token = store.read() ?: throw SkyNativeMessagingException("session_missing")
        return try {
            val connection = (URL("https://msg.cobaltinc.ru/api/v1/auth/me").openConnection() as HttpURLConnection)
            try {
                connection.requestMethod = "GET"
                connection.connectTimeout = 8_000
                connection.readTimeout = 15_000
                connection.setRequestProperty("Cookie", "__Host-sky_session=$token")
                connection.setRequestProperty("Accept", "application/json")
                val status = connection.responseCode
                if (status !in 200..299) throw SkyNativeMessagingException("not_authenticated", status)
                val body = connection.inputStream.use { it.readBytes() }
                try {
                    val account = JSONObject(String(body, StandardCharsets.UTF_8)).optJSONObject("account")
                        ?: throw SkyNativeMessagingException("account_missing")
                    account.optString("id").also { require(it.matches(Regex("^(1|[0-9]{9})$"))) }
                } finally {
                    body.fill(0)
                }
            } finally {
                connection.disconnect()
            }
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: Exception) {
            throw SkyNativeMessagingException("account_lookup_failed")
        }
    }
}
