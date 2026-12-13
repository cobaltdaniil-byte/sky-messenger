package com.sky.messenger.nativeapp.calls

import com.sky.messenger.nativeapp.network.SkyHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.PeerConnection

data class SkyNativeIceConfiguration(
    val iceServers: List<PeerConnection.IceServer>,
    val relayAvailable: Boolean,
    val expiresAt: Long,
)

/** Fetches short-lived authenticated TURN credentials; never stores them on disk. */
class SkyNativeCallApi(
    private val http: SkyHttpClient,
) {
    suspend fun loadIceConfiguration(): SkyNativeIceConfiguration {
        val response = http.getJson("/api/v1/calls/ice-servers")
        val rawServers = response.optJSONArray("iceServers")
            ?: throw IllegalStateException("call_ice_response_invalid")
        val servers = parseIceServers(rawServers)
        val expiresAt = response.optLong("expiresAt", 0L)
        if (servers.isEmpty() || expiresAt <= System.currentTimeMillis()) {
            throw IllegalStateException("call_ice_configuration_expired_or_empty")
        }
        return SkyNativeIceConfiguration(
            iceServers = servers,
            relayAvailable = response.optBoolean("relayAvailable", false),
            expiresAt = expiresAt,
        )
    }

    private fun parseIceServers(raw: JSONArray): List<PeerConnection.IceServer> {
        val result = ArrayList<PeerConnection.IceServer>(raw.length())
        for (index in 0 until raw.length()) {
            val item = raw.optJSONObject(index) ?: continue
            val urls = readUrls(item)
            val username = item.optString("username").takeIf { it.isNotBlank() }
            val credential = item.optString("credential").takeIf { it.isNotBlank() }
            for (url in urls) {
                if (!url.startsWith("stun:") && !url.startsWith("turn:") &&
                    !url.startsWith("turns:")
                ) continue
                val builder = PeerConnection.IceServer.builder(url)
                if (username != null && credential != null) {
                    builder.setUsername(username)
                    builder.setPassword(credential)
                }
                result += builder.createIceServer()
            }
        }
        return result
    }

    private fun readUrls(item: JSONObject): List<String> {
        val value = item.opt("urls")
        return when (value) {
            is String -> listOf(value)
            is JSONArray -> buildList {
                for (index in 0 until value.length()) {
                    value.optString(index).takeIf { it.isNotBlank() }?.let(::add)
                }
            }
            else -> emptyList()
        }
    }
}
