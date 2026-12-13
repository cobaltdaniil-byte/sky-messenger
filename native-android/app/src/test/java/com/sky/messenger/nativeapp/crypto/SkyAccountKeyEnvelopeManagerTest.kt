package com.sky.messenger.nativeapp.crypto

import java.io.InputStream
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyAccountKeyEnvelopeManagerTest {
    private val words = javaClass.getResourceAsStream("/bip39-english.txt")!!.use { input ->
        input.bufferedReader(Charsets.UTF_8).readLines()
    }
    private val recoveryPhrase =
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    private val exportKey = Base64.getUrlEncoder().withoutPadding()
        .encodeToString(ByteArray(64) { (it + 1).toByte() })

    @Test
    fun passwordAndRecoveryEnvelopesRestoreTheSameAccountMasterKey() {
        val manager = SkyAccountKeyEnvelopeManager(words)
        val profile = JSONObject()
            .put("phone", "+10000000000")
            .put("privateNote", "kept client-side")
        val created = manager.create(exportKey, recoveryPhrase, profile)
        var passwordRestored: ByteArray? = null
        var recoveryRestored: ByteArray? = null
        try {
            passwordRestored = manager.restoreMasterKeyFromPassword(exportKey, created.passwordKeyEnvelope)
            recoveryRestored = manager.restoreMasterKeyFromRecovery(recoveryPhrase, created.recoveryKeyEnvelope)
            assertArrayEquals(created.masterKey, passwordRestored)
            assertArrayEquals(created.masterKey, recoveryRestored)
        } finally {
            passwordRestored?.fill(0)
            recoveryRestored?.fill(0)
            created.clearMasterKey()
        }
    }

    @Test
    fun privateProfileUsesTheMasterKeyAndRoundTrips() {
        val manager = SkyAccountKeyEnvelopeManager(words)
        val created = manager.create(exportKey, recoveryPhrase, JSONObject().put("displayName", "SKY"))
        try {
            val opened = manager.decryptPrivateProfile(created.masterKey, created.privateProfileEnvelope)
            assertEquals("SKY", opened.getString("displayName"))
            val serialized = created.privateProfileEnvelope.toJson()
            assertEquals(1, serialized.getInt("version"))
            assertTrue(serialized.getString("ciphertext").isNotBlank())
        } finally {
            created.clearMasterKey()
        }
    }

    @Test
    fun rejectsEnvelopePurposeSubstitutionAndTampering() {
        val manager = SkyAccountKeyEnvelopeManager(words)
        val created = manager.create(exportKey, recoveryPhrase, JSONObject().put("displayName", "SKY"))
        try {
            assertThrows(SkyKeyEnvelopeException::class.java) {
                manager.restoreMasterKeyFromPassword(exportKey, created.recoveryKeyEnvelope)
            }
            val changed = created.passwordKeyEnvelope.copy(
                ciphertext = created.passwordKeyEnvelope.ciphertext.dropLast(1) +
                    if (created.passwordKeyEnvelope.ciphertext.last() == 'A') "B" else "A",
            )
            assertThrows(SkyKeyEnvelopeException::class.java) {
                manager.restoreMasterKeyFromPassword(exportKey, changed)
            }
        } finally {
            created.clearMasterKey()
        }
    }

    @Test
    fun serializedEnvelopeHasTheSameVersionOneFieldsAsTheApiContract() {
        val manager = SkyAccountKeyEnvelopeManager(words)
        val created = manager.create(exportKey, recoveryPhrase, JSONObject().put("displayName", "SKY"))
        try {
            val json = created.passwordKeyEnvelope.toJson()
            assertEquals(setOf("version", "salt", "nonce", "ciphertext"), json.keys().asSequence().toSet())
            val parsed = SkyEncryptedEnvelope.fromJson(json)
            assertEquals(created.passwordKeyEnvelope, parsed)
        } finally {
            created.clearMasterKey()
        }
    }
}
