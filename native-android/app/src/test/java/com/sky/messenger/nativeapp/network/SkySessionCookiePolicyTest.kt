package com.sky.messenger.nativeapp.network

import java.net.ProtocolException
import org.junit.Assert.assertThrows
import org.junit.Test

class SkySessionCookiePolicyTest {
    private val token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

    @Test
    fun acceptsTheExactSkyHostCookieContract() {
        SkySessionCookiePolicy.validateSetCookieHeader(
            "__Host-sky_session=$token; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Strict",
        )
    }

    @Test
    fun acceptsSecureSessionCookieClearingHeader() {
        SkySessionCookiePolicy.validateSetCookieHeader(
            "__Host-sky_session=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict",
        )
    }

    @Test
    fun rejectsCookieWithDomainAttribute() {
        assertThrows(ProtocolException::class.java) {
            SkySessionCookiePolicy.validateSetCookieHeader(
                "__Host-sky_session=$token; Domain=example.com; Path=/; Secure; HttpOnly; SameSite=Strict",
            )
        }
    }

    @Test
    fun rejectsCookieWithoutHttpOnly() {
        assertThrows(ProtocolException::class.java) {
            SkySessionCookiePolicy.validateSetCookieHeader(
                "__Host-sky_session=$token; Max-Age=34560000; Path=/; Secure; SameSite=Strict",
            )
        }
    }

    @Test
    fun rejectsCookieWithWeakSameSitePolicy() {
        assertThrows(ProtocolException::class.java) {
            SkySessionCookiePolicy.validateSetCookieHeader(
                "__Host-sky_session=$token; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Lax",
            )
        }
    }

    @Test
    fun rejectsMalformedSessionTokens() {
        assertThrows(ProtocolException::class.java) {
            SkySessionCookiePolicy.validateSetCookieHeader(
                "__Host-sky_session=not-a-token; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Strict",
            )
        }
    }
}
