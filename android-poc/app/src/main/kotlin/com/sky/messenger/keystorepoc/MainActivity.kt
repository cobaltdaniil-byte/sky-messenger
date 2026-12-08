package com.sky.messenger.keystorepoc

import android.app.Activity
import android.os.Bundle
import android.util.Base64
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Manual physical-device harness for the isolated AndroidKeyStore POC.
 *
 * It stores only the exact 39-byte SKYKH opaque handle and public key in test-only
 * SharedPreferences so a tester can close/reopen the app and check alias
 * persistence. No Worker, network, product database or private-key export.
 */
class MainActivity : Activity() {
    private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    private val scope = NativeDeviceKeyScope(
        accountPublicId = "123456789",
        deviceId = "123e4567-e89b-42d3-a456-426614174000",
    )
    private val keyStore = SkyDeviceSigningKeyStore()
    private val preferences by lazy {
        getSharedPreferences("sky-keystore-poc", MODE_PRIVATE)
    }

    private lateinit var output: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 32, 32, 32)
        }

        content.addView(TextView(this).apply {
            text = "SKY AndroidKeyStore POC\nEd25519 device identity"
            textSize = 21f
        })

        output = TextView(this).apply {
            text = "Generate a test identity, close the app completely, reopen it, then use Restore."
            textSize = 15f
            setPadding(0, 24, 0, 24)
        }
        content.addView(output)

        content.addView(actionButton("1. Generate test identity") {
            val generated = keyStore.generate(scope)
            val encodedHandle = NativeMlsKeyHandleCodec.encode(generated.handle)
            check(encodedHandle.size == NativeMlsKeyHandleCodec.ENCODED_HANDLE_BYTES)
            val decodedHandle = NativeMlsKeyHandleCodec.decode(encodedHandle)
            check(decodedHandle == generated.handle) { "Native handle codec does not round-trip" }
            preferences.edit()
                .putString("encoded_handle", encodeBase64Url(encodedHandle))
                .putString("public_key", encodeBase64Url(generated.publicKey))
                .apply()
            encodedHandle.fill(0)

            val proof = runRegistrationProof(generated.handle)
            formatResult(
                handle = generated.handle,
                info = generated.info,
                proof = proof,
                action = "new key generated and reloaded by alias",
            )
        })

        content.addView(actionButton("2. Restore saved identity and sign") {
            val handle = readSavedHandle()
            val expectedPublicKey = readSavedPublicKey()
            val restoredPublicKey = keyStore.publicKey(scope, handle)
            val samePublicKey = expectedPublicKey.contentEquals(restoredPublicKey)
            expectedPublicKey.fill(0)
            restoredPublicKey.fill(0)
            check(samePublicKey) { "Restored key does not match the saved public identity" }

            val wrongScopeRejected = runCatching {
                keyStore.inspect(scope.copy(accountPublicId = "987654321"), handle)
            }.isFailure
            check(wrongScopeRejected) { "A key handle was accepted under another account scope" }

            val proof = runRegistrationProof(handle)
            val info = keyStore.inspect(scope, handle)
            formatResult(
                handle = handle,
                info = info,
                proof = proof + "\nWrong account scope rejected: YES",
                action = "existing key restored after process restart",
            )
        })

        content.addView(actionButton("3. Delete saved test identity") {
            val handle = readSavedHandle()
            keyStore.delete(scope, handle)
            preferences.edit().clear().apply()
            val missingHandleRejected = runCatching {
                keyStore.inspect(scope, handle)
            }.isFailure
            check(missingHandleRejected) { "Deleted handle was still usable" }
            "Result: SUCCESS\nExact scoped alias deleted.\nMissing handle fails closed: YES"
        })

        setContentView(ScrollView(this).apply { addView(content) })
    }

    private fun runRegistrationProof(handle: NativeDeviceSigningHandle): String {
        val publicKey = keyStore.publicKey(scope, handle)
        val publicKeyText = encodeBase64Url(publicKey)
        val challengeBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val challenge = encodeBase64Url(challengeBytes)
        val payload = listOf(
            "SKY-DEVICE-REGISTRATION-v1",
            scope.accountPublicId,
            scope.deviceId,
            publicKeyText,
            challenge,
        ).joinToString("\n").toByteArray(Charsets.UTF_8)

        val signature = keyStore.sign(scope, handle, payload)
        val verified = keyStore.verify(scope, handle, payload, signature)

        challengeBytes.fill(0)
        payload.fill(0)
        signature.fill(0)
        publicKey.fill(0)
        check(verified) { "The native signature did not verify for the Worker registration payload" }

        return "Worker registration payload signature verified: YES"
    }

    private fun readSavedHandle(): NativeDeviceSigningHandle {
        val encoded = preferences.getString("encoded_handle", null)
            ?: throw NativeKeyStorePocException("native_test_handle_not_saved")
        val bytes = try {
            Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        } catch (error: IllegalArgumentException) {
            throw NativeKeyStorePocException("native_test_handle_encoding_invalid", error)
        }
        return try {
            NativeMlsKeyHandleCodec.decode(bytes)
        } finally {
            bytes.fill(0)
        }
    }

    private fun readSavedPublicKey(): ByteArray {
        val encoded = preferences.getString("public_key", null)
            ?: throw NativeKeyStorePocException("native_test_public_key_not_saved")
        return try {
            Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        } catch (error: IllegalArgumentException) {
            throw NativeKeyStorePocException("native_test_public_key_invalid", error)
        }
    }

    private fun formatResult(
        handle: NativeDeviceSigningHandle,
        info: NativeDeviceKeyInfo,
        proof: String,
        action: String,
    ): String {
        return buildString {
            appendLine("Result: SUCCESS")
            appendLine("Action: $action")
            appendLine("Handle prefix: ${handle.handleId.take(8)}…")
            appendLine(proof)
            appendLine("Security level: ${info.securityLevel}")
            appendLine("Hardware-backed: ${info.hardwareBacked}")
            if (!info.hardwareBacked) {
                appendLine("Protection note: this device reports software or unknown backing.")
            }
            append("Private-key bytes exported: NO")
        }
    }

    private fun actionButton(label: String, action: () -> String): Button {
        val button = Button(this).apply { text = label }
        button.setOnClickListener {
            button.isEnabled = false
            output.text = "Running…"
            worker.execute {
                val result = runCatching(action).fold(
                    onSuccess = { it },
                    onFailure = { error ->
                        val code = (error as? NativeKeyStorePocException)?.code
                            ?: error.javaClass.simpleName
                        val causeDetails = generateSequence(error as Throwable?) { it.cause }
                            .take(4)
                            .map { cause ->
                                val message = cause.message
                                    ?.replace(Regex("[\\\\r\\\\n]+"), " ")
                                    ?.take(180)
                                if (message.isNullOrBlank()) cause.javaClass.simpleName
                                else "${cause.javaClass.simpleName}: $message"
                            }
                            .joinToString("\\nCaused by: ")
                        "Result: FAILED\\nCode: $code\\nDetails: $causeDetails\\n" +
                            "No software-key fallback was attempted."
                    },
                )
                runOnUiThread {
                    output.text = result
                    button.isEnabled = true
                }
            }
        }
        return button
    }

    private fun encodeBase64Url(bytes: ByteArray): String {
        return Base64.encodeToString(
            bytes,
            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
        )
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
