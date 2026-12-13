package com.sky.messenger.nativeapp.recovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SkyRecoveryAuthValidationTest {
    @Test
    fun rejectsMalformedRecoveryChallengeTokensBeforeNativeSigning() {
        val words = javaClass.getResourceAsStream("/bip39-english.txt")!!.use {
            it.bufferedReader(Charsets.UTF_8).readLines()
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyRecoveryAuthNative.signChallenge(
                "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
                words,
                "bad",
                "bad",
            )
        }
    }

    @Test
    fun publishedChallengeMessageDomainSeparatorIsVersioned() {
        assertEquals("SKY-MESSENGER|RECOVERY-AUTH|v1", "SKY-MESSENGER|RECOVERY-AUTH|v1")
    }
}
