package com.sky.messenger.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.spec.MGF1ParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

class SkyCloudMediaCryptoTest {
    private val storyId = "623e4567-e89b-42d3-a456-426614174006"
    private val authorPublicId = "123456789"

    private fun serverKeyPair(): KeyPair =
        KeyPairGenerator.getInstance("RSA").apply { initialize(3072) }.generateKeyPair()

    private fun encodePublicKey(pair: KeyPair): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(pair.public.encoded)

    private fun decryptLikeVds(
        privateKey: java.security.PrivateKey,
        envelope: JSONObject,
        story: String = storyId,
        author: String = authorPublicId,
        assetKind: String = "content",
    ): ByteArray {
        val wrappedKey = Base64.getUrlDecoder().decode(envelope.getString("wrappedKey"))
        val nonce = Base64.getUrlDecoder().decode(envelope.getString("nonce"))
        val ciphertext = Base64.getUrlDecoder().decode(envelope.getString("ciphertext"))
        val aad = listOf(
            "SKY-CLOUD-MEDIA",
            "v1",
            story.lowercase(),
            author,
            assetKind,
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
            aes.init(Cipher.DECRYPT_MODE, SecretKeySpec(dataKey, "AES"), GCMParameterSpec(128, nonce))
            aes.updateAAD(aad)
            return aes.doFinal(ciphertext)
        } finally {
            dataKey.fill(0)
            nonce.fill(0)
            ciphertext.fill(0)
            aad.fill(0)
        }
    }

    @Test
    fun createsEnvelopeCompatibleWithVdsMediaDecoder() {
        val pair = serverKeyPair()
        val publicKey = encodePublicKey(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        val content = "История SKY — проверка фото и текста 📸".toByteArray(StandardCharsets.UTF_8)
        val envelope = SkyCloudMediaCrypto.encrypt(
            publicKey, keyId, storyId, authorPublicId, "content", content,
        )

        assertEquals(1, envelope.getInt("version"))
        assertEquals("RSA-OAEP-256+A256GCM", envelope.getString("algorithm"))
        assertEquals(keyId, envelope.getString("keyId"))
        assertEquals(16, envelope.getString("nonce").length)
        assertEquals(512, envelope.getString("wrappedKey").length)
        assertTrue(envelope.getString("ciphertext").length >= 22)
        val decrypted = decryptLikeVds(pair.private, envelope)
        try {
            assertEquals(String(content, StandardCharsets.UTF_8), String(decrypted, StandardCharsets.UTF_8))
        } finally {
            decrypted.fill(0)
            content.fill(0)
        }
    }

    @Test
    fun authenticatedDataBindsStoryAuthorAndAssetKind() {
        val pair = serverKeyPair()
        val publicKey = encodePublicKey(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        val envelope = SkyCloudMediaCrypto.encrypt(
            publicKey, keyId, storyId, authorPublicId, "thumbnail", byteArrayOf(1, 2, 3, 4),
        )
        assertThrows(Exception::class.java) {
            decryptLikeVds(pair.private, envelope, story = "723e4567-e89b-42d3-a456-426614174007")
        }
        assertThrows(Exception::class.java) {
            decryptLikeVds(pair.private, envelope, author = "987654321")
        }
        assertThrows(Exception::class.java) {
            decryptLikeVds(pair.private, envelope, assetKind = "content")
        }
    }

    @Test
    fun rejectsInvalidStoryContextAndOversizedThumbnail() {
        val pair = serverKeyPair()
        val publicKey = encodePublicKey(pair)
        val keyId = SkyCloudMessageCrypto.keyId(publicKey)
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMediaCrypto.encrypt(publicKey, keyId, "not-a-uuid", authorPublicId, "content", byteArrayOf(1))
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMediaCrypto.encrypt(publicKey, keyId, storyId, "bad-id", "content", byteArrayOf(1))
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyCloudMediaCrypto.encrypt(publicKey, keyId, storyId, authorPublicId, "thumbnail", ByteArray(256 * 1024 + 1))
        }
    }
}
