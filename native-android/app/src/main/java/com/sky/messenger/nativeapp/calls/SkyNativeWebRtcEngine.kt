package com.sky.messenger.nativeapp.calls

import android.content.Context
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.audio.JavaAudioDeviceModule
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SoftwareVideoDecoderFactory
import org.webrtc.SoftwareVideoEncoderFactory
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native one-to-one audio media engine.
 *
 * Signalling is deliberately injected: callers must supply the authenticated
 * /api/v1/live WebSocket and must not create a peer until account + device
 * registration have been verified. This class never sends media to SKY servers;
 * WebRTC transports audio peer-to-peer or through authenticated TURN using
 * DTLS-SRTP.
 */
class SkyNativeWebRtcEngine(
    context: Context,
    private val callbacks: Callbacks,
) : AutoCloseable {
    interface Callbacks {
        fun onLocalIceCandidate(candidate: IceCandidate)
        fun onLocalDescription(description: SessionDescription)
        fun onConnectionState(state: PeerConnection.PeerConnectionState)
        fun onIceState(state: PeerConnection.IceConnectionState)
        fun onError(code: String)
    }

    private val appContext = context.applicationContext
    private val closed = AtomicBoolean(false)
    private val factory: PeerConnectionFactory
    private val audioSource: AudioSource
    private val audioTrack: AudioTrack
    private val remoteIceBuffer = SkyRemoteIceBuffer<IceCandidate>()
    private var peer: PeerConnection? = null

    init {
        synchronized(INIT_LOCK) {
            if (!initialized) {
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(appContext)
                        .setEnableInternalTracer(false)
                        .createInitializationOptions(),
                )
                initialized = true
            }
        }
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(
                JavaAudioDeviceModule.builder(appContext)
                    .setUseHardwareAcousticEchoCanceler(true)
                    .setUseHardwareNoiseSuppressor(true)
                    .createAudioDeviceModule(),
            )
            .setVideoEncoderFactory(SoftwareVideoEncoderFactory())
            .setVideoDecoderFactory(SoftwareVideoDecoderFactory())
            .createPeerConnectionFactory()
        audioSource = factory.createAudioSource(MediaConstraints())
        audioTrack = factory.createAudioTrack("sky-native-audio", audioSource)
        audioTrack.setEnabled(true)
    }

    @Synchronized
    fun createOffer(iceServers: List<PeerConnection.IceServer>): Unit {
        checkOpen()
        check(peer == null) { "call_already_started" }
        val connection = createPeer(iceServers)
        connection.createOffer(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) {
                connection.setLocalDescription(object : SdpObserver {
                    override fun onSetSuccess() = callbacks.onLocalDescription(description)
                    override fun onSetFailure(error: String) = callbacks.onError("local_sdp_failed")
                    override fun onCreateSuccess(description: SessionDescription) = Unit
                    override fun onCreateFailure(error: String) = callbacks.onError("local_sdp_failed")
                }, description)
            }
            override fun onSetSuccess() = Unit
            override fun onCreateFailure(error: String) = callbacks.onError("offer_creation_failed")
            override fun onSetFailure(error: String) = callbacks.onError("offer_creation_failed")
        }, MediaConstraints())
    }

    @Synchronized
    fun acceptOffer(
        iceServers: List<PeerConnection.IceServer>,
        remoteOffer: SessionDescription,
    ) {
        checkOpen()
        check(peer == null) { "call_already_started" }
        val connection = createPeer(iceServers)
        connection.setRemoteDescription(object : SdpObserver {
            override fun onSetSuccess() {
                applyBufferedRemoteIce(connection)
                connection.createAnswer(object : SdpObserver {
                    override fun onCreateSuccess(answer: SessionDescription) {
                        connection.setLocalDescription(object : SdpObserver {
                            override fun onSetSuccess() = callbacks.onLocalDescription(answer)
                            override fun onSetFailure(error: String) = callbacks.onError("local_sdp_failed")
                            override fun onCreateSuccess(description: SessionDescription) = Unit
                            override fun onCreateFailure(error: String) = callbacks.onError("local_sdp_failed")
                        }, answer)
                    }
                    override fun onSetSuccess() = Unit
                    override fun onCreateFailure(error: String) = callbacks.onError("answer_creation_failed")
                    override fun onSetFailure(error: String) = callbacks.onError("answer_creation_failed")
                }, MediaConstraints())
            }
            override fun onSetFailure(error: String) = callbacks.onError("remote_offer_rejected")
            override fun onCreateSuccess(description: SessionDescription) = Unit
            override fun onCreateFailure(error: String) = callbacks.onError("remote_offer_rejected")
        }, remoteOffer)
    }

    @Synchronized
    fun applyAnswer(answer: SessionDescription) {
        checkOpen()
        val connection = peer ?: error("call_not_started")
        connection.setRemoteDescription(object : SdpObserver {
            override fun onSetSuccess() = applyBufferedRemoteIce(connection)
            override fun onSetFailure(error: String) = callbacks.onError("remote_answer_rejected")
            override fun onCreateSuccess(description: SessionDescription) = Unit
            override fun onCreateFailure(error: String) = callbacks.onError("remote_answer_rejected")
        }, answer)
    }

    @Synchronized
    fun addRemoteIce(candidate: IceCandidate) {
        checkOpen()
        when (remoteIceBuffer.offer(candidate)) {
            SkyRemoteIceBuffer.OfferResult.QUEUED -> Unit
            SkyRemoteIceBuffer.OfferResult.REJECTED -> callbacks.onError("remote_ice_queue_overflow")
            SkyRemoteIceBuffer.OfferResult.APPLY_NOW -> {
                val connection = peer ?: run {
                    callbacks.onError("call_not_started")
                    return
                }
                if (!connection.addIceCandidate(candidate)) callbacks.onError("remote_ice_rejected")
            }
        }
    }

    private fun applyBufferedRemoteIce(connection: PeerConnection) {
        remoteIceBuffer.remoteDescriptionApplied().forEach { candidate ->
            if (!closed.get() && peer === connection && !connection.addIceCandidate(candidate)) {
                callbacks.onError("remote_ice_rejected")
            }
        }
    }

    @Synchronized
    fun setMicrophoneEnabled(enabled: Boolean) {
        checkOpen()
        audioTrack.setEnabled(enabled)
    }

    @Synchronized
    fun end() {
        if (!closed.compareAndSet(false, true)) return
        peer?.close()
        peer?.dispose()
        peer = null
        remoteIceBuffer.clear()
        audioTrack.setEnabled(false)
        audioTrack.dispose()
        audioSource.dispose()
        factory.dispose()
    }

    override fun close() = end()

    @Synchronized
    private fun createPeer(iceServers: List<PeerConnection.IceServer>): PeerConnection {
        require(iceServers.isNotEmpty()) { "turn_configuration_missing" }
        val configuration = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            iceTransportsType = PeerConnection.IceTransportsType.ALL
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
        }
        val observer = object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                callbacks.onIceState(state)
            }
            override fun onStandardizedIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
            override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
                callbacks.onConnectionState(state)
            }
            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
            override fun onIceCandidate(candidate: IceCandidate) {
                callbacks.onLocalIceCandidate(candidate)
            }
            override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) = Unit
            override fun onAddStream(stream: org.webrtc.MediaStream) = Unit
            override fun onRemoveStream(stream: org.webrtc.MediaStream) = Unit
            override fun onDataChannel(channel: DataChannel) { channel.close() }
            override fun onRenegotiationNeeded() = Unit
            override fun onAddTrack(receiver: RtpReceiver, mediaStreams: Array<out org.webrtc.MediaStream>) = Unit
        }
        val connection = factory.createPeerConnection(configuration, observer)
            ?: error("peer_connection_creation_failed")
        connection.addTrack(audioTrack, listOf("sky-audio-stream"))
        peer = connection
        return connection
    }

    private fun checkOpen() {
        check(!closed.get()) { "call_engine_closed" }
    }

    companion object {
        private val INIT_LOCK = Any()
        @Volatile private var initialized = false
    }
}
