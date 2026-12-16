package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Base64

/** Public MLS BasicCredential material sent to the existing device-registry validator. */
internal data class SkyNativeMlsCredentialWithKey(
    val identity: ByteArray,
    val signaturePublicKey: ByteArray,
)

/**
 * Builds the exact JSON contract accepted by POST
 * /api/v1/mls/credentials/validate-batch. Credential identity and signing
 * key are public authentication metadata; private MLS and Keystore material
 * never enters this request.
 */
internal object SkyNativeMlsCredentialValidationPayload {
    private const val MAX_BATCH_SIZE = 32
    private const val MAX_IDENTITY_BYTES = 6 * 1024
    private const val MAX_REQUEST_BYTES = 32 * 1024
    private val urlEncoder = Base64.getUrlEncoder().withoutPadding()

    fun encode(credentials: List<SkyNativeMlsCredentialWithKey>): ByteArray {
        require(credentials.size in 1..MAX_BATCH_SIZE) { "invalid_credential_batch" }
        val entries = credentials.joinToString(",") { item ->
            require(item.identity.isNotEmpty() && item.identity.size <= MAX_IDENTITY_BYTES) {
                "invalid_mls_credential_identity"
            }
            require(item.signaturePublicKey.size == 32) { "invalid_mls_signature_public_key" }
            val identity = urlEncoder.encodeToString(item.identity)
            val signaturePublicKey = urlEncoder.encodeToString(item.signaturePublicKey)
            """{"credential":{"credentialType":1,"identity":"$identity"},"signaturePublicKey":"$signaturePublicKey"}"""
        }
        val payload = """{"credentials":[$entries]}""".toByteArray(StandardCharsets.UTF_8)
        require(payload.size <= MAX_REQUEST_BYTES) { "mls_credential_validation_request_too_large" }
        return payload
    }
}

class SkyNativeMlsCredentialValidationException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)

/**
 * Calls the existing authenticated MLS credential-validation endpoint.
 *
 * The request is bound to the exact method, path and body with the registered
 * AndroidKeyStore signing key. It is intentionally not called automatically
 * during development: a live call consumes a device-request nonce on VDS.
 */
internal class SkyNativeMlsCredentialValidationRepository(context: Context) {
    private val app = context.applicationContext
    private val sessions = SkySessionStore(app)
    private val deviceRegistration = SkyNativeDeviceRegistrationRepository(app)

    fun validate(
        accountPublicId: String,
        credentials: List<SkyNativeMlsCredentialWithKey>,
    ): Boolean {
        var body: ByteArray? = null
        var responseBytes: ByteArray? = null
        var connection: HttpURLConnection? = null
        try {
            val requestBody = SkyNativeMlsCredentialValidationPayload.encode(credentials)
            body = requestBody
            val path = CREDENTIAL_VALIDATION_PATH
            val proofHeaders = try {
                deviceRegistration.signedRequestHeaders(
                    accountPublicId = accountPublicId,
                    method = "POST",
                    path = path,
                    body = requestBody,
                )
            } catch (error: SkyNativeDeviceRegistrationException) {
                throw SkyNativeMlsCredentialValidationException(error.code, error.httpStatus)
            }
            val session = sessions.read()
                ?: throw SkyNativeMlsCredentialValidationException("session_missing")

            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                doOutput = true
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + session)
                setRequestProperty("Connection", "close")
                proofHeaders.forEach { (name, value) -> setRequestProperty(name, value) }
            }
            connection.outputStream.use { it.write(requestBody) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it) } ?: ByteArray(0)
            responseBytes = bytes
            val response = try {
                JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeMlsCredentialValidationException(
                    "invalid_mls_credential_validation_response",
                    status,
                )
            }
            if (status !in 200..299) {
                throw SkyNativeMlsCredentialValidationException(
                    response.optString("error", "mls_credential_validation_failed"),
                    status,
                )
            }
            val validField = response.opt("valid")
            if (validField !is Boolean) {
                throw SkyNativeMlsCredentialValidationException(
                    "invalid_mls_credential_validation_response",
                    status,
                )
            }
            return validField
        } catch (error: SkyNativeMlsCredentialValidationException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeMlsCredentialValidationException("mls_credential_validation_unavailable")
        } catch (_: Exception) {
            throw SkyNativeMlsCredentialValidationException("mls_credential_validation_failed")
        } finally {
            body?.fill(0)
            responseBytes?.fill(0)
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            if (total > MAX_RESPONSE_BYTES) {
                buffer.fill(0)
                throw SkyNativeMlsCredentialValidationException("mls_credential_validation_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CREDENTIAL_VALIDATION_PATH = "/api/v1/mls/credentials/validate-batch"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 15_000
        const val MAX_RESPONSE_BYTES = 64 * 1024
    }
}
