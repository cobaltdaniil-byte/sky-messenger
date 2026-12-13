package com.sky.messenger.android

import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.util.Base64

/**
 * Isolated Capacitor bridge for the persistent Ed25519 device-signing key.
 * Only opaque handles, public keys, signatures and bounded messages cross
 * the WebView boundary. AndroidKeyStore aliases and private-key bytes stay native.
 */
@CapacitorPlugin(name = "SkyNativeMlsKey")
class SkyNativeMlsKeyPlugin : Plugin() {
    private val keyStore by lazy(LazyThreadSafetyMode.SYNCHRONIZED) {
        SkyDeviceSigningKeyStore()
    }

    /**
     * Read-only diagnostics used by POC 54 before any key operation.
     * This does not generate, export, replace or delete any key material.
     */
    @PluginMethod
    fun getDiagnostics(call: PluginCall) {
        runNative(call) {
            JSObject().apply {
                put("pluginName", "SkyNativeMlsKey")
                put("pluginClass", javaClass.name)
                put("applicationId", context.packageName)
                put("androidRelease", Build.VERSION.RELEASE ?: "unknown")
                put("androidSdkInt", Build.VERSION.SDK_INT)
                put("manufacturer", Build.MANUFACTURER ?: "unknown")
                put("model", Build.MODEL ?: "unknown")
                put("androidKeyStoreLoad", probe("AndroidKeyStore load") {
                    KeyStore.getInstance("AndroidKeyStore").apply { load(null, null) }
                    "provider check passed"
                })
                put("ecKeyPairGenerator", probe("EC KeyPairGenerator / AndroidKeyStore") {
                    KeyPairGenerator.getInstance("EC", "AndroidKeyStore").provider.name
                })
                put("ed25519Signature", probe("Ed25519 Signature") {
                    Signature.getInstance("Ed25519").provider.name
                })
                put("ecKeyFactory", probe("EC KeyFactory / AndroidKeyStore") {
                    KeyFactory.getInstance("EC", "AndroidKeyStore").provider.name
                })
                put("ed25519KeyFactory", probe("Ed25519 KeyFactory / AndroidKeyStore") {
                    KeyFactory.getInstance("Ed25519", "AndroidKeyStore").provider.name
                })
                put("pluginMethods", javaClass.methods
                    .filter { it.name in setOf("getDiagnostics", "generateKeyPair", "sign", "inspect", "delete") }
                    .map { it.name }
                    .distinct()
                    .sorted()
                    .joinToString(","))
            }
        }
    }

    /** Read-only hardware identity for the human-readable My devices screen. */
    @PluginMethod
    fun getDeviceInfo(call: PluginCall) {
        runNative(call) {
            JSObject().apply {
                put("manufacturer", Build.MANUFACTURER ?: "")
                put("model", Build.MODEL ?: "")
                put("androidRelease", Build.VERSION.RELEASE ?: "")
                put("isTablet", context.resources.configuration.smallestScreenWidthDp >= 600)
            }
        }
    }

    private fun probe(label: String, operation: () -> String): String {
        return try {
            label + ": OK (" + operation() + ")"
        } catch (error: Throwable) {
            label + ": FAILED\n" + error.javaClass.name + ": " +
                (error.message ?: "(no message)") + "\n" + error.stackTraceToString()
        }
    }

    @PluginMethod
    fun generateKeyPair(call: PluginCall) {
        runNative(call) {
            val scope = readScope(call)
            if (call.getString("purpose") != "device-signing") {
                throw NativeKeyStorePocException("native_key_purpose_unsupported")
            }

            val generated = keyStore.generate(scope)
            try {
                if (generated.publicKey.size != ED25519_PUBLIC_KEY_BYTES) {
                    throw NativeKeyStorePocException("native_key_public_key_length_invalid")
                }
                JSObject().apply {
                    put("handle", handleToJson(generated.handle))
                    put("publicKeyBase64Url", encodeBase64Url(generated.publicKey))
                    put("info", infoToJson(generated.info))
                }
            } catch (error: Exception) {
                runCatching { keyStore.delete(scope, generated.handle) }
                throw error
            } finally {
                generated.publicKey.fill(0)
            }
        }
    }

