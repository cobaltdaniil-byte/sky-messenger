package com.sky.messenger.android

import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

class SkyOpaqueException(
    val code: String,
) : Exception(code)

data class SkyOpaqueLoginMaterial internal constructor(
    val finishLoginRequest: String,
    val exportKeyBytes: ByteArray,
)

/** Native OPAQUE client with mandatory build-time server identity pinning. */
class SkyOpaqueClient(
    private val pinnedServerPublicKey: String,
) {
    companion object {
        fun fromBuildConfiguration(): SkyOpaqueClient =
            SkyOpaqueClient(BuildConfig.OPAQUE_SERVER_PUBLIC_KEY)
    }

    fun startRegistration(password: CharArray): JSONObject =
        withPassword(password) { secret ->
            invoke("startRegistration", JSONObject().put("password", secret))
        }

    fun finishRegistration(
        password: CharArray,
        clientRegistrationState: String,
        registrationResponse: String,
        responseServerStaticPublicKey: String,
    ): JSONObject {
        requirePinnedServerKey(responseServerStaticPublicKey)
        val result = withPassword(password) { secret ->
            invoke(
                "finishRegistration",
                JSONObject()
                    .put("password", secret)
                    .put("clientRegistrationState", clientRegistrationState)
                    .put("registrationResponse", registrationResponse),
            )
        }
        requirePinnedServerKey(result.getString("serverStaticPublicKey"))
        return result
    }

    fun startLogin(password: CharArray): JSONObject =
        withPassword(password) { secret ->
            invoke("startLogin", JSONObject().put("password", secret))
        }

    fun finishLogin(
        password: CharArray,
        clientLoginState: String,
        loginResponse: String,
        responseServerStaticPublicKey: String,
    ): SkyOpaqueLoginMaterial {
        requirePinnedServerKey(responseServerStaticPublicKey)
        val result = withPassword(password) { secret ->
            invoke(
                "finishLogin",
                JSONObject()
                    .put("password", secret)
                    .put("clientLoginState", clientLoginState)
                    .put("loginResponse", loginResponse),
            )
        }
        requirePinnedServerKey(result.getString("serverStaticPublicKey"))
        val exportKey = try {
            decodeCanonicalBase64Url(result.getString("exportKey"))
        } catch (_: Exception) {
            throw SkyOpaqueException("opaque_export_key_invalid")
        }
        if (exportKey.size !in 32..128) {
            exportKey.fill(0)
            throw SkyOpaqueException("opaque_export_key_length_invalid")
        }
        return SkyOpaqueLoginMaterial(
            finishLoginRequest = result.getString("finishLoginRequest"),
            exportKeyBytes = exportKey,
        )
    }

    private inline fun withPassword(
        password: CharArray,
        operation: (String) -> JSONObject,
    ): JSONObject {
        requirePinnedKeyConfigured()
        val secret = String(password)
        return try {
            operation(secret)
        } finally {
            password.fill('\u0000')
        }
    }

    private fun invoke(operation: String, input: JSONObject): JSONObject {
        val raw = try {
            SkyOpaqueNative.invoke(operation, input.toString())
        } catch (_: UnsatisfiedLinkError) {
            throw SkyOpaqueException("opaque_native_library_unavailable")
        } catch (_: Exception) {
            throw SkyOpaqueException("opaque_native_call_failed")
        }
        val response = try {
            JSONObject(raw)
        } catch (_: Exception) {
            throw SkyOpaqueException("opaque_native_response_invalid")
        }
        if (!response.optBoolean("ok", true)) {
            throw SkyOpaqueException(response.optString("error", "opaque_operation_failed"))
        }
        return response
    }

    private fun requirePinnedKeyConfigured() {
        if (pinnedServerPublicKey.isBlank()) {
            throw SkyOpaqueException("opaque_server_key_pin_missing")
        }
    }

    private fun requirePinnedServerKey(received: String) {
        requirePinnedKeyConfigured()
        val expectedBytes = pinnedServerPublicKey.toByteArray(Charsets.UTF_8)
        val receivedBytes = received.toByteArray(Charsets.UTF_8)
        try {
            if (!MessageDigest.isEqual(expectedBytes, receivedBytes)) {
                throw SkyOpaqueException("opaque_server_identity_unverified")
            }
        } finally {
            expectedBytes.fill(0)
            receivedBytes.fill(0)
        }
    }

    private fun decodeCanonicalBase64Url(value: String): ByteArray {
        if (value.isEmpty() || value.length > 512 ||
            !value.matches(Regex("^[A-Za-z0-9_-]+$")) || value.length % 4 == 1
        ) {
            throw IllegalArgumentException("base64url_invalid")
        }
        val decoded = Base64.getUrlDecoder().decode(value)
        val canonical = Base64.getUrlEncoder().withoutPadding().encodeToString(decoded)
        if (canonical != value) {
            decoded.fill(0)
            throw IllegalArgumentException("base64url_noncanonical")
        }
        return decoded
    }
}
