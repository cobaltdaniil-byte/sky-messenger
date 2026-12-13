package com.sky.messenger.nativeapp.security

import java.security.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AesGcmLocalRecordCipherTest {
    private fun testKey(): SecretKey =
        KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    @Test
    fun encryptsAndDecryptsRecordWithAssociatedData() {
        val key = testKey()
        val plaintext = "ciphertext-only storage payload".toByteArray(Charsets.UTF_8)
        val associatedData = "account:123456789|table:messages|id:message-1".toByteArray(Charsets.UTF_8)

        val first = AesGcmLocalRecordCipher.encrypt(key, plaintext, associatedData)
        val second = AesGcmLocalRecordCipher.encrypt(key, plaintext, associatedData)

        assertTrue("each record must use a fresh nonce", !first.contentEquals(second))
        assertArrayEquals(
            plaintext,
            AesGcmLocalRecordCipher.decrypt(key, first, associatedData),
        )
    }

    @Test
    fun rejectsCiphertextTampering() {
        val key = testKey()
        val associatedData = "account:123456789|table:drafts|id:draft-1".toByteArray(Charsets.UTF_8)
        val record = AesGcmLocalRecordCipher.encrypt(
            key,
            "draft text".toByteArray(Charsets.UTF_8),
            associatedData,
        )
        record[record.lastIndex] = (record.last().toInt() xor 0x01).toByte()

        assertThrows(VaultCryptoException::class.java) {
            AesGcmLocalRecordCipher.decrypt(key, record, associatedData)
        }
    }

    @Test
    fun rejectsAssociatedDataFromAnotherAccountOrRecord() {
        val key = testKey()
        val record = AesGcmLocalRecordCipher.encrypt(
            key,
            "secret".toByteArray(Charsets.UTF_8),
            "account:123456789|message:1".toByteArray(Charsets.UTF_8),
        )

        val error = assertThrows(VaultCryptoException::class.java) {
            AesGcmLocalRecordCipher.decrypt(
                key,
                record,
                "account:987654321|message:1".toByteArray(Charsets.UTF_8),
            )
        }
        assertTrue(error.code == "vault_authentication_failed")
    }

    @Test
    fun rejectsMalformedOrTruncatedRecords() {
        assertThrows(VaultCryptoException::class.java) {
            AesGcmLocalRecordCipher.decrypt(
                testKey(),
                byteArrayOf(1, 2, 3),
                byteArrayOf(),
            )
        }
    }
}
