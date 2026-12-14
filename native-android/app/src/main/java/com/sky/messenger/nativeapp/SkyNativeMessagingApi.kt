package com.sky.messenger.nativeapp

import android.content.Context
import com.sky.messenger.nativeapp.messaging.SkyMessageStatus
import com.sky.messenger.nativeapp.messaging.SkyMessageStatusReducer
import com.sky.messenger.nativeapp.network.SkyApiConfiguration
import com.sky.messenger.nativeapp.network.SkyHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

data class SkyNativeConversation(
    val id: String,
    val kind: String,
    val displayName: String,
    val memberCount: Int,
    val createdByPublicId: String?,
    val otherPublicId: String?,
)

data class SkyNativeStoredMessage(
    val id: String,
    val clientMessageId: String,
    val createdAt: Long,
    val senderIsSelf: Boolean,
    val deliveredCount: Int,
    val readCount: Int,
) {
    val status: SkyMessageStatus?
        get() = if (senderIsSelf) {
            SkyMessageStatusReducer.fromServerReceiptCounts(deliveredCount, readCount)
        } else null
}

/**
 * Native API for conversation metadata and server receipt counters.
 * The encrypted envelope is intentionally not exposed to the UI as plaintext.
 */
class SkyNativeMessagingApi(context: Context) {
    private val http = SkyHttpClient(
        context.applicationContext,
        SkyApiConfiguration.fromBuildConfiguration(),
    )

    suspend fun loadConversations(): List<SkyNativeConversation> {
        val response = http.getJson("/api/v1/conversations")
        val rows = response.optJSONArray("conversations") ?: JSONArray()
        return buildList {
            for (index in 0 until rows.length()) {
                val row = rows.optJSONObject(index) ?: continue
                val id = row.optString("conversation_uuid")
                if (!UUID_PATTERN.matches(id)) continue
                val kind = row.optString("kind").takeIf { it == "direct" || it == "group" } ?: "direct"
                val title = if (kind == "group") {
                    row.optString("group_name").takeIf { it.isNotBlank() } ?: "Группа"
                } else {
                    row.optString("other_display_name").takeIf { it.isNotBlank() } ?: "Контакт"
                }
                add(
                    SkyNativeConversation(
                        id = id,
                        kind = kind,
                        displayName = title,
                        memberCount = row.optInt("member_count", 0).coerceAtLeast(0),
                        createdByPublicId = row.optString("created_by_public_id")
                            .takeIf { PUBLIC_ID_PATTERN.matches(it) },
                        otherPublicId = row.optString("other_public_id")
                            .takeIf { PUBLIC_ID_PATTERN.matches(it) },
                    ),
                )
            }
        }
    }

    suspend fun loadMessages(conversationId: String): List<SkyNativeStoredMessage> {
        require(UUID_PATTERN.matches(conversationId)) { "conversation_id_invalid" }
        val response = http.getJson(
            "/api/v1/conversations/$conversationId/messages?limit=50",
        )
        val rows = response.optJSONArray("messages") ?: JSONArray()
        return buildList {
            for (index in 0 until rows.length()) {
                val row = rows.optJSONObject(index) ?: continue
                val id = row.optString("message_uuid")
                if (!UUID_PATTERN.matches(id)) continue
                add(
                    SkyNativeStoredMessage(
                        id = id,
                        clientMessageId = row.optString("client_message_id"),
                        createdAt = row.optLong("created_at", 0L),
                        senderIsSelf = row.optInt("sender_is_self", 0) == 1,
                        deliveredCount = row.optInt("delivered_count", 0).coerceAtLeast(0),
                        readCount = row.optInt("read_count", 0).coerceAtLeast(0),
                    ),
                )
            }
        }
    }

    suspend fun markDelivered(conversationId: String, messageId: String) {
        require(UUID_PATTERN.matches(conversationId)) { "conversation_id_invalid" }
        require(UUID_PATTERN.matches(messageId)) { "message_id_invalid" }
        http.postJson(
            "/api/v1/conversations/$conversationId/messages/$messageId/delivered",
            JSONObject(),
        )
    }

    suspend fun markRead(conversationId: String) {
        require(UUID_PATTERN.matches(conversationId)) { "conversation_id_invalid" }
        http.postJson("/api/v1/conversations/$conversationId/read", JSONObject())
    }

    fun openLiveEvents(onChanged: (String?) -> Unit): AutoCloseable {
        val closed = java.util.concurrent.atomic.AtomicBoolean(false)
        val reconnectScheduled = java.util.concurrent.atomic.AtomicBoolean(false)
        val retryAttempt = java.util.concurrent.atomic.AtomicInteger(0)
        val socketRef = java.util.concurrent.atomic.AtomicReference<WebSocket?>(null)
        val scheduler = java.util.concurrent.Executors.newSingleThreadScheduledExecutor { task ->
            Thread(task, "sky-live-reconnect").apply { isDaemon = true }
        }

        lateinit var connect: () -> Unit
        lateinit var scheduleReconnect: () -> Unit

        scheduleReconnect = {
            if (!closed.get() && reconnectScheduled.compareAndSet(false, true)) {
                val attempt = retryAttempt.getAndIncrement().coerceAtMost(5)
                val delayMillis = (1_000L shl attempt).coerceAtMost(30_000L)
                scheduler.schedule(
                    {
                        reconnectScheduled.set(false)
                        if (!closed.get()) connect()
                    },
                    delayMillis,
                    java.util.concurrent.TimeUnit.MILLISECONDS,
                )
            }
        }

        connect = {
            if (!closed.get()) {
                val listener = object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        if (closed.get()) {
                            webSocket.close(1000, "native chat screen closed")
                            return
                        }
                        retryAttempt.set(0)
                        // Reconcile after every successful connection/reconnection.
                        onChanged(null)
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (closed.get()) return
                        try {
                            val event = JSONObject(text)
                            val type = event.optString("type")
                            if (type != "message.created" &&
                                type != "conversation.changed" &&
                                type != "receipt.updated"
                            ) return
                            val conversationId = if (
                                event.has("conversationId") && !event.isNull("conversationId")
                            ) {
                                event.optString("conversationId").takeIf { UUID_PATTERN.matches(it) }
                            } else null
                            onChanged(conversationId)
                        } catch (_: Exception) {
                            // Ignore malformed live events; the next refresh reconciles state.
                        }
                    }

                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                        if (!closed.get()) scheduleReconnect()
                    }

                    override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
                        if (!closed.get()) scheduleReconnect()
                    }
                }
                socketRef.set(http.openLiveSocket(listener))
            }
        }

        connect()
        return AutoCloseable {
            if (closed.compareAndSet(false, true)) {
                socketRef.getAndSet(null)?.close(1000, "native chat screen closed")
                scheduler.shutdownNow()
            }
        }
    }

    private companion object {
        val PUBLIC_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val UUID_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )
    }
}
