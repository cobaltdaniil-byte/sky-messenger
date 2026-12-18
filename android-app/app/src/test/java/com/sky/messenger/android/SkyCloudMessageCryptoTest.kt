package com.sky.messenger.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.spec.MGF1ParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

class SkyCloudMessageCryptoTest {
    private val conversationId = "523e4567-e89b-42d3-a456-426614174104"
    private val clientMessageId = "cloud-message-client-id-0001"
    private val senderPublicId = "123456789"

    private fun serverKeyPair(): KeyPair =
        KeyPairGenerator.getInstance("RSA").apply { initialize(3072) }.generateKeyPair()

    private fun publicKeyBase64Url(pair: KeyPair): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(pair.public.encoded)

    private fun decryptLikeVds(
        privateKey: java.security.PrivateKey,
        envelope: JSONObject,
        conversation: String = conversationId,
        clientId: String = clientMessageId,
        senderId: String = senderPublicId,
    ): String {
        val wrappedKey = Base64.getUrlDecoder().decode(envelope.getString("wrappedKey"))
        val nonce = Base64.getUrlDecoder().decode(envelope.getString("nonce"))
        val ciphertext = Base64.getUrlDecoder().decode(envelope.getString("ciphertext"))
        val aad = listOf(
            "SKY-CLOUD-MESSAGE",
            "v1",
            conversation.lowercase(),
            clientId,
            senderId,
        ).joinToString("\n").toByteArray(StandardCharsets.UTF_8)
        val dataKey = try {
            val rsa = Cipher.getInstance("RSA/ECB/OAEPPadding")
            rsa.init(
                Cipher.DECRYPT_MODE,
                privateKey,
                OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT),
            )
            rsa.doFinal(wrappedKey)
        } finally {
            wrappedKey.fill(0)
        }
        try {
            val aes = Cipher.getInstance("AES/GCM/NoPadding")
            aes.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(dataKey, "AES"),
                GCMParameterSpec(128, nonce),
            )
            aes.updateAAD(aad)
            val plaintext = aes.doFinal(ciphertext)
            try {
                return JSONObject(String(plaintext, StandardCharsets.UTF_8)).getString("text")
            } finally {
                plaintext.fill(0)
            }
        } finally {
            dataKey.fill(0)
            nonce.fill(0)
            ciphertext.fill(0)
            aad.fill(0)
        }
    }

    @Test
    fun createsServerCompatibleRsaOaepAndAesGcmEnvelope() {
        val pair = serverKeyPair()
        val publicKey = publicKeyBase64Url(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        val envelope = SkyCloudMessageCrypto.encrypt(
            publicKey, keyId, conversationId, clientMessageId, senderPublicId,
            "Привет! Проверка облачной переписки.",
        )

        assertEquals(1, envelope.getInt("version"))
        assertEquals("RSA-OAEP-256+A256GCM", envelope.getString("algorithm"))
        assertEquals(keyId, envelope.getString("keyId"))
        assertEquals(16, envelope.getString("nonce").length)
        assertEquals(512, envelope.getString("wrappedKey").length)
        assertTrue(envelope.getString("ciphertext").length in 22..100_000)
        assertEquals(
            "Привет! Проверка облачной переписки.",
            decryptLikeVds(pair.private, envelope),
        )
    }

    @Test
    fun authenticationDataBindsEnvelopeToConversationMessageAndSender() {
        val pair = serverKeyPair()
        val publicKey = publicKeyBase64Url(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        val envelope = SkyCloudMessageCrypto.encrypt(
            publicKey, keyId, conversationId, clientMessageId, senderPublicId, "Bound message",
        )
        assertThrows(Exception::class.java) {
            decryptLikeVds(pair.private, envelope, conversation = "623e4567-e89b-42d3-a456-426614174006")
        }
        assertThrows(Exception::class.java) {
            decryptLikeVds(pair.private, envelope, clientId = "cloud-message-client-id-0002")
        }
        assertThrows(Exception::class.java) {
            decryptLikeVds(pair.private, envelope, senderId = "987654321")
        }
    }

    @Test
    fun rejectsWrongKeyIdInvalidIdsAndOutOfRangeText() {
        val pair = serverKeyPair()
        val publicKey = publicKeyBase64Url(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMessageCrypto.encrypt(
                publicKey, "AAAAAAAAAAAAAAAA", conversationId, clientMessageId, senderPublicId, "Message",
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMessageCrypto.encrypt(
                publicKey, keyId, "bad-conversation", clientMessageId, senderPublicId, "Message",
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMessageCrypto.encrypt(
                publicKey, keyId, conversationId, clientMessageId, senderPublicId, "   ",
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMessageCrypto.encrypt(
                publicKey, keyId, conversationId, clientMessageId, senderPublicId, "x".repeat(450_001),
            )
        }
    }

    @Test
    fun supportsThreeMinuteVoicePayloadSize() {
        val pair = serverKeyPair()
        val publicKey = publicKeyBase64Url(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        val voicePayload = "SKYVOICE2|180000|" + "A".repeat(436_908)
        val envelope = SkyCloudMessageCrypto.encrypt(
            publicKey, keyId, conversationId, clientMessageId, senderPublicId, voicePayload,
        )
        assertTrue(envelope.getString("ciphertext").length <= 600_000)
        assertEquals(voicePayload, decryptLikeVds(pair.private, envelope))
    }

    @Test
    fun supportsTheMaximumMessageLengthAndUnicodeExpansion() {
        val pair = serverKeyPair()
        val publicKey = publicKeyBase64Url(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        val text = "あ".repeat(12_000)
        val envelope = SkyCloudMessageCrypto.encrypt(
            publicKey, keyId, conversationId, clientMessageId, senderPublicId, text,
        )
        assertTrue(envelope.getString("ciphertext").length > 24_000)
        assertEquals(text, decryptLikeVds(pair.private, envelope))
    }
}
