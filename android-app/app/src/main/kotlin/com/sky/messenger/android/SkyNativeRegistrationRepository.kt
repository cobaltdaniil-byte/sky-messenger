package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

class SkyNativeRegistrationException(
    val code: String,
    val httpStatus: Int = 0,
) : Exception(code)

/** A registration challenge held only in memory until the user verifies the recovery phrase. */
class SkyPendingRegistration internal constructor(
    internal var ticket: String?,
    internal var record: String?,
    internal var keyMaterial: SkyAccountKeyMaterial?,
    recoveryPhrase: String,
    internal val phoneSource: String,
    internal val expiresAtMillis: Long,
) {
    var recoveryPhrase: String = recoveryPhrase
        private set
    internal var active: Boolean = true
        private set

    internal fun close() {
        keyMaterial?.masterKey?.fill(0)
        keyMaterial = null
        ticket = null
        record = null
        recoveryPhrase = ""
        active = false
    }
}

/**
 * Native OPAQUE registration adapter for the existing SKY API contract.
 * Plaintext phone data is included only inside the locally encrypted profile envelope.
 * The account is not created until complete() is called after recovery-word verification.
 */
class SkyNativeRegistrationRepository(context: Context) {
    private val app = context.applicationContext
    private val phrases = SkyRecoveryPhrase(app)
    private val recoverySigning = SkyRecoverySigning(phrases)
    private val masterKeys = SkyAccountMasterKeyStore(app)
    private val sessions = SkySessionStore(app)
    private val opaque = SkyOpaqueClient.fromBuildConfiguration()

    fun begin(
        login: String,
        displayName: String,
        password: CharArray,
        privatePhone: String?,
        phoneSource: String = "manual",
    ): SkyPendingRegistration {
        try {
            validateInput(login, displayName, password, privatePhone, phoneSource)
            val status = request("GET", "/api/v1/status").body
            val features = status.optJSONObject("features")
                ?: throw SkyNativeRegistrationException("invalid_server_status")
            if (!status.optBoolean("authenticationConfigured", false) ||
                !features.optBoolean("registration", false)) {
                throw SkyNativeRegistrationException("registration_not_available")
            }

            val opaqueStart = opaque.startRegistration(password.copyOf())
            val start = request(
                "POST",
                "/api/v1/auth/registration/start",
                JSONObject()
                    .put("login", login.trim().lowercase())
                    .put("displayName", displayName.trim())
                    .put("registrationRequest", opaqueStart.getString("registrationRequest")),
            )
            val ticket = start.body.optString("registrationTicket")
            val registrationResponse = start.body.optString("registrationResponse")
            val serverPublicKey = start.body.optString("serverStaticPublicKey")
            val expiresIn = start.body.optLong("expiresInSeconds", 0L)
            if (!TICKET_PATTERN.matches(ticket) || registrationResponse.isBlank() ||
                serverPublicKey.isBlank() || expiresIn !in 1L..600L) {
                throw SkyNativeRegistrationException("registration_challenge_invalid")
            }
            val deadline = System.currentTimeMillis() + expiresIn * 1000L

            val opaqueFinish = opaque.finishRegistration(
                password.copyOf(),
                opaqueStart.getString("clientRegistrationState"),
                registrationResponse,
                serverPublicKey,
            )
            val registrationRecord = opaqueFinish.optString("registrationRecord")
            val exportKey = opaqueFinish.optString("exportKey")
            if (registrationRecord.isBlank() || exportKey.isBlank()) {
                throw SkyNativeRegistrationException("opaque_registration_material_invalid")
            }
            if (System.currentTimeMillis() >= deadline) {
                throw SkyNativeRegistrationException("registration_ticket_expired")
            }

            val recoveryPhrase = phrases.generate()
            val recoveryPublicKey = recoverySigning.derivePublicKey(recoveryPhrase)
            val seed = phrases.deriveSeed(recoveryPhrase)
            val profile = JSONObject()
                .put("phone", privatePhone?.trim().orEmpty())
                .put("phoneVisibility", "private")
                .put("phoneSource", phoneSource)
            val keyMaterial = try {
                SkyEnvelopeCrypto.createAccountKeyMaterial(
                    opaqueExportKey = exportKey,
                    recoverySeed = seed,
                    privateProfileJson = profile.toString(),
                    recoveryPublicKey = recoveryPublicKey,
                )
            } finally {
                seed.fill(0)
            }

            return SkyPendingRegistration(
                ticket = ticket,
                record = registrationRecord,
                keyMaterial = keyMaterial,
                recoveryPhrase = recoveryPhrase,
                phoneSource = phoneSource,
                expiresAtMillis = deadline,
            )
        } finally {
            password.fill('\u0000')
        }
    }

