package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.UUID

data class SkyNativeGroupMember(
    val publicId: String,
    val displayName: String,
    val verified: Boolean,
    val role: String,
    val status: String,
)

data class SkyNativeGroupInfo(
    val conversationId: String,
    val groupName: String,
    val description: String,
    val members: List<SkyNativeGroupMember>,
    val isCreator: Boolean,
    val canInvite: Boolean,
    val canManageAdmins: Boolean,
    val canEditDetails: Boolean,
)

data class SkyNativeGroupInviteLink(
    val id: String,
    val url: String,
    val expiresAt: Long,
    val usesCount: Int,
    val maxUses: Int,
)

data class SkyNativeGroupJoinRequest(
    val id: String,
    val publicId: String,
    val displayName: String,
    val createdAt: Long,
)

/** Native client for the existing account-scoped group management API. */
class SkyNativeGroupsRepository(context: Context) {
    private val sessionStore = SkySessionStore(context.applicationContext)

    fun createGroup(memberPublicId: String, groupName: String): String {
        require(PUBLIC_ID_PATTERN.matches(memberPublicId)) { "invalid_public_id" }
        val cleanName = groupName.trim()
        require(cleanName.isNotEmpty() && cleanName.codePointCount(0, cleanName.length) <= 64) {
            "invalid_group_name"
        }
        // Group creation requires a registered device, unlike ordinary cloud messages.
        val account = SkyNativeAuthRepository(context.applicationContext).currentAccount()
            ?: throw SkyNativeMessagingException("session_missing")
        SkyNativeDeviceRegistrationRepository(context.applicationContext).ensureRegistered(account.id)
        val root = request(
            "/api/v1/conversations/groups",
            "POST",
            JSONObject()
                .put("conversationId", UUID.randomUUID().toString())
                .put("memberPublicId", memberPublicId)
                .put("groupName", cleanName),
        )
        return root.optString("conversationId").takeIf { UUID_PATTERN.matches(it) }
            ?: throw SkyNativeMessagingException("invalid_group_create_response")
    }

    fun info(conversationId: String): SkyNativeGroupInfo {
        val root = request("/api/v1/conversations/$conversationId/members", "GET")
        val rows = root.optJSONArray("members") ?: throw SkyNativeMessagingException("invalid_group_members")
        if (rows.length() > MAX_MEMBERS) throw SkyNativeMessagingException("too_many_group_members")
        val members = (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_group_member")
            SkyNativeGroupMember(
                publicId = item.optString("public_id"),
                displayName = item.optString("display_name"),
                verified = bool(item, "is_verified"),
                role = item.optString("role", "member"),
                status = item.optString("status", "joined"),
            ).also {
                require(PUBLIC_ID_PATTERN.matches(it.publicId))
                require(it.displayName.isNotBlank())
                require(it.role in setOf("owner", "admin", "member"))
                require(it.status == "joined")
            }
        }
        return SkyNativeGroupInfo(
            conversationId = requireUuid(conversationId),
            groupName = root.optString("groupName").ifBlank { "Группа" },
            description = root.optString("description"),
            members = members,
            isCreator = root.optBoolean("isCreatorDevice", false),
            canInvite = root.optBoolean("canInvite", false),
            canManageAdmins = root.optBoolean("canManageAdmins", false),
            canEditDetails = root.optBoolean("canEditDetails", false),
        )
    }

    fun rename(conversationId: String, name: String) {
        requireUuid(conversationId)
        val clean = name.trim()
        require(clean.isNotEmpty() && clean.codePointCount(0, clean.length) <= 64) {
            "invalid_group_name"
        }
        request("/api/v1/conversations/$conversationId/name", "PATCH", JSONObject().put("groupName", clean))
    }

    fun updateDescription(conversationId: String, description: String) {
        requireUuid(conversationId)
        require(description.trim().codePointCount(0, description.trim().length) <= 280) {
            "invalid_group_description"
        }
        request(
            "/api/v1/conversations/$conversationId/description",
            "PATCH",
            JSONObject().put("description", description.trim()),
        )
    }

    fun setAdmin(conversationId: String, publicId: String, admin: Boolean) {
        requireUuid(conversationId)
        require(PUBLIC_ID_PATTERN.matches(publicId))
        request(
            "/api/v1/conversations/$conversationId/admins",
            "PUT",
            JSONObject().put("memberPublicId", publicId).put("role", if (admin) "admin" else "member"),
        )
    }

    fun removeMember(conversationId: String, publicId: String) {
        requireUuid(conversationId)
        require(PUBLIC_ID_PATTERN.matches(publicId))
        request(
            "/api/v1/conversations/$conversationId/members",
            "DELETE",
            JSONObject().put("memberPublicId", publicId),
        )
    }

