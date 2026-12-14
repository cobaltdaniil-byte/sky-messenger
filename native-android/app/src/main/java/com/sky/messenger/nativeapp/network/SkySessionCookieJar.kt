package com.sky.messenger.nativeapp.network

import android.content.Context
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import org.json.JSONObject
import com.sky.messenger.nativeapp.security.EncryptedLocalValueStore
import com.sky.messenger.nativeapp.security.VaultCryptoException
import java.nio.charset.StandardCharsets

/**
 * Persists only the HttpOnly SKY session token, encrypted with the AndroidKeyStore
 * account-scoped vault key. The account public ID is non-secret routing metadata.
 *
 * The login/registration response cookie remains in memory until the returned
 * account ID is parsed and activateAccount() binds it to the correct account.
 */
class SkySessionCookieJar(
    context: Context,
    private val apiHost: String,
    private val vault: EncryptedLocalValueStore = EncryptedLocalValueStore(context),
) : CookieJar {
    private val metadata = context.applicationContext.getSharedPreferences(
        "sky_native_session_metadata_v1",
        Context.MODE_PRIVATE,
    )
    private val lock = Any()
    private var activeAccountId: String? = metadata.getString(KEY_ACCOUNT_ID, null)
    private var pendingCookie: Cookie? = null
    private var lastLocalFailure: String? = null

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) = synchronized(lock) {
        if (!url.isHttps || url.host != apiHost) return@synchronized
        val authCompletion = url.encodedPath.endsWith("/auth/login/finish") ||
            url.encodedPath.endsWith("/auth/registration/finish") ||
            url.encodedPath.endsWith("/auth/admin-registration/finish")

        for (cookie in cookies) {
            if (cookie.name != SkySessionCookiePolicy.COOKIE_NAME) continue
            if (!cookie.secure || !cookie.httpOnly || !cookie.hostOnly ||
                cookie.path != "/" || cookie.domain != apiHost
            ) {
                lastLocalFailure = "session_cookie_security_policy_rejected"
                continue
            }

            if (cookie.expiresAt <= System.currentTimeMillis() || cookie.value.isEmpty()) {
                val accountId = activeAccountId
                if (accountId != null) {
                    try {
                        vault.remove(accountId, SESSION_RECORD_ID)
                    } catch (error: VaultCryptoException) {
                        lastLocalFailure = error.code
                    }
                }
                if (authCompletion) pendingCookie = null
                continue
            }

            if (authCompletion || activeAccountId == null) {
                pendingCookie = cookie
            } else {
                try {
                    persistCookie(activeAccountId!!, cookie)
                } catch (error: Exception) {
                    lastLocalFailure = (error as? VaultCryptoException)?.code
                        ?: "session_cookie_persist_failed"
                }
            }
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> = synchronized(lock) {
        if (!url.isHttps || url.host != apiHost || isUnauthenticatedAuthPath(url.encodedPath)) {
            return@synchronized emptyList()
        }
        val accountId = activeAccountId ?: return@synchronized emptyList()

        val payload = try {
            vault.read(accountId, SESSION_RECORD_ID)
        } catch (error: VaultCryptoException) {
            lastLocalFailure = error.code
            return@synchronized emptyList()
        } ?: return@synchronized emptyList()

        try {
            val record = JSONObject(String(payload, StandardCharsets.UTF_8))
            val host = record.optString("host")
            val expiresAt = record.optLong("expiresAt", 0L)
            val value = record.optString("value")
            if (host != apiHost || expiresAt <= System.currentTimeMillis() ||
                !TOKEN_PATTERN.matches(value)
            ) {
                if (expiresAt > 0L && expiresAt <= System.currentTimeMillis()) {
                    try {
                        vault.remove(accountId, SESSION_RECORD_ID)
                    } catch (error: Exception) {
                        lastLocalFailure = (error as? VaultCryptoException)?.code
                            ?: "session_cookie_expiry_cleanup_failed"
                    }
                } else {
                    lastLocalFailure = "session_cookie_record_invalid"
                }
                return@synchronized emptyList()
            }

            listOf(
                Cookie.Builder()
                    .name(SkySessionCookiePolicy.COOKIE_NAME)
                    .value(value)
                    .hostOnlyDomain(apiHost)
                    .path("/")
                    .secure()
                    .httpOnly()
                    .expiresAt(expiresAt)
                    .build(),
            )
        } catch (error: Exception) {
            lastLocalFailure = (error as? VaultCryptoException)?.code
                ?: "session_cookie_record_invalid"
            emptyList()
        } finally {
            payload.fill(0)
        }
    }

    fun activateAccount(accountPublicId: String) = synchronized(lock) {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "Invalid account public ID"
        }
        val cookie = pendingCookie
            ?: throw SkyNetworkException("session_cookie_missing_after_authentication")
        if (cookie.expiresAt <= System.currentTimeMillis()) {
            pendingCookie = null
            throw SkyNetworkException("session_cookie_expired")
        }
        persistCookie(accountPublicId, cookie)
        if (!metadata.edit().putString(KEY_ACCOUNT_ID, accountPublicId).commit()) {
            throw SkyNetworkException("session_metadata_persist_failed")
        }
        activeAccountId = accountPublicId
        pendingCookie = null
    }

    fun clearAccount() = synchronized(lock) {
        val accountId = activeAccountId
        if (accountId != null) {
            try {
                vault.remove(accountId, SESSION_RECORD_ID)
            } catch (error: Exception) {
                lastLocalFailure = (error as? VaultCryptoException)?.code
                    ?: "session_cookie_remove_failed"
            }
        }
        activeAccountId = null
        pendingCookie = null
        metadata.edit().remove(KEY_ACCOUNT_ID).commit()
    }

    /**
     * Returns a short-lived host-only cookie header for the bundled same-origin MLS
     * runtime. The caller must not log or persist the returned value.
     */
    fun exportCookieHeader(accountPublicId: String): String = synchronized(lock) {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "Invalid account public ID"
        }
        if (activeAccountId != accountPublicId) {
            throw SkyNetworkException("session_cookie_account_mismatch")
        }
        val payload = vault.read(accountPublicId, SESSION_RECORD_ID)
            ?: throw SkyNetworkException("session_cookie_missing")
        try {
            val record = JSONObject(String(payload, StandardCharsets.UTF_8))
            val host = record.optString("host")
            val expiresAt = record.optLong("expiresAt", 0L)
            val value = record.optString("value")
            val remainingSeconds = ((expiresAt - System.currentTimeMillis()) / 1000L)
                .coerceAtLeast(0L)
            if (host != apiHost || remainingSeconds < 1L || !TOKEN_PATTERN.matches(value)) {
                throw SkyNetworkException("session_cookie_record_invalid")
            }
            "${SkySessionCookiePolicy.COOKIE_NAME}=$value; Path=/; Max-Age=$remainingSeconds; Secure; HttpOnly; SameSite=Strict"
        } finally {
            payload.fill(0)
        }
    }

    fun discardPendingCookie() = synchronized(lock) {
        pendingCookie = null
    }

    internal fun takeLocalFailure(): String? = synchronized(lock) {
        val failure = lastLocalFailure
        lastLocalFailure = null
        failure
    }

    private fun persistCookie(accountId: String, cookie: Cookie) {
        val json = JSONObject()
            .put("host", apiHost)
            .put("expiresAt", cookie.expiresAt)
            .put("value", cookie.value)
            .toString()
        val bytes = json.toByteArray(StandardCharsets.UTF_8)
        try {
            vault.write(accountId, SESSION_RECORD_ID, bytes)
        } finally {
            bytes.fill(0)
        }
    }

    private fun isUnauthenticatedAuthPath(path: String): Boolean =
        path == "/api/v1/status" ||
            path == "/api/v1/auth/registration/start" ||
            path == "/api/v1/auth/registration/finish" ||
            path == "/api/v1/auth/login/start" ||
            path == "/api/v1/auth/login/finish" ||
            path == "/api/v1/auth/admin-registration/start" ||
            path == "/api/v1/auth/admin-registration/finish"

    private companion object {
        const val KEY_ACCOUNT_ID = "active_account_public_id"
        const val SESSION_RECORD_ID = "sky-session-cookie-v1"
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val TOKEN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    }
}
