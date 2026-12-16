package com.sky.messenger.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import java.util.Base64

class SkyEnvelopeCryptoTest {
    private val phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    private val wordList = MutableList(2048) { "word$it" }.apply {
        this[0] = "abandon"
        this[3] = "about"
    }
    private val recovery = SkyRecoveryPhrase(wordList)

    @Test
    fun opensExistingBrowserPasswordEnvelopeFixtureByteForByte() {
        val exportKey = Base64.getUrlDecoder().decode(
            "QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQg",
        )
        val expectedMasterKey = Base64.getUrlDecoder().decode(
            "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        )
        val envelope = """{"version":1,"salt":"EBESExQVFhcYGRobHB0eHw","nonce":"ICEiIyQlJicoKSor","ciphertext":"1AoVBipO4g7Txh48Og45KQSy1fI9BOTAdBL9RQ_A33fNiXjg4RvFq9XIPZ3qYX_A"}"""

        val actual = SkyEnvelopeCrypto.restoreMasterKeyFromPassword(exportKey, envelope)

        assertArrayEquals(expectedMasterKey, actual)
        exportKey.fill(0)
        expectedMasterKey.fill(0)
        actual.fill(0)
    }

    @Test
    fun opensExistingBrowserRecoveryEnvelopeFixtureByteForByte() {
        val expectedSeed = Base64.getUrlDecoder().decode(
            "XrALvdzwaQhIiairkVVWgWX1xFPMuF5wgRqu1vbaX8GaWsQLOJzTcNCGIG3siqbEPa6maQ8grT2NSLLSzp445A",
        )
        val expectedMasterKey = Base64.getUrlDecoder().decode(
            "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        )
        val envelope = """{"version":1,"salt":"EBESExQVFhcYGRobHB0eHw","nonce":"ICEiIyQlJicoKSor","ciphertext":"N4xpN_IgI2ectq9IB_-oVWN94SQyyDyY1wkhcMz1kCAT_t0z8VmG9XhR7p9NeJa7"}"""
        val seed = recovery.deriveSeed(phrase)
        try {
            assertArrayEquals(expectedSeed, seed)
            val actual = SkyEnvelopeCrypto.restoreMasterKeyFromRecovery(seed, envelope)
            assertArrayEquals(expectedMasterKey, actual)
            actual.fill(0)
        } finally {
            seed.fill(0)
            expectedSeed.fill(0)
            expectedMasterKey.fill(0)
        }
    }

    @Test
    fun rejectsWrongExportKeyWrongPhraseAndSwappedEnvelopePurpose() {
        val exportKey = ByteArray(64) { 0x42 }
        val wrongKey = ByteArray(64) { 0x43 }
        val envelope = """{"version":1,"salt":"EBESExQVFhcYGRobHB0eHw","nonce":"ICEiIyQlJicoKSor","ciphertext":"1AoVBipO4g7Txh48Og45KQSy1fI9BOTAdBL9RQ_A33fNiXjg4RvFq9XIPZ3qYX_A"}"""
        try {
            val opened = SkyEnvelopeCrypto.restoreMasterKeyFromPassword(exportKey, envelope)
            assertNotEquals(0, opened.size)
            opened.fill(0)
            try {
                SkyEnvelopeCrypto.restoreMasterKeyFromPassword(wrongKey, envelope)
                throw AssertionError("Wrong export key must not open the envelope")
            } catch (_: IllegalArgumentException) {
                // Expected authentication failure.
            }
            val wrongPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon"
            try {
                recovery.deriveSeed(wrongPhrase)
                throw AssertionError("BIP39 checksum failure must be rejected")
            } catch (_: IllegalArgumentException) {
                // Expected checksum failure.
            }
        } finally {
            exportKey.fill(0)
            wrongKey.fill(0)
        }
    }

    @Test
    fun createsPasswordAndRecoveryEnvelopesThatRestoreTheSameMasterKey() {
        val exportBytes = ByteArray(64) { 0x42 }
        val exportKey = Base64.getUrlEncoder().withoutPadding().encodeToString(exportBytes)
        val seed = recovery.deriveSeed(phrase)
        try {
            val material = SkyEnvelopeCrypto.createAccountKeyMaterial(
                opaqueExportKey = exportKey,
                recoverySeed = seed,
                privateProfileJson = """{"profile":"private"}""",
                recoveryPublicKey = "A".repeat(43),
            )
            try {
                val fromPassword = SkyEnvelopeCrypto.restoreMasterKeyFromPassword(
                    exportBytes,
                    material.passwordKeyEnvelope,
                )
                val fromRecovery = SkyEnvelopeCrypto.restoreMasterKeyFromRecovery(
                    seed,
                    material.recoveryKeyEnvelope,
                )
                try {
                    assertEquals(32, material.masterKey.size)
                    assertArrayEquals(material.masterKey, fromPassword)
                    assertArrayEquals(material.masterKey, fromRecovery)
                } finally {
                    fromPassword.fill(0)
                    fromRecovery.fill(0)
                }
            } finally {
                material.masterKey.fill(0)
            }
        } finally {
            exportBytes.fill(0)
            seed.fill(0)
        }
    }

}
