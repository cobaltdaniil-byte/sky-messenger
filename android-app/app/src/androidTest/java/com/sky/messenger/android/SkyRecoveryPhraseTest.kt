package com.sky.messenger.android

import androidx.test.core.app.ApplicationProvider
import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyRecoveryPhraseTest {
    private val recovery = SkyRecoveryPhrase(
        ApplicationProvider.getApplicationContext<Context>(),
    )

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
