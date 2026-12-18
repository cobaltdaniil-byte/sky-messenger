package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Base64

data class SkyNativeOwnProfile(
    val publicId: String,
    val displayName: String,
    val verified: Boolean,
    val avatarUpdatedAt: Long?,
)

class SkyNativeProfileRepository(context: Context) {
    private val app = context.applicationContext
    private val sessionStore = SkySessionStore(app)

    fun currentProfile(): SkyNativeOwnProfile {
        val root = requestJson("GET", "/api/v1/contacts/me", null)
        val profile = root.optJSONObject("profile")
            ?: throw SkyNativeMessagingException("invalid_profile_response")
        val id = profile.optString("publicId")
        val name = profile.optString("displayName")
        val avatarUpdatedAt = if (profile.isNull("avatarUpdatedAt")) null
            else profile.optLong("avatarUpdatedAt", -1L)
        require(PUBLIC_ID_PATTERN.matches(id) && name.isNotBlank())
        require(avatarUpdatedAt == null || avatarUpdatedAt > 0L)
        return SkyNativeOwnProfile(
            publicId = id,
            displayName = name,
            verified = profile.optBoolean("verified", false),
            avatarUpdatedAt = avatarUpdatedAt,
        )
    }

    fun avatar(publicId: String): ByteArray? {
        require(PUBLIC_ID_PATTERN.matches(publicId))
        val bytes = requestBytes("/api/v1/contacts/avatar?publicId=" + publicId, MAX_AVATAR_BYTES, allowNotFound = true)
            ?: return null
        if (!isJpeg(bytes)) {
            bytes.fill(0)
            throw SkyNativeMessagingException("invalid_avatar_response")
        }
        return bytes
    }

    fun uploadAvatar(jpeg: ByteArray): Long {
        require(jpeg.size in 4..MAX_AVATAR_BYTES && isJpeg(jpeg)) {
            "invalid_avatar"
        }
        val payload = JSONObject().put(
            "imageBase64",
            Base64.getEncoder().encodeToString(jpeg),
        )
        val root = requestJson("PUT", "/api/v1/contacts/avatar", payload)
        val updatedAt = root.optLong("avatarUpdatedAt", -1L)
        if (!root.optBoolean("ok") || updatedAt <= 0L) {
            throw SkyNativeMessagingException(root.optString("error", "avatar_upload_failed"))
        }
        return updatedAt
    }

    fun deleteAvatar() {
        requestJson("DELETE", "/api/v1/contacts/avatar", null)
    }

    private fun requestJson(method: String, path: String, body: JSONObject?): JSONObject {
        require(path.startsWith("/api/v1/") && !path.contains(".."))
        require(method in setOf("GET", "PUT", "DELETE"))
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
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            if (body != null) {
                val encoded = body.toString().toByteArray(StandardCharsets.UTF_8)
                try { connection.outputStream.use { it.write(encoded) } }
                finally { encoded.fill(0) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it, MAX_JSON_BYTES) } ?: ByteArray(0)
            val root = try {
                if (bytes.isEmpty()) JSONObject() else JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeMessagingException("invalid_server_response", status)
            } finally {
                bytes.fill(0)
            }
            if (status !in 200..299) {
                throw SkyNativeMessagingException(root.optString("error", "profile_request_failed"), status)
            }
            return root
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMessagingException("profile_request_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun requestBytes(path: String, maximum: Int, allowNotFound: Boolean): ByteArray? {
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
                setRequestProperty("Accept", "image/jpeg")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                setRequestProperty("Connection", "close")
            }
            val status = connection.responseCode
            if (status == 404 && allowNotFound) return null
            if (status !in 200..299) throw SkyNativeMessagingException("avatar_download_failed", status)
            val type = connection.contentType?.substringBefore(";")?.trim()?.lowercase()
            if (type != "image/jpeg") throw SkyNativeMessagingException("avatar_content_type_invalid", status)
            return connection.inputStream.use { readBounded(it, maximum) }
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMessagingException("avatar_download_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream, maximum: Int): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        try {
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                if (total > maximum) throw SkyNativeMessagingException("avatar_size_exceeded")
                output.write(buffer, 0, count)
            }
            return output.toByteArray()
        } finally {
            buffer.fill(0)
        }
    }

    private fun isJpeg(bytes: ByteArray): Boolean =
        bytes.size >= 4 &&
            bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() &&
            bytes[bytes.size - 2] == 0xff.toByte() && bytes[bytes.size - 1] == 0xd9.toByte()

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val MAX_AVATAR_BYTES = 256 * 1024
        const val MAX_JSON_BYTES = 400 * 1024
        const val CONNECT_TIMEOUT_MS = 10_000
        const val READ_TIMEOUT_MS = 20_000
        val PUBLIC_ID_PATTERN = Regex("^(1|[0-9]{9})$")
    }
}
