package com.sky.messenger.keystorepoc

import java.util.Base64

/**
 * Byte-for-byte compatible with src/client/mls-native-key-handles.ts.
 * Encoded value is a reference only: SKYKH + version + purpose + 32-byte ID.
 */
object NativeMlsKeyHandleCodec {
    private val MAGIC = byteArrayOf(0x53, 0x4b, 0x59, 0x4b, 0x48, 0x01)
    private const val PURPOSE_DEVICE_SIGNING: Byte = 0x01
    private const val HANDLE_ID_BYTES = 32
    const val ENCODED_HANDLE_BYTES = 39

    fun encode(handle: NativeDeviceSigningHandle): ByteArray {
        validateMetadata(handle)
        val id = decodeId(handle.handleId)
        try {
            return ByteArray(ENCODED_HANDLE_BYTES).also { encoded ->
                MAGIC.copyInto(encoded, 0)
                encoded[MAGIC.size] = PURPOSE_DEVICE_SIGNING
                id.copyInto(encoded, MAGIC.size + 1)
            }
        } finally {
            id.fill(0)
        }
    }

    fun decode(encoded: ByteArray): NativeDeviceSigningHandle {
        if (encoded.size != ENCODED_HANDLE_BYTES) {
            throw NativeKeyStorePocException("native_key_handle_encoding_length_invalid")
        }
        for (index in MAGIC.indices) {
            if (encoded[index] != MAGIC[index]) {
                throw NativeKeyStorePocException("native_key_handle_encoding_magic_invalid")
            }
        }
        if (encoded[MAGIC.size] != PURPOSE_DEVICE_SIGNING) {
            throw NativeKeyStorePocException("native_key_handle_encoding_purpose_invalid")
        }
        val id = encoded.copyOfRange(MAGIC.size + 1, encoded.size)
        try {
            if (id.all { it == 0.toByte() }) {
                throw NativeKeyStorePocException("native_key_handle_id_invalid")
            }
            return NativeDeviceSigningHandle(
                version = 1,
                algorithm = "Ed25519",
                purpose = "device-signing",
                handleId = Base64.getUrlEncoder().withoutPadding().encodeToString(id),
            )
        } finally {
            id.fill(0)
        }
    }

    private fun validateMetadata(handle: NativeDeviceSigningHandle) {
        if (
            handle.version != 1 ||
            handle.algorithm != "Ed25519" ||
            handle.purpose != "device-signing"
        ) {
            throw NativeKeyStorePocException("native_key_handle_metadata_invalid")
        }
    }

    private fun decodeId(value: String): ByteArray {
        if (!Regex("^[A-Za-z0-9_-]{43}$").matches(value)) {
            throw NativeKeyStorePocException("native_key_handle_id_invalid")
        }
        val decoded = try {
            Base64.getUrlDecoder().decode(value)
        } catch (error: IllegalArgumentException) {
            throw NativeKeyStorePocException("native_key_handle_id_invalid", error)
        }
        val canonical = Base64.getUrlEncoder().withoutPadding().encodeToString(decoded)
        if (decoded.size != HANDLE_ID_BYTES || canonical != value || decoded.all { it == 0.toByte() }) {
            decoded.fill(0)
            throw NativeKeyStorePocException("native_key_handle_id_invalid")
        }
        return decoded
    }
}
