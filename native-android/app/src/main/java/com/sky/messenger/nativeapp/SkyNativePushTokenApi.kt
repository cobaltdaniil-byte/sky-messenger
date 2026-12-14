package com.sky.messenger.nativeapp

import com.sky.messenger.nativeapp.network.SkyHttpClient
import org.json.JSONObject

/** Device-bound registration for the current Android FCM token. */
class SkyNativePushTokenApi(private val http: SkyHttpClient) {
    suspend fun register(token: String) {
        require(token.length in 20..4096 && token.all {
            it.isLetterOrDigit() || it == ':' || it == '_' || it == '-'
        }) { "fcm_registration_token_invalid" }
        http.postJson("/api/v1/devices/push-token", JSONObject().put("token", token))
    }

    suspend fun remove() {
        http.postJson("/api/v1/devices/push-token/remove", JSONObject())
    }
}
