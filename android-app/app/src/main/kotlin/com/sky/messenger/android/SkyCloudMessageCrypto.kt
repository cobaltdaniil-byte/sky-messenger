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
 * Telegram-style cloud-chat envelope used by the existing SKY VDS endpoint.
 *
 * The Android client encrypts each message with a fresh AES-256-GCM key and
 * wraps that key for the VDS using RSA-OAEP/SHA-256 (including MGF1/SHA-256).
 * This is transport/storage encryption, not end-to-end encryption: the VDS
 * owns the corresponding private key and can decrypt messages for sync.
 *
 * All algorithms come from the Android/JCA platform providers. No private
 * server key, database credential, account master key or device signing key
 * is included in the envelope or exported from Android Keystore.
 */
internal object SkyCloudMessageCrypto {
    const val VERSION = 1
    const val ALGORITHM = "RSA-OAEP-256+A256GCM"
    const val MAX_MESSAGE_LENGTH = 450_000
    private const val AES_KEY_BYTES = 32
    private const val GCM_NONCE_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private const val RSA_MODULUS_BITS = 3072
    private const val MAX_CIPHERTEXT_BASE64_LENGTH = 600_000
    private val secureRandom = SecureRandom()

    private val uuidPattern = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
    )
    private val messageIdPattern = Regex("^[A-Za-z0-9_-]{16,80}$")
    private val publicIdPattern = Regex("^(1|[0-9]{9})$")

    fun keyId(publicKeyBase64Url: String): String {
        val publicKeyBytes = decodeCanonicalBase64Url(publicKeyBase64Url, "public_key")
        try {
            val publicKey = decodeRsaPublicKey(publicKeyBytes)
            require(publicKey.modulus.bitLength() == RSA_MODULUS_BITS) {
                "cloud_message_rsa_key_size_invalid"
            }
            val digest = MessageDigest.getInstance("SHA-256").digest(publicKeyBytes)
            try {
                return encodeBase64Url(digest.copyOfRange(0, 12))
            } finally {
                digest.fill(0)
            }
        } finally {
            publicKeyBytes.fill(0)
        }
    }

    /**
     * Returns only the versioned opaque envelope expected by POST /messages.
     * The caller must send this object as { clientMessageId, envelope }.
     */
    fun encrypt(
        publicKeyBase64Url: String,
        expectedKeyId: String,
        conversationId: String,
        clientMessageId: String,
        senderPublicId: String,
        messageText: String,
    ): JSONObject {
        validateContext(conversationId, clientMessageId, senderPublicId)
        require(messageText.isNotBlank() && messageText.length <= MAX_MESSAGE_LENGTH) {
            "cloud_message_text_invalid"
        }
        require(expectedKeyId.matches(Regex("^[A-Za-z0-9_-]{16}$"))) {
            "cloud_message_key_id_invalid"
        }

        val publicKeyBytes = decodeCanonicalBase64Url(publicKeyBase64Url, "public_key")
        val dataKey = ByteArray(AES_KEY_BYTES).also(secureRandom::nextBytes)
        val nonce = ByteArray(GCM_NONCE_BYTES).also(secureRandom::nextBytes)
        val aad = associatedData(conversationId, clientMessageId, senderPublicId)
        val plaintext = JSONObject().put("text", messageText)
            .toString().toByteArray(StandardCharsets.UTF_8)
        var wrappedKey: ByteArray? = null
        var ciphertext: ByteArray? = null
        try {
            val publicKey = decodeRsaPublicKey(publicKeyBytes)
            require(publicKey.modulus.bitLength() == RSA_MODULUS_BITS) {
                "cloud_message_rsa_key_size_invalid"
            }
            val actualKeyId = keyIdFromPublicKeyBytes(publicKeyBytes)
            require(MessageDigest.isEqual(
                actualKeyId.toByteArray(StandardCharsets.US_ASCII),
                expectedKeyId.toByteArray(StandardCharsets.US_ASCII),
            )) { "cloud_message_public_key_id_mismatch" }

            val oaep = OAEPParameterSpec(
                "SHA-256",
                "MGF1",
                MGF1ParameterSpec.SHA256,
                PSource.PSpecified.DEFAULT,
            )
            val rsa = Cipher.getInstance("RSA/ECB/OAEPPadding")
            rsa.init(Cipher.ENCRYPT_MODE, publicKey, oaep)
            wrappedKey = rsa.doFinal(dataKey)
            require(wrappedKey.size == 384) { "cloud_message_wrapped_key_invalid" }

            val aes = Cipher.getInstance("AES/GCM/NoPadding")
            aes.init(
                Cipher.ENCRYPT_MODE,
                SecretKeySpec(dataKey, "AES"),
                GCMParameterSpec(GCM_TAG_BITS, nonce),
            )
            aes.updateAAD(aad)
            ciphertext = aes.doFinal(plaintext)
            val wrappedKeyEncoded = encodeBase64Url(wrappedKey)
            val ciphertextEncoded = encodeBase64Url(ciphertext)
            require(wrappedKeyEncoded.length in 500..600) {
                "cloud_message_wrapped_key_invalid"
            }
            require(ciphertextEncoded.length in 22..MAX_CIPHERTEXT_BASE64_LENGTH) {
                "cloud_message_ciphertext_invalid"
            }

            return JSONObject().apply {
                put("version", VERSION)
                put("algorithm", ALGORITHM)
                put("keyId", expectedKeyId)
                put("nonce", encodeBase64Url(nonce))
                put("wrappedKey", wrappedKeyEncoded)
                put("ciphertext", ciphertextEncoded)
            }
        } finally {
            publicKeyBytes.fill(0)
            dataKey.fill(0)
            nonce.fill(0)
            aad.fill(0)
            plaintext.fill(0)
            wrappedKey?.fill(0)
            ciphertext?.fill(0)
        }
    }

    private fun decodeRsaPublicKey(encoded: ByteArray): RSAPublicKey {
        require(encoded.size in 300..1200) { "cloud_message_public_key_invalid" }
        val key = KeyFactory.getInstance("RSA")
            .generatePublic(X509EncodedKeySpec(encoded))
        return key as? RSAPublicKey
            ?: throw IllegalArgumentException("cloud_message_public_key_invalid")
    }

    private fun keyIdFromPublicKeyBytes(publicKeyBytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(publicKeyBytes)
        return try {
            encodeBase64Url(digest.copyOfRange(0, 12))
        } finally {
            digest.fill(0)
        }
    }

    private fun validateContext(
        conversationId: String,
        clientMessageId: String,
        senderPublicId: String,
    ) {
        require(uuidPattern.matches(conversationId)) { "cloud_message_conversation_id_invalid" }
        require(messageIdPattern.matches(clientMessageId)) { "cloud_message_client_id_invalid" }
        require(publicIdPattern.matches(senderPublicId)) { "cloud_message_sender_id_invalid" }
    }

    private fun associatedData(
        conversationId: String,
        clientMessageId: String,
        senderPublicId: String,
    ): ByteArray = listOf(
        "SKY-CLOUD-MESSAGE",
        "v1",
        conversationId.lowercase(Locale.ROOT),
        clientMessageId,
        senderPublicId,
    ).joinToString("\n").toByteArray(StandardCharsets.UTF_8)

    private fun decodeCanonicalBase64Url(value: String, field: String): ByteArray {
        require(value.isNotEmpty() && value.length <= 2_000) { field + "_invalid" }
        require(value.matches(Regex("^[A-Za-z0-9_-]+$")) && value.length % 4 != 1) {
            field + "_invalid"
        }
        val decoded = try {
            Base64.getUrlDecoder().decode(value)
        } catch (_: IllegalArgumentException) {
            throw IllegalArgumentException(field + "_invalid")
        }
        val canonical = encodeBase64Url(decoded)
        if (canonical != value) {
            decoded.fill(0)
            throw IllegalArgumentException(field + "_noncanonical")
        }
        return decoded
    }

    private fun encodeBase64Url(value: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(value)
}
