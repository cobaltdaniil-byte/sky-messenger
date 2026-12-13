package com.sky.messenger.android

import java.security.MessageDigest
import java.util.UUID

/**
 * Builds the exact signed-device request proof used by SKY's API.
 *
 * The wire payload is byte-for-byte compatible with src/device-identity.ts:
 * SKY-DEVICE-REQUEST-v1\naccountId\ndeviceId\nMETHOD\npath\ntimestamp\nnonce\nbodyDigest\nbinding
 */
class NativeDeviceRequestSigner(
    private val accountPublicId: String,
    private val deviceId: String,
    private val signer: NativeDeviceIdentitySigner,
    private val clockMillis: () -> Long = System::currentTimeMillis,
    private val nonceFactory: () -> String = { UUID.randomUUID().toString() },
) {
    init {
        require(ACCOUNT_PATTERN.matches(accountPublicId)) { "Invalid account public ID" }
        require(DEVICE_ID_PATTERN.matches(deviceId)) { "Invalid device ID" }
    }

    /**
     * Signs a request without exposing private key bytes.
     *
     * [body] must be the exact byte sequence sent over the network. For an empty
     * body, pass an empty array. Callers must not mutate it during this method.
     */
    fun createHeaders(
        method: String,
        path: String,
        body: ByteArray,
        requestBinding: String = "",
    ): Map<String, String> {
        require(method.isNotBlank() && method.none { it == '\\n' || it == '\\r' }) {
            "Invalid HTTP method"
        }
        require(path.startsWith("/") && path.none { it == '\\n' || it == '\\r' }) {
            "Invalid API path"
        }
        require(requestBinding.none { it == '\\n' || it == '\\r' }) {
            "Invalid request binding"
        }

        val timestamp = clockMillis().also {
            require(it > 0L) { "Invalid request timestamp" }
        }.toString()
        val nonce = nonceFactory().also {
            require(NONCE_PATTERN.matches(it)) { "Invalid request nonce" }
        }
        val bodyDigest = sha256Base64Url(body)
        val payload = listOf(
            "SKY-DEVICE-REQUEST-v1",
            accountPublicId,
            deviceId,
            method.uppercase(java.util.Locale.ROOT),
            path,
            timestamp,
            nonce,
            bodyDigest,
            requestBinding,
        ).joinToString("\n").toByteArray(Charsets.UTF_8)

        val signature = try {
            signer.sign(payload)
        } finally {
            payload.fill(0)
        }
        try {
            require(signature.size == 64) { "Invalid Ed25519 signature length" }
            return mapOf(
                "X-SKY-Device-ID" to deviceId,
                "X-SKY-Device-Timestamp" to timestamp,
                "X-SKY-Device-Nonce" to nonce,
                "X-SKY-Device-Signature" to NativeBase64Url.encode(signature),
            )
        } finally {
            signature.fill(0)
        }
    }

    private fun sha256Base64Url(value: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(value)
        return try {
            NativeBase64Url.encode(digest)
        } finally {
            digest.fill(0)
        }
    }

    private companion object {
        val ACCOUNT_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val DEVICE_ID_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )
        val NONCE_PATTERN = UUID_PATTERN
        val UUID_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )
    }
}
