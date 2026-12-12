package com.sky.messenger.keystorepoc

import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Android communication audio routing bridge.
 *
 * The WebView passes only a route choice. Android selects the matching
 * communication output device; private call media stays in WebRTC.
 */
@CapacitorPlugin(name = "SkyAudioRoute")
class SkyAudioRoutePlugin : Plugin() {
    private val audioManager: AudioManager
        get() = context.getSystemService(AudioManager::class.java)

    @Volatile
    private var previousAudioMode: Int? = null

    @PluginMethod
    fun setRoute(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.reject("Android communication device selection requires Android 12 or later", "audio_route_api_unsupported")
            return
        }

        val route = call.getString("route")
        val targetType = when (route) {
            "earpiece" -> AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
            "speaker" -> AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
            else -> {
                call.reject("Unknown SKY audio route", "audio_route_invalid")
                return
            }
        }

        val target = audioManager.availableCommunicationDevices.firstOrNull { it.type == targetType }
        if (target == null) {
            call.reject(
                if (route == "earpiece") "The phone earpiece is not available" else "The built-in loudspeaker is not available",
                "audio_route_device_unavailable"
            )
            return
        }

        synchronized(this) {
            if (previousAudioMode == null) previousAudioMode = audioManager.mode
            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
            if (!audioManager.setCommunicationDevice(target)) {
                previousAudioMode?.let { audioManager.mode = it }
                previousAudioMode = null
                call.reject("Android rejected the requested communication device", "audio_route_selection_failed")
                return
            }
        }

        call.resolve(JSObject().apply {
            put("success", true)
            put("route", route)
            put("deviceName", target.productName?.toString()?.takeIf { it.isNotBlank() } ?: route)
            put("deviceType", target.type)
        })
    }

    @PluginMethod
    fun clearRoute(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audioManager.clearCommunicationDevice()
        }
        val modeToRestore = synchronized(this) {
            val previous = previousAudioMode
            previousAudioMode = null
            previous
        }
        audioManager.mode = modeToRestore ?: AudioManager.MODE_NORMAL
        call.resolve(JSObject().apply {
            put("success", true)
            put("cleared", true)
        })
    }
}
