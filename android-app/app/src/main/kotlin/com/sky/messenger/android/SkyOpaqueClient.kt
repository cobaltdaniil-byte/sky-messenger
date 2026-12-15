package com.sky.messenger.android

import org.json.JSONObject
import java.security.MessageDigest

class SkyOpaqueException(
    val code: String,
) : Exception(code)

/**
 * Native OPAQUE client adapter. The server public key must match the build-time
 * pin loaded from the verified server configuration before any OPAQUE finish
 * result is accepted.
 */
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
    ): JSONObject {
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
        return result
    }

    private inline fun withPassword(
        password: CharArray,
        operation: (String) -> JSONObject,
    ): JSONObject {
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

    private fun requirePinnedServerKey(received: String) {
        if (pinnedServerPublicKey.isBlank() || !constantTimeEquals(
                pinnedServerPublicKey.toByteArray(Charsets.UTF_8),
                received.toByteArray(Charsets.UTF_8),
            )
        ) {
            throw SkyOpaqueException("opaque_server_identity_unverified")
        }
    }

    private fun constantTimeEquals(left: ByteArray, right: ByteArray): Boolean =
        MessageDigest.isEqual(left, right)
}
