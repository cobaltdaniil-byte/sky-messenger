package com.sky.messenger.nativeapp.network

import java.net.ProtocolException

/**
 * Enforces the deployed SKY session-cookie contract before OkHttp's CookieJar
 * can accept a Set-Cookie response. The __Host- prefix requires Secure, Path=/,
 * and no Domain attribute; SKY additionally requires HttpOnly and SameSite=Strict.
 */
internal object SkySessionCookiePolicy {
    const val COOKIE_NAME = "__Host-sky_session"
    private val TOKEN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")

    fun validateSetCookieHeader(header: String) {
        val sections = header.split(';').map(String::trim)
        val first = sections.firstOrNull().orEmpty()
        if (first.substringBefore('=', missingDelimiterValue = "") != COOKIE_NAME) return

        val separator = first.indexOf('=')
        if (separator <= 0) throw ProtocolException("SKY session cookie has no value separator")
        val value = first.substring(separator + 1)
        val attributes = sections.drop(1).mapNotNull { item ->
            val index = item.indexOf('=')
            if (index <= 0) null
            else item.substring(0, index).trim().lowercase() to item.substring(index + 1).trim()
        }.toMap()
        val flags = sections.drop(1).map { it.substringBefore('=').trim().lowercase() }.toSet()

        if ("secure" !in flags || "httponly" !in flags ||
            attributes["path"] != "/" ||
            !attributes["samesite"].equals("Strict", ignoreCase = true) ||
            "domain" in attributes
        ) {
            throw ProtocolException("SKY session cookie security attributes are invalid")
        }

        val isExpired = attributes["max-age"] == "0"
        if (value.isEmpty()) {
            if (!isExpired) throw ProtocolException("SKY session cookie value is empty")
        } else if (!TOKEN_PATTERN.matches(value)) {
            throw ProtocolException("SKY session cookie token format is invalid")
        }
    }
}
