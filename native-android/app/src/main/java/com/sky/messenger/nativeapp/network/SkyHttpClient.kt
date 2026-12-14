package com.sky.messenger.nativeapp.network

import android.content.Context
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException

/**
 * Single reusable native HTTPS transport. Redirects are disabled so credentials
 * can never be forwarded to a different host. Request/response bodies are not
 * logged or cached. POST retry is disabled to avoid replaying one-time auth steps.
 */
class SkyHttpClient(
    context: Context,
    private val configuration: SkyApiConfiguration,
) {
    val sessionCookies = SkySessionCookieJar(context, configuration.baseUrl.host)

    private val client = OkHttpClient.Builder()
        .cookieJar(sessionCookies)
        .addNetworkInterceptor(SkySessionCookiePolicyInterceptor())
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .pingInterval(30, TimeUnit.SECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(45, TimeUnit.SECONDS)
        .build()

    suspend fun getJson(path: String): JSONObject = executeJson("GET", path, null)

    suspend fun postJson(path: String, payload: JSONObject): JSONObject =
        executeJson("POST", path, payload.toString())

    /**
     * Opens the authenticated native live-event socket. The Origin is the same
     * HTTPS origin as the API; the encrypted session cookie is supplied by the
     * shared CookieJar. The server additionally requires this session to be
     * bound to a registered, non-revoked device before it accepts the socket.
     */
    fun openLiveSocket(listener: WebSocketListener): WebSocket {
        val socketUrl = configuration.resolveApiPath("/api/v1/live")
            .newBuilder()
            .build()
        val request = Request.Builder()
            .url(socketUrl)
            .header("Origin", configuration.baseUrl.toString().removeSuffix("/"))
            .header("Cache-Control", "no-store")
            .build()
        return client.newWebSocket(request, listener)
    }

    private suspend fun executeJson(
        method: String,
        path: String,
        jsonBody: String?,
    ): JSONObject {
        val url = configuration.resolveApiPath(path)
        val requestBuilder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store")
            .header("Pragma", "no-cache")

        val request = when (method) {
            "GET" -> requestBuilder.get().build()
            "POST" -> requestBuilder
                .header("Content-Type", "application/json; charset=utf-8")
                .post(
                    (jsonBody ?: "{}").toRequestBody(
                        "application/json; charset=utf-8".toMediaType(),
                    ),
                )
                .build()
            else -> throw SkyNetworkException("api_method_not_supported")
        }

        return suspendCancellableCoroutine { continuation ->
            val call = client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : okhttp3.Callback {
                override fun onFailure(call: okhttp3.Call, error: IOException) {
                    val localFailure = sessionCookies.takeLocalFailure()
                    if (continuation.isActive) {
                        continuation.resumeWithException(
                            localFailure?.let { SkyNetworkException(it, cause = error) } ?: error,
                        )
                    }
                }

                override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
                    val result = try {
                        response.use { received ->
                            sessionCookies.takeLocalFailure()?.let {
                                throw SkyNetworkException(it)
                            }
                            val responseBody = received.body?.string().orEmpty()
                            if (responseBody.toByteArray(Charsets.UTF_8).size > MAX_RESPONSE_BYTES) {
                                throw SkyNetworkException("api_response_too_large", received.code)
                            }
                            val json = try {
                                JSONObject(responseBody)
                            } catch (error: JSONException) {
                                throw SkyNetworkException("api_response_invalid_json", received.code, error)
                            }

                            if (!received.isSuccessful) {
                                val code = json.optString("error").ifBlank { "request_failed" }
                                val message = json.optString("message")
                                    .ifBlank { "Сервер отклонил запрос (HTTP ${received.code})." }
                                throw SkyNetworkException(code, received.code).also {
                                    // Do not keep the server's free-form body in logs.
                                }
                            }
                            json
                        }
                    } catch (error: Exception) {
                        if (continuation.isActive) continuation.resumeWithException(error)
                        return
                    }
                    if (continuation.isActive) continuation.resumeWith(Result.success(result))
                }
            })
        }
    }

    private companion object {
        const val MAX_RESPONSE_BYTES = 5 * 1024 * 1024
    }
}
