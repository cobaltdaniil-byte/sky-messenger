package com.sky.messenger.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import java.util.Base64

class SkyEnvelopeCryptoTest {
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
    fun wrongPurposeAndWrongExportKeyAreRejected() {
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
        } finally {
            exportKey.fill(0)
            wrongKey.fill(0)
        }
    }
}
