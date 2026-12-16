package com.sky.messenger.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyRecoveryPhraseTest {
    private val wordList = MutableList(2048) { "word$it" }.apply {
        this[0] = "abandon"
        this[3] = "about"
    }
    private val recovery = SkyRecoveryPhrase(wordList)

    @Test
    fun acceptsKnownBip39TwelveWordVectorAndDerivesA64ByteSeed() {
        val phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        assertTrue(recovery.isValid(phrase))
        val seed = recovery.deriveSeed(phrase)
        assertEquals(64, seed.size)
        seed.fill(0)
    }

    @Test
    fun rejectsWrongWordCountUnknownWordsAndChecksumFailures() {
        assertFalse(recovery.isValid("abandon abandon abandon"))
        assertFalse(recovery.isValid("notaword ".repeat(12)))
        assertFalse(
            recovery.isValid(
                "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon",
            ),
        )
    }

    @Test
    fun generatedPhraseHasTwelveWordsAndValidChecksum() {
        val phrase = recovery.generate()
        assertEquals(12, phrase.split(" ").size)
        assertTrue(recovery.isValid(phrase))
    }
}
