package com.sky.messenger.nativeapp.crypto

import java.nio.CharBuffer
import java.nio.charset.StandardCharsets
import org.json.JSONObject

data class OpaqueRegistrationStart(
    val clientRegistrationState: String,
    val registrationRequest: String,
)

data class OpaqueRegistrationFinish(
    val registrationRecord: String,
    val exportKey: String,
    val serverStaticPublicKey: String,
)

data class OpaqueLoginStart(
    val clientLoginState: String,
    val startLoginRequest: String,
)

data class OpaqueLoginFinish(
    val finishLoginRequest: String,
    val sessionKey: String,
    val exportKey: String,
    val serverStaticPublicKey: String,
)

class OpaqueNativeException(val code: String) : Exception(code)

/**
 * Native JNI bridge for the exact @serenity-kit/opaque 1.1.0 client protocol.
 *
 * Password bytes and native response buffers are cleared after each call.
 * The registration/login state strings are short-lived protocol state and must
 * never be written to logs or unencrypted persistent storage.
 */
internal object OpaqueNative {
    init {
        System.loadLibrary("sky_opaque_native")
    }

    private external fun nativeStartRegistration(passwordUtf8: ByteArray): ByteArray
    private external fun nativeFinishRegistration(
        passwordUtf8: ByteArray,
        clientRegistrationState: ByteArray,
        registrationResponse: ByteArray,
    ): ByteArray

    private external fun nativeStartLogin(passwordUtf8: ByteArray): ByteArray
    private external fun nativeFinishLogin(
        passwordUtf8: ByteArray,
        clientLoginState: ByteArray,
        loginResponse: ByteArray,
    ): ByteArray

    fun startRegistration(password: CharArray): OpaqueRegistrationStart {
        val result = withPassword(password) { nativeStartRegistration(it) }
        return OpaqueRegistrationStart(
            clientRegistrationState = result.getString("clientRegistrationState"),
            registrationRequest = result.getString("registrationRequest"),
        )
    }

    fun finishRegistration(
        password: CharArray,
        clientRegistrationState: String,
        registrationResponse: String,
    ): OpaqueRegistrationFinish {
        validateProtocolValue(clientRegistrationState)
        validateProtocolValue(registrationResponse)
        val state = clientRegistrationState.toByteArray(StandardCharsets.US_ASCII)
        val response = registrationResponse.toByteArray(StandardCharsets.US_ASCII)
        try {
            val result = withPassword(password) {
                nativeFinishRegistration(it, state, response)
            }
            return OpaqueRegistrationFinish(
                registrationRecord = result.getString("registrationRecord"),
                exportKey = result.getString("exportKey"),
                serverStaticPublicKey = result.getString("serverStaticPublicKey"),
            )
        } finally {
            state.fill(0)
            response.fill(0)
        }
    }

    fun startLogin(password: CharArray): OpaqueLoginStart {
        val result = withPassword(password) { nativeStartLogin(it) }
        return OpaqueLoginStart(
            clientLoginState = result.getString("clientLoginState"),
            startLoginRequest = result.getString("startLoginRequest"),
        )
    }

    fun finishLogin(
        password: CharArray,
        clientLoginState: String,
        loginResponse: String,
    ): OpaqueLoginFinish? {
        validateProtocolValue(clientLoginState)
        validateProtocolValue(loginResponse)
        val state = clientLoginState.toByteArray(StandardCharsets.US_ASCII)
        val response = loginResponse.toByteArray(StandardCharsets.US_ASCII)
        try {
            val result = withPassword(password) {
                nativeFinishLogin(it, state, response)
            }
            if (!result.optBoolean("success", false)) return null
            return OpaqueLoginFinish(
                finishLoginRequest = result.getString("finishLoginRequest"),
                sessionKey = result.getString("sessionKey"),
                exportKey = result.getString("exportKey"),
                serverStaticPublicKey = result.getString("serverStaticPublicKey"),
            )
        } finally {
            state.fill(0)
            response.fill(0)
        }
    }

    private inline fun withPassword(
        password: CharArray,
        operation: (ByteArray) -> ByteArray,
    ): JSONObject {
        val passwordBytes = encodePassword(password)
        try {
            return parseNativeResult(operation(passwordBytes))
        } finally {
            passwordBytes.fill(0)
        }
    }

    private fun encodePassword(password: CharArray): ByteArray {
        val encoded = StandardCharsets.UTF_8.newEncoder().encode(CharBuffer.wrap(password))
        val bytes = ByteArray(encoded.remaining())
        encoded.get(bytes)
        if (encoded.hasArray()) encoded.array().fill(0)
        return bytes
    }

    private fun parseNativeResult(payload: ByteArray): JSONObject {
        try {
            val result = JSONObject(String(payload, StandardCharsets.UTF_8))
            val error = result.optString("error")
            if (error.isNotBlank()) throw OpaqueNativeException(error)
            return result
        } catch (error: OpaqueNativeException) {
            throw error
        } catch (error: Exception) {
            throw OpaqueNativeException("opaque_native_response_invalid")
        } finally {
            payload.fill(0)
        }
    }

    private fun validateProtocolValue(value: String) {
        require(value.length in 16..131_072 && BASE64_URL_PATTERN.matches(value)) {
            "Invalid OPAQUE protocol value"
        }
    }

    private val BASE64_URL_PATTERN = Regex("^[A-Za-z0-9_-]+$")
}
