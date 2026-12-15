package com.sky.messenger.android

import com.google.gson.JsonParser
import java.nio.charset.StandardCharsets
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Byte-compatible reader for the account envelope format created by
 * src/client/key-envelopes.ts. This first native operation restores the
 * 32-byte account master key from the existing OPAQUE password envelope.
 */
internal object SkyEnvelopeCrypto {
    private const val VERSION = 1
    private const val MASTER_KEY_BYTES = 32
    private const val SALT_BYTES = 16
    private const val NONCE_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private const val MAX_CIPHERTEXT_BYTES = 64 * 1024

    fun restoreMasterKeyFromPassword(
        opaqueExportKey: ByteArray,
        serializedEnvelope: String,
    ): ByteArray {
        require(opaqueExportKey.size in 32..128) { "opaque_export_key_invalid" }
        return restoreMasterKeyFromSecret(opaqueExportKey, "password-key", serializedEnvelope)
    }

    fun restoreMasterKeyFromRecovery(
        bip39Seed: ByteArray,
        serializedEnvelope: String,
    ): ByteArray {
        require(bip39Seed.size == 64) { "bip39_seed_invalid" }
        return restoreMasterKeyFromSecret(bip39Seed, "recovery-key", serializedEnvelope)
    }

    private fun restoreMasterKeyFromSecret(
        secretMaterial: ByteArray,
        purpose: String,
        serializedEnvelope: String,
    ): ByteArray {
        var salt: ByteArray? = null
        var nonce: ByteArray? = null
        var ciphertext: ByteArray? = null
        var encryptionKey: ByteArray? = null
        val aad = ("SKY-MESSENGER|ENVELOPE|v1|" + purpose)
            .toByteArray(StandardCharsets.UTF_8)

        try {
            val envelope = try {
                JsonParser.parseString(serializedEnvelope).asJsonObject
            } catch (_: Exception) {
                throw IllegalArgumentException("account_key_envelope_invalid")
            }
            val version = try {
                envelope.get("version").asInt
            } catch (_: Exception) {
                -1
            }
            if (version != VERSION) {
                throw IllegalArgumentException("account_key_envelope_version_unsupported")
            }

            salt = decodeCanonicalBase64Url(
                envelope.get("salt")?.asString.orEmpty(),
                "envelope_salt",
            )
            nonce = decodeCanonicalBase64Url(
                envelope.get("nonce")?.asString.orEmpty(),
                "envelope_nonce",
            )
            ciphertext = decodeCanonicalBase64Url(
                envelope.get("ciphertext")?.asString.orEmpty(),
                "envelope_ciphertext",
            )

            require(salt.size == SALT_BYTES) { "envelope_salt_invalid" }
            require(nonce.size == NONCE_BYTES) { "envelope_nonce_invalid" }
            require(ciphertext.size in 16..MAX_CIPHERTEXT_BYTES) {
                "envelope_ciphertext_invalid"
            }

            encryptionKey = hkdfSha256(
                inputKeyMaterial = secretMaterial,
                salt = salt,
                info = aad,
                outputLength = 32,
            )

            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(encryptionKey, "AES"),
                GCMParameterSpec(GCM_TAG_BITS, nonce),
            )
            cipher.updateAAD(aad)
            val masterKey = try {
                cipher.doFinal(ciphertext)
            } catch (_: Exception) {
                throw IllegalArgumentException("account_key_envelope_authentication_failed")
            }

            if (masterKey.size != MASTER_KEY_BYTES) {
                masterKey.fill(0)
                throw IllegalArgumentException("account_master_key_length_invalid")
            }
            return masterKey
        } finally {
            salt?.fill(0)
            nonce?.fill(0)
            ciphertext?.fill(0)
            encryptionKey?.fill(0)
            aad.fill(0)
        }
    }

    private fun hkdfSha256(
        inputKeyMaterial: ByteArray,
        salt: ByteArray,
        info: ByteArray,
        outputLength: Int,
    ): ByteArray {
        require(outputLength in 1..(255 * 32)) { "hkdf_output_length_invalid" }

        val extract = Mac.getInstance("HmacSHA256")
        extract.init(SecretKeySpec(salt, "HmacSHA256"))
        val pseudoRandomKey = extract.doFinal(inputKeyMaterial)

        try {
            val output = ByteArray(outputLength)
            var previous = ByteArray(0)
            var offset = 0
            var blockIndex = 1

            while (offset < outputLength) {
                val expand = Mac.getInstance("HmacSHA256")
                expand.init(SecretKeySpec(pseudoRandomKey, "HmacSHA256"))
                expand.update(previous)
                expand.update(info)
                expand.update(blockIndex.toByte())
                val block = expand.doFinal()

                previous.fill(0)
                previous = block

                val count = minOf(block.size, outputLength - offset)
                block.copyInto(output, offset, 0, count)
                offset += count
                blockIndex += 1
            }

            previous.fill(0)
            return output
        } finally {
            pseudoRandomKey.fill(0)
        }
    }

    private fun decodeCanonicalBase64Url(value: String, field: String): ByteArray {
        require(value.isNotEmpty() && value.length <= 100_000) { field + "_invalid" }
        require(value.matches(Regex("^[A-Za-z0-9_-]+$"))) { field + "_invalid" }
        require(value.length % 4 != 1) { field + "_invalid" }

        val decoded = try {
            Base64.getUrlDecoder().decode(value)
        } catch (_: IllegalArgumentException) {
            throw IllegalArgumentException(field + "_invalid")
        }
        val canonical = Base64.getUrlEncoder().withoutPadding().encodeToString(decoded)
        if (canonical != value) {
            decoded.fill(0)
            throw IllegalArgumentException(field + "_noncanonical")
        }
        return decoded
    }
}
