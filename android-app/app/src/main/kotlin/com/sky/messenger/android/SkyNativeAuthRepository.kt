package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

class SkyNativeAuthException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)

data class SkyNativeAccount(
    val id: String,
    val name: String,
    val role: String,
    val verified: Boolean,
)

/** Result of native login after restoring and saving the previous account master key. */
class SkyNativeLoginResult internal constructor(
    val account: SkyNativeAccount,
    val recoveryKeyEnvelope: String,
    val recoveryConfigured: Boolean,
)

class SkyNativeRecoveryResult internal constructor(
    val account: SkyNativeAccount,
    val privateProfileEnvelope: String,
)

private data class SkyApiReply(
    val body: JSONObject,
    val headers: Map<String, List<String>>,
)

/**
 * Native HTTPS OPAQUE login client. It talks directly to the existing SKY API,
 * verifies the pinned server key inside SkyOpaqueClient and stores the session
 * cookie only in the encrypted AndroidKeyStore-backed session store.
 *
 * Methods are blocking and must be called from a background thread.
 */
class SkyNativeAuthRepository(
    context: Context,
    private val opaque: SkyOpaqueClient = SkyOpaqueClient.fromBuildConfiguration(),
) {
    private val sessionStore = SkySessionStore(context.applicationContext)
    private val masterKeyStore = SkyAccountMasterKeyStore(context.applicationContext)
    private val recoveryPhrases = SkyRecoveryPhrase(context.applicationContext)
    private val recoverySigning = SkyRecoverySigning(recoveryPhrases)

    fun login(login: String, password: CharArray): SkyNativeLoginResult {
        try {
            if (login.isBlank() || login.length > 256) {
                throw SkyNativeAuthException("invalid_login")
            }
            if (password.isEmpty() || password.size > 1024) {
                throw SkyNativeAuthException("invalid_password")
            }

            val status = request("GET", "/api/v1/status", useStoredSession = false).body
            val features = status.optJSONObject("features")
                ?: throw SkyNativeAuthException("invalid_server_status")
            if (
                !status.optBoolean("authenticationConfigured", false) ||
                !features.optBoolean("authentication", false)
            ) {
                throw SkyNativeAuthException("authentication_not_available")
            }

            // OPAQUE state is local and short-lived. The server sees only protocol messages.
            val clientStart = opaque.startLogin(password.copyOf())
            val serverStart = request(
                "POST",
                "/api/v1/auth/login/start",
                JSONObject()
                    .put("login", login)
                    .put("startLoginRequest", clientStart.getString("startLoginRequest")),
                useStoredSession = false,
            ).body

            val clientFinish = opaque.finishLogin(
                password.copyOf(),
                clientStart.getString("clientLoginState"),
                serverStart.getString("loginResponse"),
                serverStart.getString("serverStaticPublicKey"),
            )

            var exportKey = clientFinish.exportKeyBytes
            var masterKey: ByteArray? = null
            try {
                val finishReply = request(
                    "POST",
                    "/api/v1/auth/login/finish",
                    JSONObject()
                        .put("loginId", serverStart.getString("loginId"))
                        .put("finishLoginRequest", clientFinish.finishLoginRequest),
                    useStoredSession = false,
                )

                val cookie = readSessionCookie(finishReply.headers)
                    ?: throw SkyNativeAuthException("session_cookie_missing")
                sessionStore.save(cookie)

                val authenticated = request("GET", "/api/v1/auth/me", useStoredSession = true).body
                val account = parseAccount(authenticated.optJSONObject("account"))

                val restoredMasterKey = try {
                    SkyEnvelopeCrypto.restoreMasterKeyFromPassword(
                        exportKey,
                        finishReply.body.getString("passwordKeyEnvelope"),
                    )
                } catch (_: Exception) {
                    throw SkyNativeAuthException("account_master_key_restore_failed")
                }
                masterKey = restoredMasterKey
                masterKeyStore.save(account.id, restoredMasterKey)

                return SkyNativeLoginResult(
                    account = account,
                    recoveryKeyEnvelope = finishReply.body.getString("recoveryKeyEnvelope"),
                    recoveryConfigured = finishReply.body.optBoolean("recoveryConfigured", false),
                )
            } catch (error: Exception) {
                sessionStore.clear()
                throw error
            } finally {
                exportKey.fill(0)
                masterKey?.fill(0)
            }
        } finally {
            password.fill('\u0000')
        }
    }


    /**
     * Passwordless recovery. The phrase never leaves the device: native BIP-39
     * derives the recovery seed, Rust JNI signs the one-time Ed25519 challenge,
     * and Android opens the returned recovery envelope locally.
     */
    fun recover(login: String, recoveryPhrase: String): SkyNativeRecoveryResult {
        var seed: ByteArray? = null
        var masterKey: ByteArray? = null
        try {
            if (login.isBlank() || login.length > 256) {
                throw SkyNativeAuthException("invalid_login")
            }
            if (!recoveryPhrases.isValid(recoveryPhrase)) {
                throw SkyNativeAuthException("recovery_phrase_invalid")
            }

            val status = request("GET", "/api/v1/status", useStoredSession = false).body
            val features = status.optJSONObject("features")
                ?: throw SkyNativeAuthException("invalid_server_status")
            if (
                !status.optBoolean("authenticationConfigured", false) ||
                !features.optBoolean("authentication", false)
            ) {
                throw SkyNativeAuthException("authentication_not_available")
            }

            val challenge = request(
                "POST",
                "/api/v1/auth/recovery/start",
                JSONObject().put("login", login),
                useStoredSession = false,
            ).body
            val expiresInSeconds = challenge.optLong("expiresInSeconds", 0L)
            val deadline = System.currentTimeMillis() + expiresInSeconds * 1000L
            if (expiresInSeconds <= 0L || expiresInSeconds > 300L) {
                throw SkyNativeAuthException("recovery_challenge_invalid")
            }

            val challengeId = challenge.getString("challengeId")
            val challengeNonce = challenge.getString("challengeNonce")
            val signature = recoverySigning.signChallenge(
                recoveryPhrase,
                challengeId,
                challengeNonce,
            )
            if (System.currentTimeMillis() >= deadline) {
                throw SkyNativeAuthException("recovery_challenge_expired")
            }

            val recovered = request(
                "POST",
                "/api/v1/auth/recovery/finish",
                JSONObject()
                    .put("challengeId", challengeId)
                    .put("signature", signature),
                useStoredSession = false,
            )
            val cookie = readSessionCookie(recovered.headers)
                ?: throw SkyNativeAuthException("session_cookie_missing")
            sessionStore.save(cookie)

            try {
                val authenticated = request("GET", "/api/v1/auth/me", useStoredSession = true).body
                val account = parseAccount(authenticated.optJSONObject("account"))
                seed = recoveryPhrases.deriveSeed(recoveryPhrase)
                masterKey = try {
                    SkyEnvelopeCrypto.restoreMasterKeyFromRecovery(
                        seed,
                        recovered.body.getString("recoveryKeyEnvelope"),
                    )
                } catch (_: Exception) {
                    throw SkyNativeAuthException("account_master_key_restore_failed")
                }
                masterKeyStore.save(account.id, masterKey)
                return SkyNativeRecoveryResult(
                    account = account,
                    privateProfileEnvelope = recovered.body.getString("privateProfileEnvelope"),
                )
            } catch (error: Exception) {
                sessionStore.clear()
                throw error
            }
        } finally {
            seed?.fill(0)
            masterKey?.fill(0)
        }
    }

    fun restoreAccountMasterKey(accountPublicId: String): ByteArray? =
        masterKeyStore.restore(accountPublicId)

    fun clearLocalAccount(accountPublicId: String) {
        masterKeyStore.clear(accountPublicId)
        sessionStore.clear()
    }

    fun currentAccount(): SkyNativeAccount? {
        if (sessionStore.read() == null) return null
        return try {
            parseAccount(request("GET", "/api/v1/auth/me").body.optJSONObject("account"))
        } catch (error: SkyNativeAuthException) {
            if (error.httpStatus == 401 || error.httpStatus == 403) {
                sessionStore.clear()
                null
            } else {
                throw error
            }
        }
    }

    fun logout() {
        if (sessionStore.read() == null) return
        try {
            request("POST", "/api/v1/auth/logout", JSONObject())
        } finally {
            sessionStore.clear()
        }
    }

    private fun request(
        method: String,
        path: String,
        payload: JSONObject? = null,
        useStoredSession: Boolean = true,
    ): SkyApiReply {
        if (!path.startsWith("/api/v1/")) {
            throw SkyNativeAuthException("api_path_rejected")
        }

        var connection: HttpURLConnection? = null
        try {
            connection = (URL(API_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Cache-Control", "no-store")
                setRequestProperty("Pragma", "no-cache")
                setRequestProperty("Connection", "close")

                if (useStoredSession) {
                    sessionStore.read()?.let { token ->
                        setRequestProperty("Cookie", SESSION_COOKIE_NAME + "=" + token)
                    }
                }

                if (payload != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }

            if (payload != null) {
                val body = payload.toString().toByteArray(StandardCharsets.UTF_8)
                connection.outputStream.use { output ->
                    output.write(body)
                    output.flush()
                }
                body.fill(0)
            }

            val status = connection.responseCode
            val responseStream = if (status in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream
            }
            val responseBytes = responseStream?.use { readBounded(it) } ?: ByteArray(0)
            val responseBody = try {
                if (responseBytes.isEmpty()) JSONObject()
                else JSONObject(String(responseBytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeAuthException("invalid_server_response", status)
            } finally {
                responseBytes.fill(0)
            }

            val headers = connection.headerFields
                .filterKeys { it != null }
                .mapKeys { it.key!! }

            if (status !in 200..299) {
                throw SkyNativeAuthException(
                    responseBody.optString("error", "request_failed"),
                    status,
                )
            }
            return SkyApiReply(responseBody, headers)
        } catch (error: SkyNativeAuthException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeAuthException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeAuthException("native_api_request_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            if (total > MAX_RESPONSE_BYTES) {
                throw SkyNativeAuthException("server_response_too_large")
            }
            output.write(buffer, 0, read)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun readSessionCookie(headers: Map<String, List<String>>): String? {
        val setCookie = headers.entries
            .firstOrNull { it.key.equals("Set-Cookie", ignoreCase = true) }
            ?.value
            ?.firstOrNull()
            ?: return null

        val pieces = setCookie.split(';').map { it.trim() }
        val nameValue = pieces.firstOrNull() ?: return null
        val separator = nameValue.indexOf('=')
        if (separator <= 0) return null

        val name = nameValue.substring(0, separator)
        val value = nameValue.substring(separator + 1)
        if (name != SESSION_COOKIE_NAME || !SESSION_COOKIE_PATTERN.matches(value)) return null

        val attributes = pieces.drop(1).map { it.lowercase() }
        if (
            "secure" !in attributes ||
            "httponly" !in attributes ||
            "path=/" !in attributes ||
            "samesite=strict" !in attributes
        ) {
            return null
        }
        return value
    }

    private fun parseAccount(value: JSONObject?): SkyNativeAccount {
        val account = value ?: throw SkyNativeAuthException("account_missing")
        val id = account.optString("id")
        val name = account.optString("name")
        val role = account.optString("role", "user")
        if (id.isBlank() || name.isBlank()) {
            throw SkyNativeAuthException("account_response_invalid")
        }
        return SkyNativeAccount(
            id = id,
            name = name,
            role = role,
            verified = account.optBoolean("verified", false),
        )
    }

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 15_000
        const val MAX_RESPONSE_BYTES = 1_048_576
        val SESSION_COOKIE_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}
