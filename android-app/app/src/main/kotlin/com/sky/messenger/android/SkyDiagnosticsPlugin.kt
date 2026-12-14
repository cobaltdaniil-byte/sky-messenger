package com.sky.messenger.android

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.os.Build
import android.os.SystemClock
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/**
 * Private, persistent Android diagnostic journal. It is intentionally independent
 * of MLS, WebView storage, and network availability.
 *
 * Only structured, already-redacted metadata is accepted from JavaScript.
 * Request bodies, headers, message plaintext, and cryptographic material are
 * never accepted by this bridge.
 */
@CapacitorPlugin(name = "SkyDiagnostics")
class SkyDiagnosticsPlugin : Plugin() {
    private val lock = Any()
    private val maxFileBytes = 2 * 1024 * 1024
    private val maxEventBytes = 16 * 1024
    private val eventSequence = AtomicLong(System.currentTimeMillis() * 1000L)
    private val logFile: File by lazy {
        File(File(context.filesDir, "sky-diagnostics").apply { mkdirs() }, "events.jsonl")
    }
    private val backupFile: File by lazy { File(logFile.parentFile, "events.previous.jsonl") }

    @PluginMethod
    fun logEvent(call: PluginCall) {
        val category = call.getString("category")?.take(64)
        val event = call.getString("event")?.take(96)
        if (category.isNullOrBlank() || event.isNullOrBlank()) {
            call.reject("Diagnostic category and event are required", "diagnostic_event_invalid")
            return
        }
        execute {
            try {
                val metadata = call.getObject("metadata") ?: JSObject()
                val eventObject = JSONObject().apply {
                    put("schema", 1)
                    put("sequence", eventSequence.incrementAndGet())
                    put("sequenceTime", System.currentTimeMillis())
                    put("elapsedRealtimeMs", SystemClock.elapsedRealtime())
                    put("severity", call.getString("severity")?.take(16) ?: "info")
                    put("category", category)
                    put("event", event)
                    put("correlationId", call.getString("correlationId")?.take(80) ?: JSONObject.NULL)
                    put("metadata", sanitizeMetadata(metadata))
                }
                val line = eventObject.toString() + "\n"
                val bytes = line.toByteArray(StandardCharsets.UTF_8)
                if (bytes.size > maxEventBytes) {
                    call.reject("Diagnostic event exceeds the size limit", "diagnostic_event_too_large")
                    return@execute
                }
                synchronized(lock) {
                    rotateIfNeeded(bytes.size)
                    FileOutputStream(logFile, true).use { it.write(bytes); it.fd.sync() }
                }
                call.resolve(JSObject().apply { put("stored", true) })
            } catch (error: Exception) {
                call.reject("Could not persist Android diagnostic event", "diagnostic_persist_failed", error)
            }
        }
    }

    @PluginMethod
    fun getReport(call: PluginCall) {
        execute {
            try {
                val lines = synchronized(lock) {
                    val result = mutableListOf<String>()
                    if (backupFile.exists()) result.addAll(backupFile.readLines(StandardCharsets.UTF_8))
                    if (logFile.exists()) result.addAll(logFile.readLines(StandardCharsets.UTF_8))
                    result
                }
                val eventArray = JSArray()
                lines.filter { it.isNotBlank() }.forEach { line ->
                    runCatching { JSONObject(line) }.getOrNull()?.let { eventArray.put(it) }
                }
                val report = JSObject().apply {
                    put("schema", "sky.android.diagnostics.v1")
                    put("generatedAt", System.currentTimeMillis())
                    put("device", deviceInfo())
                    put("eventCount", eventArray.length())
                    put("events", eventArray)
                    put("logTruncated", backupFile.exists())
                }
                call.resolve(report)
            } catch (error: Exception) {
                call.reject("Could not read Android diagnostic report", "diagnostic_read_failed", error)
            }
        }
    }

