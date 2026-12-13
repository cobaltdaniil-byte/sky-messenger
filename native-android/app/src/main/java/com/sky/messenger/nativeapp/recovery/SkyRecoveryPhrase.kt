package com.sky.messenger.nativeapp.recovery

import android.content.Context
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.util.Locale
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * BIP-39 English 12-word recovery phrase implementation.
 *
 * The algorithm follows BIP-39: 128 bits entropy + 4 checksum bits, then
 * PBKDF2-HMAC-SHA512 (2048 rounds, 64-byte seed) over NFKD-normalized text.
 * The phrase and seed are local-only material and must never be logged or sent.
 */
object SkyRecoveryPhrase {
    const val WORD_COUNT = 12
    const val ENTROPY_BYTES = 16
    const val SEED_BYTES = 64
    const val REQUIRED_CHECK_POSITIONS = 3

    private const val BIP39_ITERATIONS = 2048
    private const val SEED_BITS = SEED_BYTES * 8

    fun loadEnglishWordlist(context: Context): List<String> =
        context.assets.open("bip39-english.txt").bufferedReader(StandardCharsets.UTF_8).useLines { lines ->
            lines.map(::normalizeWord).toList()
        }.also(::validateWordlist)

    fun generate(wordlist: List<String>, random: SecureRandom = SecureRandom()): String {
        validateWordlist(wordlist)
        val entropy = ByteArray(ENTROPY_BYTES)
        random.nextBytes(entropy)
        return try {
            fromEntropy(entropy, wordlist)
        } finally {
            entropy.fill(0)
        }
    }

    /** Deterministic entry point used for published BIP-39 test vectors. */
    fun fromEntropy(entropy: ByteArray, wordlist: List<String>): String {
        require(entropy.size == ENTROPY_BYTES) { "BIP-39 requires 128 bits of entropy" }
        validateWordlist(wordlist)
        val checksum = MessageDigest.getInstance("SHA-256").digest(entropy)
        try {
            val words = ArrayList<String>(WORD_COUNT)
            for (wordIndex in 0 until WORD_COUNT) {
                var index = 0
                for (offset in 0 until 11) {
                    val bitIndex = wordIndex * 11 + offset
                    val bit = if (bitIndex < 128) {
                        (entropy[bitIndex / 8].toInt() ushr (7 - bitIndex % 8)) and 1
                    } else {
                        (checksum[0].toInt() ushr (7 - (bitIndex - 128))) and 1
                    }
                    index = (index shl 1) or bit
                }
                words += wordlist[index]
            }
            return words.joinToString(" ")
        } finally {
            checksum.fill(0)
        }
    }

    fun isValid(phrase: String, wordlist: List<String>): Boolean {
        return try {
            validateWordlist(wordlist)
            val normalized = normalizePhrase(phrase)
            val phraseWords = normalized.split(' ')
            if (phraseWords.size != WORD_COUNT) return false

            val indices = wordlist.withIndex().associate { it.value to it.index }
            val entropy = ByteArray(ENTROPY_BYTES)
            var suppliedChecksum = 0
            try {
                for (wordIndex in phraseWords.indices) {
                    val index = indices[phraseWords[wordIndex]] ?: return false
                    for (offset in 0 until 11) {
                        val bit = (index ushr (10 - offset)) and 1
                        val bitIndex = wordIndex * 11 + offset
                        if (bitIndex < 128) {
                            if (bit == 1) {
                                entropy[bitIndex / 8] =
                                    (entropy[bitIndex / 8].toInt() or (1 shl (7 - bitIndex % 8))).toByte()
                            }
                        } else {
                            suppliedChecksum = (suppliedChecksum shl 1) or bit
                        }
                    }
                }
                val digest = MessageDigest.getInstance("SHA-256").digest(entropy)
                try {
                    suppliedChecksum == ((digest[0].toInt() ushr 4) and 0x0f)
                } finally {
                    digest.fill(0)
                }
            } finally {
                entropy.fill(0)
            }
        } catch (_: Exception) {
            false
        }
    }

    /** Returns the standard 64-byte BIP-39 seed. Caller must clear the returned bytes. */
    fun toSeed(phrase: String, wordlist: List<String>, passphrase: String = ""): ByteArray {
        require(isValid(phrase, wordlist)) { "Recovery phrase is invalid" }
        val mnemonic = Normalizer.normalize(phrase, Normalizer.Form.NFKD)
            .trim()
            .split(Regex("\\s+"))
            .joinToString(" ")
        val normalizedPassphrase = Normalizer.normalize(passphrase, Normalizer.Form.NFKD)
        val passwordChars = mnemonic.toCharArray()
        val salt = ("mnemonic" + normalizedPassphrase).toByteArray(StandardCharsets.UTF_8)
        val spec = PBEKeySpec(passwordChars, salt, BIP39_ITERATIONS, SEED_BITS)
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512")
                .generateSecret(spec)
                .encoded
                .also { require(it.size == SEED_BYTES) { "BIP-39 seed length is invalid" } }
        } finally {
            spec.clearPassword()
            passwordChars.fill('\u0000')
            salt.fill(0)
        }
    }

    fun verifyInitialWords(
        phrase: String,
        answers: Map<Int, String>,
        wordlist: List<String>,
    ): Boolean {
        if (!isValid(phrase, wordlist) || answers.keys != setOf(3, 5, 11)) return false
        val expected = normalizePhrase(phrase).split(' ')
        return listOf(3, 5, 11).all { position ->
            normalizeWord(answers[position].orEmpty()) == expected[position - 1]
        }
    }

    fun normalizePhrase(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKD)
            .lowercase(Locale.ROOT)
            .trim()
            .split(Regex("\\s+"))
            .joinToString(" ")

    private fun normalizeWord(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKD).lowercase(Locale.ROOT).trim()

    private fun validateWordlist(wordlist: List<String>) {
        require(wordlist.size == 2048) { "BIP-39 wordlist must contain exactly 2048 words" }
        require(wordlist.all { it.isNotBlank() && it == normalizeWord(it) }) {
            "BIP-39 wordlist contains an invalid entry"
        }
        require(wordlist.toSet().size == 2048) { "BIP-39 wordlist contains duplicate words" }
    }
}
