package com.sky.messenger.nativeapp.recovery

import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class SkyRecoveryPhraseTest {
    private lateinit var wordlist: List<String>

    @Before
    fun loadWordlist() {
        val stream = javaClass.getResourceAsStream("/bip39-english.txt")
            ?: error("Missing BIP-39 English test wordlist")
        wordlist = stream.bufferedReader(Charsets.UTF_8).useLines { it.toList() }
    }

    @Test
    fun matchesOfficialZeroEntropyMnemonicAndEmptyPassphraseSeedVector() {
        val entropy = ByteArray(16)
        val phrase = SkyRecoveryPhrase.fromEntropy(entropy, wordlist)
        assertEquals(
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
            phrase,
        )
        assertTrue(SkyRecoveryPhrase.isValid(phrase, wordlist))
        val seed = SkyRecoveryPhrase.toSeed(phrase, wordlist)
        try {
            assertEquals(
                "5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4",
                seed.joinToString("") { "%02x".format(it) },
            )
        } finally {
            seed.fill(0)
            entropy.fill(0)
        }
    }

    @Test
    fun matchesPublishedTrezorPassphraseSeedVector() {
        val phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        val seed = SkyRecoveryPhrase.toSeed(phrase, wordlist, "TREZOR")
        try {
            assertEquals(
                "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04",
                seed.joinToString("") { "%02x".format(it) },
            )
        } finally {
            seed.fill(0)
        }
    }

    @Test
    fun matchesPublishedSevenFVector() {
        val entropy = ByteArray(16) { 0x7f.toByte() }
        val phrase = SkyRecoveryPhrase.fromEntropy(entropy, wordlist)
        assertEquals(
            "legal winner thank year wave sausage worth useful legal winner thank yellow",
            phrase,
        )
        assertTrue(SkyRecoveryPhrase.isValid(phrase, wordlist))
        entropy.fill(0)
    }

    @Test
    fun detectsInvalidWordAndChecksum() {
        val valid = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        assertFalse(SkyRecoveryPhrase.isValid(valid.replace("about", "ability"), wordlist))
        assertFalse(SkyRecoveryPhrase.isValid("abandon abandon abandon", wordlist))
    }

    @Test
    fun verifiesOnlyThirdFifthAndEleventhInitialWords() {
        val phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        assertTrue(
            SkyRecoveryPhrase.verifyInitialWords(
                phrase,
                mapOf(3 to "abandon", 5 to "abandon", 11 to "abandon"),
                wordlist,
            ),
        )
        assertFalse(
            SkyRecoveryPhrase.verifyInitialWords(
                phrase,
                mapOf(3 to "abandon", 5 to "about", 11 to "abandon"),
                wordlist,
            ),
        )
    }

    @Test
    fun rejectsWrongWordlistAndInvalidEntropySize() {
        assertFalse(SkyRecoveryPhrase.isValid("abandon ".repeat(11) + "about", wordlist.dropLast(1)))
        try {
            SkyRecoveryPhrase.fromEntropy(ByteArray(15), wordlist)
            throw AssertionError("Expected entropy-size validation")
        } catch (_: IllegalArgumentException) {
            // Expected.
        }
    }
}
