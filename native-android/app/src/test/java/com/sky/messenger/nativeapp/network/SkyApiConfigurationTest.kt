package com.sky.messenger.nativeapp.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SkyApiConfigurationTest {
    @Test
    fun acceptsTheConfiguredHttpsOriginAndResolvesApiRoutes() {
        val config = SkyApiConfiguration.fromBaseUrl("https://sky-messenger.sky-messenger.workers.dev")
        val url = config.resolveApiPath("/api/v1/status")
        assertEquals("https", url.scheme)
        assertEquals("sky-messenger.sky-messenger.workers.dev", url.host)
        assertEquals("/api/v1/status", url.encodedPath)
    }

    @Test
    fun rejectsHttpAndOriginDecorations() {
        listOf(
            "http://sky-messenger.sky-messenger.workers.dev",
            "https://user:password@sky-messenger.sky-messenger.workers.dev",
            "https://sky-messenger.sky-messenger.workers.dev/path",
            "https://sky-messenger.sky-messenger.workers.dev/?token=abc",
            "https://sky-messenger.sky-messenger.workers.dev/#fragment",
            "https://sky-messenger.sky-messenger.workers.dev:8443",
        ).forEach { value ->
            assertThrows(SkyNetworkException::class.java) {
                SkyApiConfiguration.fromBaseUrl(value)
            }
        }
    }

    @Test
    fun rejectsPathTraversalAndNonApiRoutes() {
        val config = SkyApiConfiguration.fromBaseUrl("https://sky-messenger.sky-messenger.workers.dev")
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
