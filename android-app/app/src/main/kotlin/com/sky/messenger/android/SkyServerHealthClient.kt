package com.sky.messenger.android

import java.net.HttpURLConnection
import java.net.URL

data class SkyHealthResult(
    val success: Boolean,
    val httpStatus: Int?,
    val durationMs: Long,
    val errorCode: String?,
)

/** Minimal native HTTPS client. It never uses WebView cookies or JavaScript. */
class SkyServerHealthClient(
    private val healthUrl: String = "https://msg.cobaltinc.ru/health",
) {
    fun check(): SkyHealthResult {
        val startedAt = System.nanoTime()
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(healthUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 8_000
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Cache-Control", "no-cache")
            }
            val status = connection.responseCode
            val elapsed = (System.nanoTime() - startedAt) / 1_000_000L
            SkyHealthResult(
                success = status in 200..299,
                httpStatus = status,
                durationMs = elapsed,
                errorCode = if (status in 200..299) null else "http_$status",
            )
        } catch (error: Exception) {
            val elapsed = (System.nanoTime() - startedAt) / 1_000_000L
            SkyHealthResult(
                success = false,
                httpStatus = null,
                durationMs = elapsed,
                errorCode = error.javaClass.simpleName,
            )
        } finally {
            connection?.disconnect()
        }
    }
}