    @PluginMethod
    fun sign(call: PluginCall) {
        runNative(call) {
            val scope = readScope(call)
            val handle = readHandle(call)
            val encodedMessage = call.getString("messageBase64Url")
                ?: throw NativeKeyStorePocException("native_key_message_missing")
            val message = decodeBase64Url(encodedMessage, MAX_MESSAGE_BYTES)
            try {
                val signature = keyStore.sign(scope, handle, message)
                try {
                    if (signature.size != ED25519_SIGNATURE_BYTES) {
                        throw NativeKeyStorePocException("native_key_signature_length_invalid")
                    }
                    JSObject().apply {
                        put("signatureBase64Url", encodeBase64Url(signature))
                    }
                } finally {
                    signature.fill(0)
                }
            } finally {
                message.fill(0)
            }
        }
    }

    @PluginMethod
    fun inspect(call: PluginCall) {
        runNative(call) {
            infoToJson(keyStore.inspect(readScope(call), readHandle(call)))
        }
    }

    @PluginMethod
    fun delete(call: PluginCall) {
        runNative(call) {
            keyStore.delete(readScope(call), readHandle(call))
            JSObject().apply { put("ok", true) }
        }
    }

    private fun runNative(call: PluginCall, operation: () -> JSObject) {
        // Capacitor runs native work on its background task handler.
        execute {
            try {
                call.resolve(operation())
            } catch (error: Exception) {
                val nativeError = error as? NativeKeyStorePocException
                val code = nativeError?.code ?: "native_key_bridge_operation_failed"
                call.reject("Native Android Keystore operation failed", code, error)
            }
        }
    }

    private fun readScope(call: PluginCall): NativeDeviceKeyScope {
        val value = call.getObject("scope")
            ?: throw NativeKeyStorePocException("native_key_scope_missing")
        return NativeDeviceKeyScope(
            accountPublicId = value.optString("accountPublicId", ""),
            deviceId = value.optString("deviceId", ""),
        )
    }

    private fun readHandle(call: PluginCall): NativeDeviceSigningHandle {
        val value = call.getObject("handle")
            ?: throw NativeKeyStorePocException("native_key_handle_missing")
        return NativeDeviceSigningHandle(
            version = value.optInt("version", -1),
            algorithm = value.optString("algorithm", ""),
            purpose = value.optString("purpose", ""),
            handleId = value.optString("handleId", ""),
        )
    }

    private fun handleToJson(handle: NativeDeviceSigningHandle): JSObject {
        return JSObject().apply {
            put("version", handle.version)
            put("algorithm", handle.algorithm)
            put("purpose", handle.purpose)
            put("handleId", handle.handleId)
        }
    }

    private fun infoToJson(info: NativeDeviceKeyInfo): JSObject {
        return JSObject().apply {
            put("algorithm", info.algorithm)
            put("purpose", info.purpose)
            put("securityLevel", info.securityLevel)
            put("hardwareBacked", info.hardwareBacked)
        }
    }

    private fun decodeBase64Url(value: String, maxBytes: Int): ByteArray {
        if (value.isEmpty() || !BASE64_URL_PATTERN.matches(value) || value.length % 4 == 1) {
            throw NativeKeyStorePocException("native_key_base64url_invalid")
        }
        val decoded = try {
            Base64.getUrlDecoder().decode(value)
        } catch (error: IllegalArgumentException) {
            throw NativeKeyStorePocException("native_key_base64url_invalid", error)
        }
        if (decoded.size > maxBytes || encodeBase64Url(decoded) != value) {
            decoded.fill(0)
            throw NativeKeyStorePocException("native_key_base64url_noncanonical_or_too_large")
        }
        return decoded
    }

    private fun encodeBase64Url(value: ByteArray): String {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value)
    }

    companion object {
        private const val ED25519_PUBLIC_KEY_BYTES = 32
        private const val ED25519_SIGNATURE_BYTES = 64
        private const val MAX_MESSAGE_BYTES = 64 * 1024
        private val BASE64_URL_PATTERN = Regex("^[A-Za-z0-9_-]+$")
    }
}