    @PluginMethod
    fun exportReport(call: PluginCall) {
        execute {
            try {
                val lines = synchronized(lock) {
                    buildList {
                        if (backupFile.exists()) addAll(backupFile.readLines(StandardCharsets.UTF_8))
                        if (logFile.exists()) addAll(logFile.readLines(StandardCharsets.UTF_8))
                    }
                }
                val eventArray = JSArray()
                lines.filter { it.isNotBlank() }.forEach { line ->
                    runCatching { JSONObject(line) }.getOrNull()?.let { eventArray.put(it) }
                }
                val report = JSObject().apply {
                    put("schema", "sky.android.diagnostics.v1")
                    put("generatedAt", System.currentTimeMillis())
                    put("device", deviceInfo())
                    put("eventCount", eventArray.length())
                    put("events", eventArray)
                    put("logTruncated", backupFile.exists())
                }
                val exportFile = File(context.cacheDir, "sky-android-diagnostics.json")
                exportFile.writeText(report.toString(2), StandardCharsets.UTF_8)
                val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", exportFile)
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = "application/json"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    clipData = ClipData.newUri(context.contentResolver, "SKY Android diagnostics", uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.runOnUiThread {
                    activity.startActivity(Intent.createChooser(send, "Сохранить диагностический отчёт SKY"))
                }
                call.resolve(JSObject().apply { put("exported", true); put("eventCount", eventArray.length()) })
            } catch (error: Exception) {
                call.reject("Could not export Android diagnostic report", "diagnostic_export_failed", error)
            }
        }
    }
    @PluginMethod
    fun clearReport(call: PluginCall) {
        execute {
            try {
                synchronized(lock) {
                    logFile.delete()
                    backupFile.delete()
                }
                call.resolve(JSObject().apply { put("cleared", true) })
            } catch (error: Exception) {
                call.reject("Could not clear Android diagnostic report", "diagnostic_clear_failed", error)
            }
        }
    }

    private fun rotateIfNeeded(incomingBytes: Int) {
        if (!logFile.exists() || logFile.length() + incomingBytes <= maxFileBytes) return
        backupFile.delete()
        if (!logFile.renameTo(backupFile)) {
            // Keep the journal writable if a rename is temporarily unavailable.
            val tail = logFile.readLines(StandardCharsets.UTF_8).takeLast(500)
            logFile.writeText(tail.joinToString(separator = "\n", postfix = if (tail.isEmpty()) "" else "\n"))
        }
    }

    private fun redactDiagnosticText(value: String): String {
        return value
            .replace(Regex("""Bearer\\s+\\S+""", RegexOption.IGNORE_CASE), "Bearer [REDACTED]")
            .replace(
                Regex("""(authorization|cookie|set-cookie|token|password|secret|pin|recovery|private.?key)\\s*[:=]\\s*[^,\\s;]+""", RegexOption.IGNORE_CASE),
                "$1=[REDACTED]"
            )
            .replace(Regex("""\\b[A-Za-z0-9_-]{80,}\\b"""), "[REDACTED_LONG_VALUE]")
            .replace(Regex("""\\b\\+?[0-9][0-9 ()-]{8,}[0-9]\\b"""), "[REDACTED_PHONE]")
    }

    private fun sanitizeMetadata(input: JSObject): JSONObject {
        val safe = JSONObject()
        val allowed = setOf(
            "operation", "conversationKind", "conversationId", "httpMethod", "path",
            "httpStatus", "durationMs", "errorName", "errorCode", "errorMessage",
            "stack", "attempt", "count", "processed", "decrypted", "acknowledged",
            "deliveredPackets", "runtimeReady", "invitationStage", "welcomeState",
            "groupStatePresent", "epoch", "deviceCount", "network", "online",
            "platform", "appVersion", "versionCode", "androidSdk", "webView",
            "requestId", "deliveryIdHash", "packageIdHash", "retryable", "source"
        )
        for (key in allowed) {
            val value = input.opt(key) ?: continue
            if (value is JSONObject || value is org.json.JSONArray) continue
            if (value is Number || value is Boolean) {
                safe.put(key, value)
            } else {
                safe.put(key, redactDiagnosticText(value.toString()).take(2048))
            }
        }
        return safe
    }

    private fun deviceInfo(): JSObject {
        val packageInfo = if (Build.VERSION.SDK_INT >= 33) {
            context.packageManager.getPackageInfo(context.packageName, android.content.pm.PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0)
        }
        @Suppress("DEPRECATION")
        val versionCode = if (Build.VERSION.SDK_INT >= 28) packageInfo.longVersionCode else packageInfo.versionCode.toLong()
        val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = connectivity.activeNetwork
        val capabilities = network?.let { connectivity.getNetworkCapabilities(it) }
        return JSObject().apply {
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("androidRelease", Build.VERSION.RELEASE)
            put("androidSdk", Build.VERSION.SDK_INT)
            put("packageName", context.packageName)
            put("appVersion", packageInfo.versionName ?: "unknown")
            put("versionCode", versionCode)
            put("network", when {
                capabilities == null -> "offline"
                capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                else -> "other"
            })
            put("online", capabilities != null)
            put("installInstance", UUID.nameUUIDFromBytes(context.filesDir.absolutePath.toByteArray()).toString())
        }
    }
}