    fun createInviteLink(conversationId: String, expiresInHours: Int): SkyNativeGroupInviteLink {
        requireUuid(conversationId)
        require(expiresInHours in setOf(24, 168, 720))
        val root = request(
            "/api/v1/conversations/$conversationId/invite-links",
            "POST",
            JSONObject().put("expiresInHours", expiresInHours),
        )
        return SkyNativeGroupInviteLink(
            id = root.optString("inviteLinkId"),
            url = root.optString("inviteUrl"),
            expiresAt = root.optLong("expiresAt", -1L),
            usesCount = 0,
            maxUses = root.optInt("maxUses", 100),
        ).also {
            require(UUID_PATTERN.matches(it.id) && it.url.startsWith("https://msg.cobaltinc.ru/#join="))
            require(it.expiresAt > 0L && it.maxUses in 1..100)
        }
    }

    fun pendingRequests(conversationId: String): List<SkyNativeGroupJoinRequest> {
        requireUuid(conversationId)
        val root = request("/api/v1/conversations/$conversationId/join-requests", "GET")
        val rows = root.optJSONArray("requests") ?: throw SkyNativeMessagingException("invalid_group_join_requests")
        if (rows.length() > MAX_MEMBERS) throw SkyNativeMessagingException("too_many_group_join_requests")
        return (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_group_join_request")
            SkyNativeGroupJoinRequest(
                id = item.optString("request_uuid"),
                publicId = item.optString("public_id"),
                displayName = item.optString("display_name"),
                createdAt = item.optLong("created_at", -1L),
            ).also {
                require(UUID_PATTERN.matches(it.id))
                require(PUBLIC_ID_PATTERN.matches(it.publicId) && it.displayName.isNotBlank() && it.createdAt > 0)
            }
        }
    }

    fun decideRequest(conversationId: String, requestId: String, approve: Boolean) {
        requireUuid(conversationId)
        requireUuid(requestId)
        request(
            "/api/v1/conversations/$conversationId/join-requests/$requestId",
            "POST",
            JSONObject().put("decision", if (approve) "approve" else "decline"),
        )
    }

    fun redeemInviteLink(token: String): Pair<String, String> {
        require(INVITE_TOKEN_PATTERN.matches(token)) { "invalid_group_invite_token" }
        val account = SkyNativeAuthRepository(context.applicationContext).currentAccount()
            ?: throw SkyNativeMessagingException("session_missing")
        SkyNativeDeviceRegistrationRepository(context.applicationContext).ensureRegistered(account.id)
        val root = request(
            "/api/v1/conversations/invite-links/redeem",
            "POST",
            JSONObject().put("token", token),
        )
        val id = root.optString("conversationId")
        requireUuid(id)
        return id to root.optString("groupName", "Группа")
    }

    private fun request(path: String, method: String, body: JSONObject? = null): JSONObject {
        require(path.startsWith("/api/v1/") && !path.contains(".."))
        require(method in ALLOWED_METHODS)
        val cookie = sessionStore.read() ?: throw SkyNativeMessagingException("session_missing")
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
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + cookie)
                setRequestProperty("Connection", "close")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            if (body != null) {
                val payload = body.toString().toByteArray(StandardCharsets.UTF_8)
                try { connection.outputStream.use { it.write(payload) } } finally { payload.fill(0) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it, 128 * 1024) } ?: ByteArray(0)
            val root = try { JSONObject(String(bytes, StandardCharsets.UTF_8)) }
                catch (_: Exception) { throw SkyNativeMessagingException("invalid_server_response", status) }
                finally { bytes.fill(0) }
            if (status !in 200..299) {
                throw SkyNativeMessagingException(root.optString("error", "group_request_failed"), status)
            }
            return root
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMessagingException("group_api_request_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun bool(value: JSONObject, key: String): Boolean = when (value.opt(key)) {
        is Boolean -> value.optBoolean(key)
        is Number -> value.optInt(key) == 1
        is String -> value.optString(key) == "1" || value.optString(key).equals("true", true)
        else -> false
    }

    private fun requireUuid(value: String): String {
        require(UUID_PATTERN.matches(value)) { "invalid_conversation_id" }
        return value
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
        const val READ_TIMEOUT_MS = 15_000
        const val MAX_MEMBERS = 500
        val ALLOWED_METHODS = setOf("GET", "POST", "PUT", "PATCH", "DELETE")
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
        val PUBLIC_ID_PATTERN = Regex("^(1|[0-9]{9})$")
        val INVITE_TOKEN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}
