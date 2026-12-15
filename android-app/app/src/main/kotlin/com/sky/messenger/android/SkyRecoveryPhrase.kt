package com.sky.messenger.android

import android.content.Context
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.util.Locale
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * BIP-39 English 12-word implementation for existing SKY recovery phrases.
 * The bundled list is the canonical 2048-word English list from bitcoin/bips.
 */
class SkyRecoveryPhrase private constructor(private val wordListSource: () -> List<String>) {
    constructor(context: Context) : this({
        context.applicationContext.resources.openRawResource(R.raw.bip39_english)
            .bufferedReader(StandardCharsets.UTF_8)
            .useLines { sequence -> sequence.map { it.trim() }.filter { it.isNotEmpty() }.toList() }
    })

    internal constructor(wordList: List<String>) : this({ wordList })

    private val words: List<String> by lazy {
        wordListSource().also { require(it.size == WORDLIST_SIZE) { "bip39_wordlist_invalid" } }
    }

    private val wordIndices: Map<String, Int> by lazy {
        words.withIndex().associate { it.value to it.index }
    }

    fun generate(): String {
        val entropy = ByteArray(ENTROPY_BYTES).also { SecureRandom().nextBytes(it) }
        val checksum = MessageDigest.getInstance("SHA-256").digest(entropy)
        try {
            val result = ArrayList<String>(WORD_COUNT)
            for (wordPosition in 0 until WORD_COUNT) {
                var index = 0
                for (bitOffset in 0 until BITS_PER_WORD) {
                    val bitPosition = wordPosition * BITS_PER_WORD + bitOffset
                    val bit = if (bitPosition < ENTROPY_BITS) {
                        (entropy[bitPosition / 8].toInt() ushr (7 - (bitPosition % 8))) and 1
                    } else {
                        val checksumBit = bitPosition - ENTROPY_BITS
                        (checksum[checksumBit / 8].toInt() ushr (7 - (checksumBit % 8))) and 1
                    }
                    index = (index shl 1) or bit
                }
                result.add(words[index])
            }
            return result.joinToString(" ")
        } finally {
            entropy.fill(0)
            checksum.fill(0)
        }
    }

    fun isValid(phrase: String): Boolean {
        val normalized = normalize(phrase)
        val phraseWords = normalized.split(WHITESPACE).filter { it.isNotEmpty() }
        if (phraseWords.size != WORD_COUNT) return false

        val indices = IntArray(WORD_COUNT)
        for (index in phraseWords.indices) {
            indices[index] = wordIndices[phraseWords[index]] ?: return false
        }

        val entropy = ByteArray(ENTROPY_BYTES)
        var suppliedChecksum = 0
        try {
            for (bitPosition in 0 until TOTAL_BITS) {
                val wordPosition = bitPosition / BITS_PER_WORD
                val bitOffset = bitPosition % BITS_PER_WORD
                val bit = (indices[wordPosition] ushr (BITS_PER_WORD - 1 - bitOffset)) and 1
                if (bitPosition < ENTROPY_BITS) {
                    val byteIndex = bitPosition / 8
                    val shift = 7 - (bitPosition % 8)
                    entropy[byteIndex] = (
                        entropy[byteIndex].toInt() or (bit shl shift)
                    ).toByte()
                } else {
                    suppliedChecksum = (suppliedChecksum shl 1) or bit
                }
            }

            val digest = MessageDigest.getInstance("SHA-256").digest(entropy)
            try {
                val expectedChecksum = (digest[0].toInt() ushr 4) and 0x0f
                return suppliedChecksum == expectedChecksum
            } finally {
                digest.fill(0)
            }
        } finally {
            entropy.fill(0)
            indices.fill(0)
        }
    }

    /** Standard BIP-39 PBKDF2-HMAC-SHA512 seed, 2048 rounds, empty passphrase. */
    fun deriveSeed(phrase: String): ByteArray {
        require(isValid(phrase)) { "recovery_phrase_invalid" }
        val normalized = normalize(phrase)
        val password = normalized.toCharArray()
        val salt = "mnemonic".toByteArray(StandardCharsets.UTF_8)
        val spec = PBEKeySpec(password, salt, PBKDF2_ITERATIONS, SEED_BITS)
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512")
                .generateSecret(spec)
                .encoded
        } finally {
            spec.clearPassword()
            password.fill('\u0000')
            salt.fill(0)
        }
    }

    private fun normalize(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKD)
            .lowercase(Locale.ROOT)
            .trim()
            .split(WHITESPACE)
            .filter { it.isNotEmpty() }
            .joinToString(" ")

    private companion object {
        const val WORD_COUNT = 12
        const val WORDLIST_SIZE = 2048
        const val BITS_PER_WORD = 11
        const val ENTROPY_BYTES = 16
        const val ENTROPY_BITS = ENTROPY_BYTES * 8
        const val TOTAL_BITS = WORD_COUNT * BITS_PER_WORD
        const val PBKDF2_ITERATIONS = 2048
        const val SEED_BITS = 512
        val WHITESPACE = Regex("\\s+")
    }
}