    /** Completes server registration only after the user has confirmed recovery words. */
    fun complete(pending: SkyPendingRegistration): SkyNativeAccount {
        check(pending.active) { "registration_session_closed" }
        if (System.currentTimeMillis() >= pending.expiresAtMillis) {
            pending.close()
            throw SkyNativeRegistrationException("registration_ticket_expired")
        }
        val ticket = pending.ticket ?: throw SkyNativeRegistrationException("registration_ticket_missing")
        val record = pending.record ?: throw SkyNativeRegistrationException("registration_record_missing")
        val material = pending.keyMaterial ?: throw SkyNativeRegistrationException("registration_key_material_missing")
        val finish = request(
            "POST",
            "/api/v1/auth/registration/finish",
            JSONObject()
                .put("registrationTicket", ticket)
                .put("registrationRecord", record)
                .put("passwordKeyEnvelope", JSONObject(material.passwordKeyEnvelope))
                .put("recoveryKeyEnvelope", JSONObject(material.recoveryKeyEnvelope))
                .put("privateProfileEnvelope", JSONObject(material.privateProfileEnvelope))
                .put("recoveryPublicKey", material.recoveryPublicKey)
                .put("phoneSource", pending.phoneSource),
        )
        if (!finish.body.optBoolean("ok", false)) {
            throw SkyNativeRegistrationException("registration_finish_rejected", finish.status)
        }
        val account = parseAccount(finish.body.optJSONObject("account"))
        val cookie = readSessionCookie(finish.headers)
            ?: throw SkyNativeRegistrationException("session_cookie_missing", finish.status)

        try {
            masterKeys.save(account.id, material.masterKey)
            sessions.save(cookie)
        } catch (error: Exception) {
            sessions.clear()
            throw SkyNativeRegistrationException("registration_local_storage_failed")
        } finally {
            pending.close()
        }
        return account
    }

    fun cancel(pending: SkyPendingRegistration) {
        pending.close()
    }

    private fun validateInput(
        login: String,
        displayName: String,
        password: CharArray,
        privatePhone: String?,
        phoneSource: String,
    ) {
        require(LOGIN_PATTERN.matches(login.trim().lowercase())) { "invalid_login" }
        require(displayName.trim().isNotEmpty() && displayName.trim().length <= 48) { "invalid_display_name" }
        require(password.isNotEmpty() && password.size <= 1024) { "invalid_password" }
        require(privatePhone == null || privatePhone.length <= 40) { "private_phone_invalid" }
        require(phoneSource == "manual" || phoneSource == "android_hint") { "invalid_phone_source" }
    }

    private data class ApiReply(val body: JSONObject, val headers: Map<String, List<String>>, val status: Int)

    private fun request(method: String, path: String, payload: JSONObject? = null): ApiReply {
        require(path.startsWith("/api/v1/") && !path.contains("..")) { "api_path_rejected" }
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
                if (payload != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            if (payload != null) {
                val bytes = payload.toString().toByteArray(StandardCharsets.UTF_8)
                try { connection.outputStream.use { it.write(bytes); it.flush() } }
                finally { bytes.fill(0) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readBounded(it) } ?: ByteArray(0)
            val body = try {
                if (bytes.isEmpty()) JSONObject() else JSONObject(String(bytes, StandardCharsets.UTF_8))
            } catch (_: Exception) {
                throw SkyNativeRegistrationException("invalid_server_response", status)
            } finally { bytes.fill(0) }
            val headers = connection.headerFields.filterKeys { it != null }.mapKeys { it.key!! }
            if (status !in 200..299) {
                throw SkyNativeRegistrationException(body.optString("error", "request_failed"), status)
            }
            return ApiReply(body, headers, status)
        } catch (error: SkyNativeRegistrationException) {
            throw error
        } catch (_: IOException) {
            throw SkyNativeRegistrationException("network_unavailable")
        } catch (_: Exception) {
            throw SkyNativeRegistrationException("native_registration_request_failed")
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBounded(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            if (total > MAX_RESPONSE_BYTES) {
                buffer.fill(0)
                throw SkyNativeRegistrationException("server_response_too_large")
            }
            output.write(buffer, 0, count)
        }
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun readSessionCookie(headers: Map<String, List<String>>): String? {
        val setCookie = headers.entries.firstOrNull { it.key.equals("Set-Cookie", true) }?.value?.firstOrNull() ?: return null
        val parts = setCookie.split(';').map { it.trim() }
        val nameValue = parts.firstOrNull() ?: return null
        val separator = nameValue.indexOf('=')
        if (separator <= 0 || nameValue.substring(0, separator) != SESSION_COOKIE_NAME) return null
        val value = nameValue.substring(separator + 1)
        if (!SESSION_PATTERN.matches(value)) return null
        val attributes = parts.drop(1).map { it.lowercase() }
        if ("secure" !in attributes || "httponly" !in attributes || "path=/" !in attributes || "samesite=strict" !in attributes) return null
        return value
    }

    private fun parseAccount(value: JSONObject?): SkyNativeAccount {
        val account = value ?: throw SkyNativeRegistrationException("account_missing")
        val id = account.optString("id")
        val name = account.optString("name")
        if (!ACCOUNT_PATTERN.matches(id) || name.isBlank()) throw SkyNativeRegistrationException("account_response_invalid")
        return SkyNativeAccount(id, name, account.optString("role", "user"), account.optBoolean("verified", false))
    }

    private companion object {
        const val API_BASE_URL = "https://msg.cobaltinc.ru"
        const val SESSION_COOKIE_NAME = "__Host-sky_session"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 15_000
        const val MAX_RESPONSE_BYTES = 1_048_576
        val LOGIN_PATTERN = Regex("^[a-z0-9][a-z0-9._-]{2,31}$")
        val TICKET_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        val SESSION_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
        val ACCOUNT_PATTERN = Regex("^(?:1|[0-9]{9})$")
    }
}
