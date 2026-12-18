package com.sky.messenger.android

import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.RSAPublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.Locale
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

/**
 * Client-side envelope for SKY stories. Every asset uses a fresh AES-256-GCM key,
 * wrapped for the VDS with RSA-OAEP/SHA-256. The VDS validates and decrypts
 * the uploaded asset; HTTPS protects the returned viewer content in transit.
 */
internal object SkyCloudMediaCrypto {
    private const val AES_KEY_BYTES = 32
    private const val NONCE_BYTES = 12
    private const val TAG_BITS = 128
    private const val MAX_CONTENT_BYTES = 6 * 1024 * 1024
    private const val MAX_THUMBNAIL_BYTES = 256 * 1024
    private const val ALGORITHM = "RSA-OAEP-256+A256GCM"
    private val random = SecureRandom()
    private val uuidPattern = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
    private val publicIdPattern = Regex("^(1|[0-9]{9})$")

    fun encrypt(
        publicKeyBase64Url: String,
        expectedKeyId: String,
        storyId: String,
        authorPublicId: String,
        assetKind: String,
        payload: ByteArray,
    ): JSONObject {
        require(uuidPattern.matches(storyId)) { "story_id_invalid" }
        require(publicIdPattern.matches(authorPublicId)) { "story_author_invalid" }
        require(assetKind in setOf("content", "thumbnail", "caption")) { "story_asset_kind_invalid" }
        val limit = if (assetKind == "thumbnail") MAX_THUMBNAIL_BYTES else MAX_CONTENT_BYTES
        require(payload.isNotEmpty() && payload.size <= limit) { "story_asset_size_invalid" }
        require(expectedKeyId.matches(Regex("^[A-Za-z0-9_-]{16}$"))) { "story_key_id_invalid" }

        val encoded = decodeBase64Url(publicKeyBase64Url, "public_key")
        val keyBytes = ByteArray(AES_KEY_BYTES).also(random::nextBytes)
        val nonce = ByteArray(NONCE_BYTES).also(random::nextBytes)
        val aad = listOf(
            "SKY-CLOUD-MEDIA",
            "v1",
            storyId.lowercase(Locale.ROOT),
            authorPublicId,
            assetKind,
        ).joinToString("\n").toByteArray(StandardCharsets.UTF_8)
        var wrapped: ByteArray? = null
        var ciphertext: ByteArray? = null
        try {
            val publicKey = KeyFactory.getInstance("RSA")
                .generatePublic(X509EncodedKeySpec(encoded)) as? RSAPublicKey
                ?: throw IllegalArgumentException("story_public_key_invalid")
            require(publicKey.modulus.bitLength() == 3072) { "story_public_key_invalid" }
            val digest = MessageDigest.getInstance("SHA-256").digest(encoded)
            val actualKeyId = try {
                Base64.getUrlEncoder().withoutPadding().encodeToString(digest.copyOfRange(0, 12))
            } finally {
                digest.fill(0)
            }
            require(MessageDigest.isEqual(
                actualKeyId.toByteArray(StandardCharsets.US_ASCII),
                expectedKeyId.toByteArray(StandardCharsets.US_ASCII),
            )) { "story_public_key_mismatch" }

            val rsa = Cipher.getInstance("RSA/ECB/OAEPPadding")
            rsa.init(
                Cipher.ENCRYPT_MODE,
                publicKey,
                OAEPParameterSpec(
                    "SHA-256",
                    "MGF1",
                    MGF1ParameterSpec.SHA256,
                    PSource.PSpecified.DEFAULT,
                ),
            )
            wrapped = rsa.doFinal(keyBytes)
            require(wrapped.size == 384) { "story_wrapped_key_invalid" }

            val aes = Cipher.getInstance("AES/GCM/NoPadding")
            aes.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(TAG_BITS, nonce))
            aes.updateAAD(aad)
            ciphertext = aes.doFinal(payload)
            return JSONObject().apply {
                put("version", 1)
                put("algorithm", ALGORITHM)
                put("keyId", expectedKeyId)
                put("nonce", encodeBase64Url(nonce))
                put("wrappedKey", encodeBase64Url(wrapped!!))
                put("ciphertext", encodeBase64Url(ciphertext!!))
            }
        } finally {
            encoded.fill(0)
            keyBytes.fill(0)
            nonce.fill(0)
            aad.fill(0)
            wrapped?.fill(0)
            ciphertext?.fill(0)
        }
    }

    private fun decodeBase64Url(value: String, label: String): ByteArray {
        require(value.isNotEmpty() && value.length <= 2_000 &&
            value.matches(Regex("^[A-Za-z0-9_-]+$")) && value.length % 4 != 1) {
            label + "_invalid"
        }
        val decoded = try {
            Base64.getUrlDecoder().decode(value)
        } catch (_: IllegalArgumentException) {
            throw IllegalArgumentException(label + "_invalid")
        }
        val canonical = encodeBase64Url(decoded)
        if (canonical != value) {
            decoded.fill(0)
            throw IllegalArgumentException(label + "_noncanonical")
        }
        require(decoded.size in 300..1200) { label + "_invalid" }
        return decoded
    }

    private fun encodeBase64Url(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}
