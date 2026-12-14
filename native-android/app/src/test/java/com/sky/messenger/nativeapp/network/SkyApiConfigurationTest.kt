package com.sky.messenger.nativeapp.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SkyApiConfigurationTest {
    @Test
    fun acceptsTheConfiguredHttpsOriginAndResolvesApiRoutes() {
        val config = SkyApiConfiguration.fromBaseUrl("https://msg.cobaltinc.ru")
        val url = config.resolveApiPath("/api/v1/status")
        assertEquals("https", url.scheme)
        assertEquals("msg.cobaltinc.ru", url.host)
        assertEquals("/api/v1/status", url.encodedPath)
    }

    @Test
    fun rejectsHttpAndOriginDecorations() {
        listOf(
            "http://msg.cobaltinc.ru",
            "https://user:password@msg.cobaltinc.ru",
            "https://msg.cobaltinc.ru/path",
            "https://msg.cobaltinc.ru/?token=abc",
            "https://msg.cobaltinc.ru/#fragment",
            "https://msg.cobaltinc.ru:8443",
        ).forEach { value ->
            assertThrows(SkyNetworkException::class.java) {
                SkyApiConfiguration.fromBaseUrl(value)
            }
        }
    }

    @Test
    fun rejectsPathTraversalAndNonApiRoutes() {
        val config = SkyApiConfiguration.fromBaseUrl("https://msg.cobaltinc.ru")
        listOf(
            "/health",
            "/api/v1/../admin",
            "/api/v1/%2e%2e/admin",
            "/api/v1\\admin",
            "/api/v1/status\n",
        ).forEach { path ->
            assertThrows(SkyNetworkException::class.java) {
                config.resolveApiPath(path)
            }
        }
    }
}
