package com.sky.messenger.nativeapp

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebSettings
import com.sky.messenger.nativeapp.auth.SkyNativeAuthRepository
import com.sky.messenger.nativeapp.auth.SkyNativeAuthSession
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class SkyNativeMlsMessage(
    val id: String,
    val direction: String,
    val createdAt: Long,
    val text: String,
    val archived: Boolean,
)

data class SkyNativeMlsSyncResult(
    val status: String,
    val messages: List<SkyNativeMlsMessage>,
    val detail: String?,
    val processed: Int,
    val acknowledged: Int,
    val deliveredPackets: Int = 0,
)

class SkyNativeMlsRuntimeException(
    val code: String,
) : Exception(code)

class SkyNativeMlsRuntime(
    context: Context,
    private val authRepository: SkyNativeAuthRepository,
    private val authSession: SkyNativeAuthSession,
) : AutoCloseable {
    private val appContext = context.applicationContext
    private val activity = findActivity(context)
        ?: throw IllegalArgumentException("SKY MLS runtime requires an Activity context")
    private val closed = AtomicBoolean(false)
    private val pageLoaded = CompletableDeferred<Unit>()
    private val pending = ConcurrentHashMap<String, Continuation<JSONObject>>()
    private var initialized = false
    @Volatile private var nativeIdentity: com.sky.messenger.nativeapp.security.SkyNativeMlsIdentity? = null

    val webView: WebView = WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.safeBrowsingEnabled = true
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
        addJavascriptInterface(NativeBridge(), JS_BRIDGE_NAME)
        webChromeClient = WebChromeClient()
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
            ): Boolean {
                val uri = request?.url ?: return true
                return !isRuntimePage(uri)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val uri = runCatching { Uri.parse(url.orEmpty()) }.getOrNull()
                if (uri != null && isRuntimePage(uri) && !pageLoaded.isCompleted) {
                    pageLoaded.complete(Unit)
                }
            }
        }
        isVerticalScrollBarEnabled = false
        isHorizontalScrollBarEnabled = false
        overScrollMode = WebView.OVER_SCROLL_NEVER
        loadDataWithBaseURL(
            RUNTIME_PAGE_URL,
            buildRuntimeHtml(),
            "text/html",
            "UTF-8",
            null,
        )
    }

    suspend fun initialize(): JSONObject {
        check(!closed.get()) { "native_mls_runtime_closed" }
        if (initialized) return JSONObject().put("ready", true)

        val credentials = withContext(Dispatchers.IO) {
            authRepository.mlsRuntimeCredentials(authSession.account.id)
        }
        try {
            nativeIdentity = credentials.identity
            installSessionCookie(credentials.sessionCookieHeader)
            try {
                withTimeout(PAGE_LOAD_TIMEOUT_MS) { pageLoaded.await() }
            } catch (_: TimeoutCancellationException) {
                throw SkyNativeMlsRuntimeException("native_mls_engine_page_timeout")
            }

            val payload = JSONObject()
                .put("accountPublicId", authSession.account.id)
                .put("deviceId", credentials.identity.deviceId)
                .put("fingerprint", credentials.identity.fingerprint)
                .put("publicKeyBase64Url", credentials.identity.publicKeyBase64Url)
                .put("handleId", credentials.identity.handleId)
                .put("masterKeyBase64Url", encodeBase64Url(credentials.masterKey))
            val response = dispatch("bootstrap", payload)
            if (!response.optBoolean("ready", false)) {
                throw SkyNativeMlsRuntimeException("native_mls_bootstrap_not_confirmed")
            }
            initialized = true
            return response
        } finally {
            credentials.masterKey.fill(0)
        }
    }

    suspend fun syncConversation(
        conversationId: String,
        kind: String,
        isCreator: Boolean = false,
        peerPublicId: String? = null,
    ): SkyNativeMlsSyncResult {
        ensureInitialized()
        val response = dispatch(
            "sync",
            JSONObject()
                .put("conversationId", conversationId)
                .put("kind", if (kind == "group") "group" else "direct")
                .put("isCreator", isCreator)
                .put("peerPublicId", peerPublicId),
        )
        return parseSyncResult(response)
    }

    suspend fun sendMessage(conversationId: String, kind: String, text: String): SkyNativeMlsSyncResult {
        ensureInitialized()
        val response = dispatch(
            "send",
            JSONObject()
                .put("conversationId", conversationId)
                .put("kind", if (kind == "group") "group" else "direct")
                .put("text", text),
        )
        return parseSyncResult(response)
    }

    suspend fun retryPendingMessages(conversationId: String, kind: String): SkyNativeMlsSyncResult {
        ensureInitialized()
        val response = dispatch(
            "retry",
            JSONObject()
                .put("conversationId", conversationId)
                .put("kind", if (kind == "group") "group" else "direct"),
        )
        return parseSyncResult(response)
    }

    private suspend fun ensureInitialized() {
        if (!initialized) initialize()
    }

    private suspend fun dispatch(action: String, args: JSONObject): JSONObject =
        try {
            withTimeout(DISPATCH_TIMEOUT_MS) {
                suspendCancellableCoroutine { continuation ->
                    if (closed.get()) {
                        continuation.resumeWithException(SkyNativeMlsRuntimeException("native_mls_runtime_closed"))
                        return@suspendCancellableCoroutine
                    }
                    val requestId = UUID.randomUUID().toString()
                    pending[requestId] = continuation
                    continuation.invokeOnCancellation { pending.remove(requestId) }

                    val script = "window.SkyMlsEngine.dispatch(" +
                        JSONObject.quote(requestId) + "," +
                        JSONObject.quote(action) + "," +
                        JSONObject.quote(args.toString()) + ");"
                    webView.post {
                        if (closed.get()) {
                            pending.remove(requestId)?.resumeWithException(
                                SkyNativeMlsRuntimeException("native_mls_runtime_closed"),
                            )
                            return@post
                        }
                        // dispatch() intentionally returns immediately; its actual result
                        // arrives later through the JS bridge callback.
                        webView.evaluateJavascript(script, null)
                    }
                }
            }
        } catch (_: TimeoutCancellationException) {
            throw SkyNativeMlsRuntimeException("native_mls_operation_timeout")
        }

    private fun parseSyncResult(response: JSONObject): SkyNativeMlsSyncResult {
        val rawMessages = response.optJSONArray("messages") ?: JSONArray()
        val messages = buildList(rawMessages.length()) {
            for (index in 0 until rawMessages.length()) {
                val row = rawMessages.optJSONObject(index) ?: continue
                val id = row.optString("id")
                val direction = row.optString("direction")
                val createdAt = row.optLong("createdAt", -1L)
                val text = row.optString("text")
                if (id.isBlank() || direction !in setOf("inbound", "outbound") ||
                    createdAt < 0L || !row.has("text")
                ) continue
                add(
                    SkyNativeMlsMessage(
                        id = id,
                        direction = direction,
                        createdAt = createdAt,
                        text = text,
                        archived = row.optBoolean("archived", false),
                    ),
                )
            }
        }
        return SkyNativeMlsSyncResult(
            status = response.optString("status", "ready"),
            messages = messages,
            detail = response.optString("detail").takeIf { it.isNotBlank() },
            processed = response.optInt("processed", 0).coerceAtLeast(0),
            acknowledged = response.optInt("acknowledged", 0).coerceAtLeast(0),
            deliveredPackets = response.optInt("deliveredPackets", 0).coerceAtLeast(0),
        )
    }

    private suspend fun installSessionCookie(cookie: String) {
        val accepted = suspendCancellableCoroutine<Boolean> { continuation ->
            CookieManager.getInstance().setCookie(API_ORIGIN, cookie) { success ->
                if (continuation.isActive) continuation.resume(success)
            }
        }
        if (!accepted) throw SkyNativeMlsRuntimeException("native_mls_session_cookie_install_failed")
        CookieManager.getInstance().flush()
    }

    private fun buildRuntimeHtml(): String {
        val bundle = appContext.assets.open(MLS_BUNDLE_ASSET)
            .bufferedReader(StandardCharsets.UTF_8)
            .use { it.readText() }
        val safeBundle = bundle.replace("</script", "<\\/script", ignoreCase = true)
        return """
            <!doctype html>
            <html>
              <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src https://msg.cobaltinc.ru; style-src 'none'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
              </head>
              <body><script>$safeBundle</script></body>
            </html>
        """.trimIndent()
    }

    private fun isRuntimePage(uri: Uri): Boolean =
        uri.scheme == "https" &&
            uri.host == API_HOST &&
            uri.encodedPath == RUNTIME_PATH

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        val error = SkyNativeMlsRuntimeException("native_mls_runtime_closed")
        pending.values.forEach { it.resumeWithException(error) }
        pending.clear()
        nativeIdentity = null
        if (initialized) {
            webView.post {
                webView.evaluateJavascript(
                    "window.SkyMlsEngine && window.SkyMlsEngine.dispatch('close', '{}');",
                    null,
                )
            }
        }
        webView.post {
            webView.stopLoading()
            webView.removeJavascriptInterface(JS_BRIDGE_NAME)
            webView.loadUrl("about:blank")
            webView.destroy()
        }
        CookieManager.getInstance().setCookie(
            API_ORIGIN,
            "__Host-sky_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict",
        )
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun signMls(requestId: String, payloadBase64Url: String) {
            if (!REQUEST_ID_PATTERN.matches(requestId) || closed.get()) return
            var payload: ByteArray? = null
            var signature: ByteArray? = null
            try {
                payload = decodeBase64Url(payloadBase64Url, MAX_SIGNING_BYTES)
                val identity = nativeIdentity
                    ?: throw SkyNativeMlsRuntimeException("native_mls_device_identity_unavailable")
                signature = authRepository.signMlsPayload(
                    authSession.account.id,
                    identity.deviceId,
                    identity.handleId,
                    payload,
                )
                val encoded = encodeBase64Url(signature)
                runOnUiThread {
                    if (!closed.get()) {
                        webView.evaluateJavascript(
                            "window.SkyMlsEngine.onNativeSignResult(" +
                                JSONObject.quote(requestId) + "," +
                                JSONObject.quote(encoded) + ",null);",
                            null,
                        )
                    }
                }
            } catch (error: Exception) {
                val code = (error as? com.sky.messenger.nativeapp.auth.SkyNativeAuthException)?.code
                    ?: error.message?.takeIf { it.matches(ERROR_CODE_PATTERN) }
                    ?: "native_mls_signing_failed"
                runOnUiThread {
                    if (!closed.get()) {
                        webView.evaluateJavascript(
                            "window.SkyMlsEngine.onNativeSignResult(" +
                                JSONObject.quote(requestId) + ",null," +
                                JSONObject.quote(code) + ");",
                            null,
                        )
                    }
                }
            } finally {
                payload?.fill(0)
                signature?.fill(0)
            }
        }

        @JavascriptInterface
        fun onResult(requestId: String, responseJson: String) {
            if (!REQUEST_ID_PATTERN.matches(requestId) || responseJson.length > MAX_RUNTIME_RESPONSE_CHARS) return
            val continuation = pending.remove(requestId) ?: return
            try {
                val response = JSONObject(responseJson)
                if (response.optBoolean("ok", false)) {
                    continuation.resume(response.optJSONObject("result") ?: JSONObject())
                } else {
                    val code = response.optString("error")
                        .takeIf { it.matches(ERROR_CODE_PATTERN) }
                        ?: "native_mls_operation_failed"
                    continuation.resumeWithException(SkyNativeMlsRuntimeException(code))
                }
            } catch (_: Exception) {
                continuation.resumeWithException(SkyNativeMlsRuntimeException("native_mls_response_invalid"))
            }
        }
    }

    private fun findActivity(context: Context): Activity? {
        var current = context
        while (current is ContextWrapper) {
            if (current is Activity) return current
            val next = current.baseContext
            if (next === current) break
            current = next
        }
        return current as? Activity
    }

    private fun runOnUiThread(block: () -> Unit) {
        activity.runOnUiThread(block)
    }

    private fun decodeBase64Url(value: String, maxBytes: Int): ByteArray {
        require(value.isNotBlank() && value.length <= MAX_SIGNING_BASE64_CHARS &&
            value.matches(BASE64_URL_PATTERN)
        ) { "native_mls_signing_payload_invalid" }
        val bytes = try {
            java.util.Base64.getUrlDecoder().decode(value)
        } catch (_: IllegalArgumentException) {
            throw SkyNativeMlsRuntimeException("native_mls_signing_payload_invalid")
        }
        if (bytes.isEmpty() || bytes.size > maxBytes ||
            java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes) != value
        ) {
            bytes.fill(0)
            throw SkyNativeMlsRuntimeException("native_mls_signing_payload_invalid")
        }
        return bytes
    }

    private fun encodeBase64Url(bytes: ByteArray): String =
        java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    private companion object {
        const val API_HOST = "msg.cobaltinc.ru"
        const val API_ORIGIN = "https://msg.cobaltinc.ru"
        const val RUNTIME_PATH = "/__sky_mls_runtime__.html"
        const val RUNTIME_PAGE_URL = API_ORIGIN + RUNTIME_PATH
        const val JS_BRIDGE_NAME = "SkyNativeBridge"
        const val MLS_BUNDLE_ASSET = "mls-engine/sky-mls-engine.js"
        const val PAGE_LOAD_TIMEOUT_MS = 25_000L
        const val DISPATCH_TIMEOUT_MS = 45_000L
        const val MAX_SIGNING_BYTES = 64 * 1024
        const val MAX_SIGNING_BASE64_CHARS = 90 * 1024
        const val MAX_RUNTIME_RESPONSE_CHARS = 4 * 1024 * 1024
        val BASE64_URL_PATTERN = Regex("^[A-Za-z0-9_-]+$")
        val REQUEST_ID_PATTERN = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
        val ERROR_CODE_PATTERN = Regex("^[A-Za-z0-9_.:-]{1,120}$")
    }
}
