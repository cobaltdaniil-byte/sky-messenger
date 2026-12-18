package com.sky.messenger.android

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.OkHttpClient

data class SkyNativeBot(
    val id: String,
    val botId: String,
    val username: String?,
    val name: String,
    val description: String,
    val status: String,
    val visibility: String,
    val commands: List<String>,
)

data class SkyNativePublicBot(
    val botId: String,
    val username: String?,
    val name: String,
    val description: String,
    val commands: List<String>,
)

data class SkyNativeBotChat(
    val chatId: String,
    val botId: String,
    val botName: String,
    val botDescription: String,
    val createdAt: Long,
    val lastMessageAt: Long,
)

data class SkyNativeBotMessage(
    val id: String,
    val sender: String,
    val text: String,
    val createdAt: Long,
)

data class SkyNativeCreatedBot(
    val bot: SkyNativeBot,
    val token: String,
)

class SkyNativeBotsRepository(context: Context) {
    private val sessionStore = SkySessionStore(context.applicationContext)
    private val http = OkHttpClient.Builder()
        .connectTimeout(CONNECT_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
        .readTimeout(READ_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
        .callTimeout(CALL_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
        .build()

    fun ownedBots(): List<SkyNativeBot> {
        val root = request("/api/v1/my-bots", "GET")
        val rows = root.optJSONArray("bots") ?: throw SkyNativeMessagingException("invalid_owned_bots")
        if (rows.length() > 100) throw SkyNativeMessagingException("too_many_owned_bots")
        return (0 until rows.length()).map { index -> parseOwnedBot(rows.optJSONObject(index) ?: invalidBot()) }
    }

    fun catalog(): List<SkyNativePublicBot> {
        val root = request("/api/v1/bots", "GET")
        val rows = root.optJSONArray("bots") ?: throw SkyNativeMessagingException("invalid_bot_catalog")
        if (rows.length() > 100) throw SkyNativeMessagingException("too_many_public_bots")
        return (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_public_bot")
            SkyNativePublicBot(
                botId = item.optString("botId"),
                username = nullableString(item, "username"),
                name = item.optString("name"),
                description = item.optString("description"),
                commands = stringArray(item.optJSONArray("commands")),
            ).also {
                require(it.botId.matches(BOT_ID_PATTERN))
                require(it.name.isNotBlank())
            }
        }
    }

    fun chats(): List<SkyNativeBotChat> {
        val root = request("/api/v1/bot-chats", "GET")
        val rows = root.optJSONArray("chats") ?: throw SkyNativeMessagingException("invalid_bot_chats")
        if (rows.length() > 100) throw SkyNativeMessagingException("too_many_bot_chats")
        return (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_bot_chat")
            SkyNativeBotChat(
                chatId = item.optString("chat_uuid"),
                botId = item.optString("bot_id"),
                botName = item.optString("bot_name"),
                botDescription = item.optString("bot_description"),
                createdAt = item.optLong("created_at", -1L),
                lastMessageAt = item.optLong("last_message_at", -1L),
            ).also {
                require(UUID_PATTERN.matches(it.chatId) && it.botId.matches(BOT_ID_PATTERN))
                require(it.botName.isNotBlank() && it.createdAt > 0 && it.lastMessageAt > 0)
            }
        }
    }

    fun createBot(
        name: String,
        username: String,
        description: String,
        visibility: String,
        commands: List<String>,
    ): SkyNativeCreatedBot {
        require(name.trim().length in 1..64)
        require(BOT_USERNAME_PATTERN.matches(username.trim().removePrefix("@").lowercase()))
        require(description.length <= 500)
        require(visibility == "private" || visibility == "public")
        require(commands.size <= 40 && commands.all { COMMAND_PATTERN.matches(it) })
        val root = request(
            "/api/v1/my-bots",
            "POST",
            JSONObject()
                .put("name", name.trim())
                .put("username", username.trim().removePrefix("@").lowercase())
                .put("description", description.trim())
                .put("visibility", visibility)
                .put("commands", JSONArray(commands.distinct().map { it.lowercase() })),
        )
        val bot = root.optJSONObject("bot") ?: throw SkyNativeMessagingException("invalid_created_bot")
        val token = root.optString("token")
        if (!TOKEN_PATTERN.matches(token)) throw SkyNativeMessagingException("invalid_bot_token_response")
        return SkyNativeCreatedBot(parseOwnedBot(bot), token)
    }

    fun updateBot(botId: String, updates: JSONObject) {
        require(UUID_PATTERN.matches(botId))
        require(updates.length() in 1..6)
        request("/api/v1/my-bots/$botId", "PATCH", updates)
    }

    fun rotateToken(botId: String): String {
        require(UUID_PATTERN.matches(botId))
        val root = request("/api/v1/my-bots/$botId/token/rotate", "POST", JSONObject())
        return root.optString("token").takeIf { TOKEN_PATTERN.matches(it) }
            ?: throw SkyNativeMessagingException("invalid_bot_token_response")
    }

    fun startChat(botId: String): SkyNativeBotChat {
        require(BOT_ID_PATTERN.matches(botId))
        val root = request("/api/v1/bots/$botId/start", "POST", JSONObject())
        val chat = root.optJSONObject("chat") ?: throw SkyNativeMessagingException("invalid_bot_chat_response")
        return SkyNativeBotChat(
            chatId = chat.optString("chat_uuid"),
            botId = chat.optString("bot_id"),
            botName = chat.optString("bot_name"),
            botDescription = chat.optString("bot_description"),
            createdAt = chat.optLong("created_at", -1L),
            lastMessageAt = chat.optLong("last_message_at", -1L),
        ).also {
            require(UUID_PATTERN.matches(it.chatId) && it.botId.matches(BOT_ID_PATTERN))
            require(it.botName.isNotBlank() && it.createdAt > 0 && it.lastMessageAt > 0)
        }
    }

    fun messages(chatId: String): List<SkyNativeBotMessage> {
        require(UUID_PATTERN.matches(chatId))
        val root = request("/api/v1/bot-chats/$chatId/messages", "GET")
        val rows = root.optJSONArray("messages") ?: throw SkyNativeMessagingException("invalid_bot_messages")
        if (rows.length() > 200) throw SkyNativeMessagingException("too_many_bot_messages")
        return (0 until rows.length()).map { index ->
            val item = rows.optJSONObject(index) ?: throw SkyNativeMessagingException("invalid_bot_message")
            SkyNativeBotMessage(
                id = item.optString("id"),
                sender = item.optString("sender"),
                text = item.optString("text"),
                createdAt = item.optLong("date", -1L),
            ).also {
                require(UUID_PATTERN.matches(it.id))
                require(it.sender == "user" || it.sender == "bot")
                require(it.text.isNotBlank() && it.text.length <= MAX_MESSAGE_LENGTH && it.createdAt > 0)
            }
        }
    }

    fun sendMessage(chatId: String, text: String): SkyNativeBotMessage {
        require(UUID_PATTERN.matches(chatId))
        val clean = text.trim()
        require(clean.isNotEmpty() && clean.length <= MAX_MESSAGE_LENGTH)
        val root = request(
            "/api/v1/bot-chats/$chatId/messages",
            "POST",
            JSONObject()
                .put("clientMessageId", UUID.randomUUID().toString().replace("-", ""))
                .put("text", clean),
        )
        val item = root.optJSONObject("message") ?: throw SkyNativeMessagingException("invalid_bot_message_response")
        return SkyNativeBotMessage(
            id = item.optString("id"),
            sender = item.optString("sender"),
            text = item.optString("text"),
            createdAt = item.optLong("date", -1L),
        ).also { require(UUID_PATTERN.matches(it.id) && it.sender == "user" && it.createdAt > 0) }
    }

    private fun parseOwnedBot(item: JSONObject): SkyNativeBot {
        return SkyNativeBot(
            id = item.optString("id"),
            botId = item.optString("botId"),
            username = nullableString(item, "username"),
            name = item.optString("name"),
            description = item.optString("description"),
            status = item.optString("status"),
            visibility = item.optString("visibility"),
            commands = stringArray(item.optJSONArray("commands")),
        ).also {
            require(UUID_PATTERN.matches(it.id) && it.botId.matches(BOT_ID_PATTERN))
            require(it.name.isNotBlank() && it.status in setOf("active", "disabled", "blocked"))
            require(it.visibility in setOf("private", "public"))
        }
    }

    private fun stringArray(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        if (array.length() > 40) throw SkyNativeMessagingException("invalid_bot_commands")
        return (0 until array.length()).mapNotNull { index -> array.optString(index).takeIf { it.isNotBlank() } }
    }

    private fun nullableString(item: JSONObject, key: String): String? =
        if (item.isNull(key)) null else item.optString(key).takeIf { it.isNotBlank() && it != "null" }

    private fun invalidBot(): JSONObject = throw SkyNativeMessagingException("invalid_owned_bot")

    private fun request(path: String, method: String, body: JSONObject? = null): JSONObject {
        require(path.startsWith("/api/v1/") && !path.contains(".."))
        require(method in ALLOWED_METHODS)
        val cookie = sessionStore.read() ?: throw SkyNativeMessagingException("session_missing")
        val builder = Request.Builder()
            .url(API_BASE_URL + path)
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store")
            .header("Cookie", SESSION_COOKIE_NAME + "=" + cookie)
        val payload = body?.toString()?.toByteArray(StandardCharsets.UTF_8)
        try {
            builder.method(method, payload?.toRequestBody(JSON_MEDIA_TYPE))
            http.newCall(builder.build()).execute().use { response ->
                val bytes = response.body?.byteStream()?.use { readBounded(it) } ?: ByteArray(0)
                val result = try {
                    if (bytes.isEmpty()) JSONObject()
                    else JSONObject(String(bytes, StandardCharsets.UTF_8))
                } catch (_: Exception) {
                    throw SkyNativeMessagingException("invalid_server_response", response.code)
                } finally {
                    bytes.fill(0)
                }
                if (!response.isSuccessful) {
                    throw SkyNativeMessagingException(result.optString("error", "bot_request_failed"), response.code)
                }
                return result
            }
        } catch (error: SkyNativeMessagingException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMessagingException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMessagingException("bot_api_request_failed")
        } finally {
            payload?.fill(0)
        }
    }

    private fun readBounded(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            if (total > MAX_RESPONSE_BYTES) {
                buffer.fill(0)
                throw SkyNativeMessagingException("server_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 15_000
        const val CALL_TIMEOUT_MS = 30_000
        const val MAX_RESPONSE_BYTES = 2 * 1024 * 1024
        const val MAX_MESSAGE_LENGTH = 4_000
        val ALLOWED_METHODS = setOf("GET", "POST", "PATCH")
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
        val BOT_ID_PATTERN = Regex("^skybot_[a-f0-9]{12}$")
        val TOKEN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        val BOT_USERNAME_PATTERN = Regex("^[a-z][a-z0-9_]{0,28}bot$")
        val COMMAND_PATTERN = Regex("^[a-z0-9_]{1,32}$")
    }
}
