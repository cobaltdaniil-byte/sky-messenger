package com.sky.messenger.android

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.Camera1Enumerator
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceViewRenderer
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class SkyNativeCallUiState(
    val callId: String?,
    val conversationId: String,
    val peerName: String,
    val media: String,
    val status: String,
    val incoming: Boolean,
    val connected: Boolean,
    val muted: Boolean,
    val speaker: Boolean,
    val cameraEnabled: Boolean,
)

data class SkyNativeCallLogEntry(
    val conversationId: String,
    val peerName: String,
    val direction: String,
    val media: String,
    val result: String,
    val startedAt: Long,
    val durationSeconds: Long,
)

interface SkyNativeCallListener {
    fun onCallState(state: SkyNativeCallUiState?)
    fun onCallFinished(entry: SkyNativeCallLogEntry)
    fun onCallError(message: String)
    fun onLiveConnected()
    fun onLiveEvent(type: String, conversationId: String?)
}

class SkyNativeCallManager(
    context: Context,
    private val listener: SkyNativeCallListener,
) {
    private enum class Role { CALLER, CALLEE }

    private data class ActiveCall(
        val conversationId: String,
        val peerName: String,
        val media: String,
        val role: Role,
        val startedAt: Long = System.currentTimeMillis(),
        var callId: String? = null,
        var offerSdp: String? = null,
        var accepted: Boolean = false,
        var cancelWhenCallIdArrives: Boolean = false,
        var connectedAt: Long? = null,
        var connectedSignalSent: Boolean = false,
        var remoteDescriptionReady: Boolean = false,
        var finished: Boolean = false,
        var muted: Boolean = false,
        var speaker: Boolean = false,
        var cameraEnabled: Boolean = true,
        val pendingLocalIce: MutableList<IceCandidate> = mutableListOf(),
        val pendingRemoteIce: MutableList<IceCandidate> = mutableListOf(),
        var peer: PeerConnection? = null,
        var audioSource: AudioSource? = null,
        var audioTrack: AudioTrack? = null,
        var videoCapturer: VideoCapturer? = null,
        var videoSource: VideoSource? = null,
        var videoTrack: VideoTrack? = null,
        var remoteVideoTrack: VideoTrack? = null,
        var surfaceTextureHelper: SurfaceTextureHelper? = null,
    )

    private val appContext = context.applicationContext
    private val sessionStore = SkySessionStore(appContext)
    private val main = Handler(Looper.getMainLooper())
    private val rtcExecutor = Executors.newSingleThreadExecutor()
    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()
    private val audioManager = appContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val egl = EglBase.create()

    @Volatile private var socket: WebSocket? = null
    @Volatile private var activeCall: ActiveCall? = null
    @Volatile private var disposed = false
    @Volatile private var connecting = false
    private var reconnectDelayMs = 1_000L
    private var peerFactory: PeerConnectionFactory? = null
    private var audioDeviceModule: JavaAudioDeviceModule? = null
    private var localRenderer: SurfaceViewRenderer? = null
    private var remoteRenderer: SurfaceViewRenderer? = null
    @Volatile private var cachedIceServers: List<PeerConnection.IceServer> = emptyList()

    fun connect() {
        if (disposed || socket != null || connecting) return
        val cookie = sessionStore.read() ?: return
        connecting = true
        val request = Request.Builder()
            .url(LIVE_SOCKET_URL)
            .header("Cookie", SESSION_COOKIE_NAME + "=" + cookie)
            .header("Origin", API_ORIGIN)
            .header("Cache-Control", "no-store")
            .build()
        http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                socket = webSocket
                connecting = false
                reconnectDelayMs = 1_000L
                main.post { if (!disposed) listener.onLiveConnected() }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text == "pong") return
                val event = try { JSONObject(text) } catch (_: Exception) { return }
                val type = event.optString("type")
                if (type.startsWith("call.")) {
                    rtcExecutor.execute { handleSignal(event) }
                    return
                }
                if (type !in LIVE_EVENT_TYPES) return
                val conversationId = event.optString("conversationId").takeIf {
                    UUID_PATTERN.matches(it)
                }
                main.post { listener.onLiveEvent(type, conversationId) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (socket === webSocket) socket = null
                connecting = false
                rtcExecutor.execute {
                    activeCall?.let { finishCall(it, "failed", "Соединение с сервером звонков потеряно.") }
                }
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (socket === webSocket) socket = null
                connecting = false
                rtcExecutor.execute {
                    activeCall?.let { finishCall(it, "failed", "Соединение с сервером звонков потеряно.") }
                }
                scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        if (disposed) return
        val delay = reconnectDelayMs
        reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(30_000L)
        main.postDelayed({ connect() }, delay)
    }

    fun isConnected(): Boolean = socket != null

    fun startOutgoing(conversationId: String, peerName: String, media: String) {
        require(UUID_PATTERN.matches(conversationId))
        require(media == "audio" || media == "video")
        rtcExecutor.execute {
            if (disposed) return@execute
            if (socket == null) {
                emitError("Нет соединения с сервером звонков. Открой приложение и повтори вызов.")
                return@execute
            }
            if (activeCall != null) {
                emitError("Сначала заверши текущий звонок.")
                return@execute
            }
            val call = ActiveCall(conversationId, peerName, media, Role.CALLER)
            activeCall = call
            publishStatus(stateOf(call, "Подготавливаем звонок…"))
            try {
                initializeMedia(call)
                val peer = createPeer(call)
                peer.createOffer(object : SdpObserver {
                    override fun onCreateSuccess(description: SessionDescription) {
                        peer.setLocalDescription(object : SdpObserver {
                            override fun onSetSuccess() {
                                val local = peer.localDescription?.description
                                if (local.isNullOrBlank() ||
                                    !sendSignal(
                                        JSONObject()
                                            .put("type", "call.invite")
                                            .put("conversationId", conversationId)
                                            .put("media", media)
                                            .put("offerSdp", local),
                                    )) {
                                    finishCall(call, "failed", "Не удалось отправить приглашение на звонок.")
                                } else {
                                    publishStatus(stateOf(call, "Вызываем $peerName…"))
                                }
                            }
                            override fun onSetFailure(error: String) =
                                finishCall(call, "failed", "Не удалось подготовить звонок: $error")
                            override fun onCreateSuccess(sdp: SessionDescription) = Unit
                            override fun onCreateFailure(error: String) = Unit
                        }, description)
                    }
                    override fun onSetSuccess() = Unit
                    override fun onCreateFailure(error: String) =
                        finishCall(call, "failed", "Не удалось создать предложение звонка: $error")
                    override fun onSetFailure(error: String) = Unit
                }, MediaConstraints())
            } catch (error: Exception) {
                finishCall(call, "failed", error.message ?: "Не удалось запустить звонок.")
            }
        }
    }

    fun acceptIncoming() {
        rtcExecutor.execute {
            val call = activeCall ?: return@execute
            if (call.role != Role.CALLEE || call.accepted || call.callId == null || call.offerSdp == null) return@execute
            try {
                initializeMedia(call)
                val peer = createPeer(call)
                peer.setRemoteDescription(object : SdpObserver {
                    override fun onSetSuccess() {
                        call.remoteDescriptionReady = true
                        flushRemoteIce(call)
                        call.accepted = true
                        if (!sendSignal(JSONObject().put("type", "call.accept").put("callId", call.callId))) {
                            finishCall(call, "failed", "Сервер звонков недоступен.")
                            return
                        }
                        publishStatus(stateOf(call, "Отвечаем на звонок…"))
                        peer.createAnswer(object : SdpObserver {
                            override fun onCreateSuccess(description: SessionDescription) {
                                peer.setLocalDescription(object : SdpObserver {
                                    override fun onSetSuccess() {
                                        val answer = peer.localDescription?.description
                                        if (answer.isNullOrBlank() ||
                                            !sendSignal(
                                                JSONObject()
                                                    .put("type", "call.answer")
                                                    .put("callId", call.callId)
                                                    .put("sdp", answer),
                                            )) {
                                            finishCall(call, "failed", "Не удалось отправить ответ на звонок.")
                                        } else {
                                            publishStatus(stateOf(call, "Подключаем собеседника…"))
                                        }
                                    }
                                    override fun onSetFailure(error: String) =
                                        finishCall(call, "failed", "Не удалось сохранить ответ: $error")
                                    override fun onCreateSuccess(sdp: SessionDescription) = Unit
                                    override fun onCreateFailure(error: String) = Unit
                                }, description)
                            }
                            override fun onSetSuccess() = Unit
                            override fun onCreateFailure(error: String) =
                                finishCall(call, "failed", "Не удалось создать ответ: $error")
                            override fun onSetFailure(error: String) = Unit
                        }, MediaConstraints())
                    }
                    override fun onSetFailure(error: String) =
                        finishCall(call, "failed", "Не удалось принять звонок: $error")
                    override fun onCreateSuccess(sdp: SessionDescription) = Unit
                    override fun onCreateFailure(error: String) = Unit
                }, SessionDescription(SessionDescription.Type.OFFER, call.offerSdp))
            } catch (error: Exception) {
                finishCall(call, "failed", error.message ?: "Не удалось принять звонок.")
            }
        }
    }

    fun rejectIncoming() {
        rtcExecutor.execute {
            val call = activeCall ?: return@execute
            if (call.role != Role.CALLEE || call.callId == null) return@execute
            sendSignal(JSONObject().put("type", "call.reject").put("callId", call.callId))
            finishCall(call, "declined", null)
        }
    }

    fun endCall() {
        rtcExecutor.execute {
            val call = activeCall ?: return@execute
            if (call.role == Role.CALLER && call.callId == null) {
                call.cancelWhenCallIdArrives = true
                publishStatus(stateOf(call, "Отменяем вызов…"))
                return@execute
            }
            val type = if (call.role == Role.CALLEE && !call.accepted) "call.reject" else "call.end"
            call.callId?.let { sendSignal(JSONObject().put("type", type).put("callId", it)) }
            finishCall(call, if (call.connectedAt != null) "completed" else "cancelled", null)
        }
    }

    fun setMuted(muted: Boolean) {
        rtcExecutor.execute {
            val call = activeCall ?: return@execute
            call.muted = muted
            call.audioTrack?.setEnabled(!muted)
            publishStatus(stateOf(call, if (call.connectedAt != null) "На связи" else "Звонок"))
        }
    }

    fun setSpeaker(enabled: Boolean) {
        rtcExecutor.execute {
            val call = activeCall ?: return@execute
            call.speaker = enabled
            applyAudioRoute(enabled)
            publishStatus(stateOf(call, if (call.connectedAt != null) "На связи" else "Звонок"))
        }
    }

    fun setCameraEnabled(enabled: Boolean) {
        rtcExecutor.execute {
            val call = activeCall ?: return@execute
            call.cameraEnabled = enabled
            call.videoTrack?.setEnabled(enabled)
            publishStatus(stateOf(call, if (call.connectedAt != null) "На связи" else "Звонок"))
        }
    }

    fun switchCamera() {
        rtcExecutor.execute { (activeCall?.videoCapturer as? CameraVideoCapturer)?.switchCamera(null) }
    }

    fun attachVideoRenderers(local: SurfaceViewRenderer?, remote: SurfaceViewRenderer?) {
        main.post {
            try {
                localRenderer = local
                remoteRenderer = remote
                local?.init(egl.eglBaseContext, null)
                local?.setMirror(true)
                remote?.init(egl.eglBaseContext, null)
                activeCall?.videoTrack?.let { local?.let(it::addSink) }
                activeCall?.remoteVideoTrack?.let { remote?.let(it::addSink) }
            } catch (_: Exception) {
                emitError("Не удалось открыть видеопоток на экране.")
            }
        }
    }

    fun detachVideoRenderers() {
        main.post {
            val call = activeCall
            try { if (call?.videoTrack != null && localRenderer != null) call.videoTrack?.removeSink(localRenderer) } catch (_: Exception) { }
            try { if (call?.remoteVideoTrack != null && remoteRenderer != null) call.remoteVideoTrack?.removeSink(remoteRenderer) } catch (_: Exception) { }
            try { localRenderer?.release() } catch (_: Exception) { }
            try { remoteRenderer?.release() } catch (_: Exception) { }
            localRenderer = null
            remoteRenderer = null
        }
    }

    private fun initializeMedia(call: ActiveCall) {
        cachedIceServers = fetchIceServers()
        val preferences = appContext.getSharedPreferences("sky_native_preferences_v1", Context.MODE_PRIVATE)
        val defaultSpeaker = preferences.getBoolean("call_default_speaker", false)
        val highQualityVideo = preferences.getBoolean("call_video_hd", true)
        val factory = ensureFactory()
        val audioConstraints = MediaConstraints()
        call.audioSource = factory.createAudioSource(audioConstraints)
        call.audioTrack = factory.createAudioTrack("sky-audio-" + call.startedAt, call.audioSource)
        if (call.media == "video") {
            val capturer = createCameraCapturer()
                ?: throw IllegalStateException("Камера недоступна на этом устройстве.")
            call.videoCapturer = capturer
            call.surfaceTextureHelper = SurfaceTextureHelper.create("SKY-Camera", egl.eglBaseContext)
            call.videoSource = factory.createVideoSource(false)
            capturer.initialize(call.surfaceTextureHelper, appContext, call.videoSource?.capturerObserver)
            if (highQualityVideo) capturer.startCapture(1280, 720, 30)
            else capturer.startCapture(640, 480, 24)
            call.videoTrack = factory.createVideoTrack("sky-video-" + call.startedAt, call.videoSource)
        }
        call.audioTrack?.setEnabled(true)
        call.videoTrack?.setEnabled(true)
        call.speaker = defaultSpeaker
        applyAudioRoute(defaultSpeaker)
    }

    private fun createCameraCapturer(): VideoCapturer? {
        val enumerator = if (Camera2Enumerator.isSupported(appContext)) Camera2Enumerator(appContext) else Camera1Enumerator(true)
        val names = enumerator.deviceNames
        val preferFront = appContext.getSharedPreferences("sky_native_preferences_v1", Context.MODE_PRIVATE)
            .getBoolean("call_front_camera", true)
        val selected = if (preferFront) {
            names.firstOrNull { enumerator.isFrontFacing(it) }
                ?: names.firstOrNull { enumerator.isBackFacing(it) }
        } else {
            names.firstOrNull { enumerator.isBackFacing(it) }
                ?: names.firstOrNull { enumerator.isFrontFacing(it) }
        } ?: return null
        return enumerator.createCapturer(selected, null)
    }

    private fun ensureFactory(): PeerConnectionFactory {
        peerFactory?.let { return it }
        synchronized(this) {
            peerFactory?.let { return it }
            val initialization = PeerConnectionFactory.InitializationOptions.builder(appContext)
                .setEnableInternalTracer(false)
                .createInitializationOptions()
            PeerConnectionFactory.initialize(initialization)
            val adm = JavaAudioDeviceModule.builder(appContext)
                .setUseHardwareAcousticEchoCanceler(true)
                .setUseHardwareNoiseSuppressor(true)
                .createAudioDeviceModule()
            audioDeviceModule = adm
            return PeerConnectionFactory.builder().setAudioDeviceModule(adm)
                .createPeerConnectionFactory().also { peerFactory = it }
        }
    }

    private fun createPeer(call: ActiveCall): PeerConnection {
        val configuration = PeerConnection.RTCConfiguration(cachedIceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            iceTransportsType = PeerConnection.IceTransportsType.ALL
        }
        val peer = ensureFactory().createPeerConnection(configuration, object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                if (state == PeerConnection.IceConnectionState.CONNECTED || state == PeerConnection.IceConnectionState.COMPLETED) markConnected(call)
                if (state == PeerConnection.IceConnectionState.FAILED) finishCall(call, "failed", "Не удалось установить сетевой маршрут звонка.")
            }
            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
            override fun onIceCandidate(candidate: IceCandidate) = onLocalIceCandidate(call, candidate)
            override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) = Unit
            override fun onAddStream(stream: org.webrtc.MediaStream) {
                stream.videoTracks.firstOrNull()?.let { attachRemoteVideo(call, it) }
            }
            override fun onRemoveStream(stream: org.webrtc.MediaStream) = Unit
            override fun onDataChannel(channel: org.webrtc.DataChannel) = Unit
            override fun onRenegotiationNeeded() = Unit
            override fun onAddTrack(receiver: RtpReceiver, mediaStreams: Array<org.webrtc.MediaStream>) {
                (receiver.track() as? VideoTrack)?.let { attachRemoteVideo(call, it) }
            }
            override fun onTrack(transceiver: org.webrtc.RtpTransceiver) {
                (transceiver.receiver.track() as? VideoTrack)?.let { attachRemoteVideo(call, it) }
            }
            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                if (newState == PeerConnection.PeerConnectionState.CONNECTED) markConnected(call)
                if (newState == PeerConnection.PeerConnectionState.FAILED) finishCall(call, "failed", "Сетевое соединение звонка не установлено.")
            }
        }) ?: throw IllegalStateException("Не удалось создать WebRTC соединение.")
        call.peer = peer
        call.audioTrack?.let { peer.addTrack(it, listOf("sky-media")) }
        call.videoTrack?.let {
            peer.addTrack(it, listOf("sky-media"))
            val renderer = localRenderer
            if (renderer != null) main.post { it.addSink(renderer) }
        }
        return peer
    }

    private fun attachRemoteVideo(call: ActiveCall, track: VideoTrack) {
        call.remoteVideoTrack = track
        val renderer = remoteRenderer
        if (renderer != null) main.post { track.addSink(renderer) }
    }

    private fun onLocalIceCandidate(call: ActiveCall, candidate: IceCandidate) {
        if (activeCall !== call || call.finished) return
        val id = call.callId
        if (id == null) call.pendingLocalIce.add(candidate) else sendIce(id, candidate)
    }

    private fun sendIce(id: String, candidate: IceCandidate) {
        val value = JSONObject().put("candidate", candidate.sdp)
            .put("sdpMid", candidate.sdpMid).put("sdpMLineIndex", candidate.sdpMLineIndex)
        sendSignal(JSONObject().put("type", "call.ice").put("callId", id).put("candidate", value))
    }

    private fun flushLocalIce(call: ActiveCall) {
        val id = call.callId ?: return
        call.pendingLocalIce.toList().forEach { sendIce(id, it) }
        call.pendingLocalIce.clear()
    }

    private fun handleSignal(event: JSONObject) {
        when (event.optString("type")) {
            "call.ringing" -> {
                val id = event.optString("callId")
                val conversationId = event.optString("conversationId")
                val media = event.optString("media")
                val offer = event.optString("offerSdp")
                if (!UUID_PATTERN.matches(id) || !UUID_PATTERN.matches(conversationId) || media !in setOf("audio", "video") || !offer.contains("v=0")) return
                if (activeCall != null) {
                    sendSignal(JSONObject().put("type", "call.reject").put("callId", id))
                    return
                }
                val name = event.optString("callerDisplayName").takeIf { it.isNotBlank() } ?: "Контакт SKY"
                activeCall = ActiveCall(conversationId, name, media, Role.CALLEE).apply { callId = id; offerSdp = offer }
                publishStatus(stateOf(activeCall!!, if (media == "video") "Входящий видеозвонок" else "Входящий аудиозвонок"))
            }
            "call.outgoing" -> {
                val call = activeCall ?: return
                if (call.role != Role.CALLER) return
                val id = event.optString("callId")
                if (!UUID_PATTERN.matches(id)) return
                call.callId = id
                if (call.cancelWhenCallIdArrives) {
                    sendSignal(JSONObject().put("type", "call.cancel").put("callId", id))
                    finishCall(call, "cancelled", null)
                } else flushLocalIce(call)
            }
            "call.accepted" -> activeCall?.let { publishStatus(stateOf(it, "Собеседник ответил. Подключаем…")) }
            "call.taken" -> activeCall?.let {
                if (it.role == Role.CALLEE && !it.accepted) finishCall(it, "missed", "На другом устройстве уже ответили.")
            }
            "call.answer" -> {
                val call = activeCall ?: return
                val sdp = event.optString("sdp")
                if (call.role != Role.CALLER || !sdp.contains("v=0")) return
                call.peer?.setRemoteDescription(object : SdpObserver {
                    override fun onSetSuccess() {
                        call.remoteDescriptionReady = true
                        flushRemoteIce(call)
                        publishStatus(stateOf(call, "Подбираем сетевой маршрут…"))
                    }
                    override fun onSetFailure(error: String) = finishCall(call, "failed", "Ответ звонка отклонён: $error")
                    override fun onCreateSuccess(sdp: SessionDescription) = Unit
                    override fun onCreateFailure(error: String) = Unit
                }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
            }
            "call.ice" -> {
                val value = event.optJSONObject("candidate") ?: return
                val candidate = value.optString("candidate")
                val mid = value.optString("sdpMid").takeIf { it != "null" }
                val index = value.optInt("sdpMLineIndex", 0)
                if (candidate.isBlank() || index !in 0..32) return
                val ice = IceCandidate(mid, index, candidate)
                val call = activeCall ?: return
                if (call.peer == null || !call.remoteDescriptionReady) call.pendingRemoteIce.add(ice)
                else call.peer?.addIceCandidate(ice)
            }
            "call.connected" -> activeCall?.let { markConnected(it) }
            "call.ended" -> {
                val call = activeCall ?: return
                val reason = event.optString("reason")
                val outcome = if (call.connectedAt != null) "completed" else when (reason) {
                    "timeout" -> if (call.role == Role.CALLEE) "missed" else "no-answer"
                    "rejected" -> "declined"
                    "unavailable", "connection_lost", "connection_error", "connection_timeout" -> "failed"
                    else -> "cancelled"
                }
                finishCall(call, outcome, when (reason) {
                    "timeout" -> if (call.role == Role.CALLEE) "Пропущенный звонок" else "Нет ответа"
                    "unavailable" -> "Собеседник недоступен"
                    "connection_lost" -> "Соединение потеряно"
                    else -> null
                })
            }
            "call.error" -> activeCall?.let {
                finishCall(it, "failed", event.optString("message").ifBlank { "Ошибка сервера звонков." })
            }
        }
    }

    private fun flushRemoteIce(call: ActiveCall) {
        val peer = call.peer ?: return
        call.pendingRemoteIce.toList().forEach { peer.addIceCandidate(it) }
        call.pendingRemoteIce.clear()
    }

    private fun markConnected(call: ActiveCall) {
        if (activeCall !== call || call.finished) return
        if (call.connectedAt == null) call.connectedAt = System.currentTimeMillis()
        if (!call.connectedSignalSent) {
            call.connectedSignalSent = true
            call.callId?.let { sendSignal(JSONObject().put("type", "call.connected").put("callId", it)) }
        }
        publishStatus(stateOf(call, "На связи"))
    }

    private fun fetchIceServers(): List<PeerConnection.IceServer> {
        val cookie = sessionStore.read() ?: throw IllegalStateException("Сессия истекла. Войди снова.")
        val request = Request.Builder().url(ICE_CONFIG_URL)
            .header("Cookie", SESSION_COOKIE_NAME + "=" + cookie)
            .header("Origin", API_ORIGIN)
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store").build()
        http.newCall(request).execute().use { response ->
            val bytes = response.body?.bytes() ?: ByteArray(0)
            val root = try { JSONObject(String(bytes, StandardCharsets.UTF_8)) } finally { bytes.fill(0) }
            if (!response.isSuccessful) throw IllegalStateException(root.optString("error", "Не удалось получить настройки звонка."))
            val array = root.optJSONArray("iceServers") ?: throw IllegalStateException("Сервер не вернул TURN/STUN настройки.")
            if (array.length() !in 1..16) throw IllegalStateException("Список ICE серверов некорректен.")
            val result = mutableListOf<PeerConnection.IceServer>()
            for (i in 0 until array.length()) {
                val item = array.optJSONObject(i) ?: continue
                val raw = item.opt("urls")
                val urls = when (raw) {
                    is String -> listOf(raw)
                    is JSONArray -> (0 until raw.length()).mapNotNull { raw.optString(it).takeIf(String::isNotBlank) }
                    else -> emptyList()
                }
                if (urls.isEmpty()) continue
                val builder = PeerConnection.IceServer.builder(urls)
                item.optString("username").takeIf { it.isNotBlank() && it != "null" }?.let(builder::setUsername)
                item.optString("credential").takeIf { it.isNotBlank() && it != "null" }?.let(builder::setPassword)
                result.add(builder.createIceServer())
            }
            if (result.isEmpty()) throw IllegalStateException("Список ICE серверов пуст.")
            return result
        }
    }

    private fun applyAudioRoute(speaker: Boolean) {
        try {
            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val wanted = if (speaker) android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                audioManager.availableCommunicationDevices.firstOrNull { it.type == wanted }?.let(audioManager::setCommunicationDevice)
            } else {
                @Suppress("DEPRECATION")
                run { audioManager.isSpeakerphoneOn = speaker }
            }
        } catch (_: Exception) { }
    }

    private fun resetAudioRoute() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audioManager.clearCommunicationDevice()
            @Suppress("DEPRECATION")
            run { audioManager.isSpeakerphoneOn = false }
            audioManager.mode = AudioManager.MODE_NORMAL
        } catch (_: Exception) { }
    }

    private fun finishCall(call: ActiveCall, result: String, message: String?) {
        if (call.finished) return
        call.finished = true
        if (activeCall === call) activeCall = null
        call.peer?.let {
            try { it.close() } catch (_: Exception) { }
            try { it.dispose() } catch (_: Exception) { }
        }
        try { call.audioTrack?.dispose() } catch (_: Exception) { }
        try { call.audioSource?.dispose() } catch (_: Exception) { }
        try { call.videoTrack?.removeSink(localRenderer) } catch (_: Exception) { }
        try { call.videoTrack?.dispose() } catch (_: Exception) { }
        try { call.remoteVideoTrack?.removeSink(remoteRenderer) } catch (_: Exception) { }
        try { call.videoCapturer?.stopCapture() } catch (_: Exception) { }
        try { call.videoCapturer?.dispose() } catch (_: Exception) { }
        try { call.videoSource?.dispose() } catch (_: Exception) { }
        try { call.surfaceTextureHelper?.dispose() } catch (_: Exception) { }
        resetAudioRoute()
        val endedAt = System.currentTimeMillis()
        val entry = SkyNativeCallLogEntry(
            conversationId = call.conversationId,
            peerName = call.peerName,
            direction = if (call.role == Role.CALLER) "outgoing" else "incoming",
            media = call.media,
            result = result,
            startedAt = call.startedAt,
            durationSeconds = call.connectedAt?.let { ((endedAt - it) / 1000L).coerceAtLeast(0L) } ?: 0L,
        )
        main.post {
            listener.onCallFinished(entry)
            listener.onCallState(null)
            if (!message.isNullOrBlank()) listener.onCallError(message)
        }
    }

    private fun stateOf(call: ActiveCall, status: String) = SkyNativeCallUiState(
        callId = call.callId,
        conversationId = call.conversationId,
        peerName = call.peerName,
        media = call.media,
        status = status,
        incoming = call.role == Role.CALLEE && !call.accepted,
        connected = call.connectedAt != null,
        muted = call.muted,
        speaker = call.speaker,
        cameraEnabled = call.cameraEnabled,
    )

    private fun publishStatus(state: SkyNativeCallUiState?) {
        main.post { listener.onCallState(state) }
    }

    private fun emitError(message: String) {
        main.post { listener.onCallError(message) }
    }

    private fun sendSignal(value: JSONObject): Boolean =
        try { socket?.send(value.toString()) == true } catch (_: Exception) { false }

    fun dispose() {
        if (disposed) return
        disposed = true
        socket?.close(1000, "Application closed")
        socket = null
        rtcExecutor.execute {
            activeCall?.let { finishCall(it, "cancelled", null) }
            try { peerFactory?.dispose() } catch (_: Exception) { }
            try { audioDeviceModule?.release() } catch (_: Exception) { }
            peerFactory = null
            audioDeviceModule = null
            try { egl.release() } catch (_: Exception) { }
        }
        rtcExecutor.shutdown()
        http.dispatcher.executorService.shutdown()
    }

    private companion object {
        const val API_ORIGIN = "https://msg.cobaltinc.ru"
        const val LIVE_SOCKET_URL = "wss://msg.cobaltinc.ru/api/v1/live"
        const val ICE_CONFIG_URL = "https://msg.cobaltinc.ru/api/v1/calls/ice-servers"
        val LIVE_EVENT_TYPES = setOf("message.created", "conversation.changed", "receipt.updated", "stories.changed")
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
    }
}
