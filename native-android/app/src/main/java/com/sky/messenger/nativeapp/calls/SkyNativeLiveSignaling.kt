package com.sky.messenger.nativeapp.calls

import com.sky.messenger.nativeapp.SkyNativeNotificationCenter
import com.sky.messenger.nativeapp.network.SkyHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import org.webrtc.IceCandidate
import org.webrtc.SessionDescription
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Thin authenticated signalling channel for /api/v1/live.
 * Only SDP and ICE metadata cross this channel; audio stays on WebRTC DTLS-SRTP.
 */
class SkyNativeLiveSignaling(
    private val http: SkyHttpClient,
    private val listener: Listener,
    private val notifications: SkyNativeNotificationCenter,
) : AutoCloseable {
    interface Listener {
        fun onConnected()
        fun onEvent(event: JSONObject)
        fun onDisconnected(code: Int, reason: String)
        fun onFailure(code: String)
    }

    private val closed = AtomicBoolean(false)
    @Volatile private var socket: WebSocket? = null

    fun connect() {
        check(!closed.get()) { "live_signaling_closed" }
        check(socket == null) { "live_signaling_already_connected" }
        socket = http.openLiveSocket(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (closed.get()) {
                    webSocket.close(1000, "closed")
                    return
                }
                listener.onConnected()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (closed.get()) return
                try {
                    val event = JSONObject(text)
                    when (event.optString("type")) {
                        "call.ringing" -> notifications.showIncomingCall(
                            event.optString("callId"),
                            event.optString("callerDisplayName"),
                        )
                        "call.ended" -> notifications.clearIncomingCall(event.optString("callId"))
                    }
                    listener.onEvent(event)
                } catch (_: Exception) {
                    listener.onFailure("live_event_invalid_json")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                socket = null
                listener.onDisconnected(code, reason.take(120))
            }

            override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
                socket = null
                if (!closed.get()) {
                    val status = response?.code
                    listener.onFailure(
                        when (status) {
                            401 -> "live_session_unauthorized"
                            403 -> "live_device_not_registered_or_revoked"
                            else -> "live_connection_failed"
                        },
                    )
                }
            }
        })
    }

    fun send(event: JSONObject): Boolean {
        if (closed.get()) return false
        val current = socket ?: return false
        return try {
            current.send(event.toString())
        } catch (_: Exception) {
            false
        }
    }

    fun sendInvite(conversationId: String, offer: SessionDescription): Boolean =
        send(JSONObject()
            .put("type", "call.invite")
            .put("conversationId", conversationId)
            .put("media", "audio")
            .put("offerSdp", offer.description))

    fun accept(callId: String): Boolean =
        send(JSONObject().put("type", "call.accept").put("callId", callId))

    fun answer(callId: String, answer: SessionDescription): Boolean =
        send(JSONObject()
            .put("type", "call.answer")
            .put("callId", callId)
            .put("sdp", answer.description))

    fun sendIce(callId: String, candidate: IceCandidate): Boolean =
        send(JSONObject()
            .put("type", "call.ice")
            .put("callId", callId)
            .put("candidate", JSONObject()
                .put("candidate", candidate.sdp)
                .put("sdpMid", candidate.sdpMid)
                .put("sdpMLineIndex", candidate.sdpMLineIndex)))

    fun reject(callId: String): Boolean =
        send(JSONObject().put("type", "call.reject").put("callId", callId))

    fun markConnected(callId: String): Boolean =
        send(JSONObject().put("type", "call.connected").put("callId", callId))

    fun end(callId: String): Boolean =
        send(JSONObject().put("type", "call.end").put("callId", callId))

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        socket?.close(1000, "client closed")
        socket = null
    }
}
