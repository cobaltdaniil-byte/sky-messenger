package com.sky.messenger.android

import java.nio.charset.StandardCharsets
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Derives a per-account, per-device SQLCipher key for the native OpenMLS store.
 *
 * The caller must obtain [accountMasterKey] from SkyAccountMasterKeyStore,
 * keep it only for this derivation, and zero it immediately afterwards.
 * This class never persists or caches either key.
 */
internal object SkyNativeMlsStorageKey {
    private const val HASH_BYTES = 32
    private const val MASTER_KEY_BYTES = 32
    private const val HKDF_SALT = "SKY-MESSENGER|NATIVE-MLS-STORAGE|HKDF-SHA256|v1"
    private const val HKDF_INFO_PREFIX = "SKY-MESSENGER|OPENMLS-SQLCIPHER|v1"

    fun derive(
        accountMasterKey: ByteArray,
        accountPublicId: String,
        deviceId: String,
    ): ByteArray {
        require(accountMasterKey.size == MASTER_KEY_BYTES) {
            "native_mls_master_key_length_invalid"
        }
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "native_mls_account_public_id_invalid"
        }
        require(UUID_PATTERN.matches(deviceId)) {
            "native_mls_device_id_invalid"
        }

        val salt = HKDF_SALT.toByteArray(StandardCharsets.UTF_8)
        val info = "$HKDF_INFO_PREFIX|$accountPublicId|$deviceId"
            .toByteArray(StandardCharsets.UTF_8)
        var prk: ByteArray? = null
        try {
            val extract = Mac.getInstance("HmacSHA256")
            extract.init(SecretKeySpec(salt, "HmacSHA256"))
            prk = extract.doFinal(accountMasterKey)

            val expand = Mac.getInstance("HmacSHA256")
            expand.init(SecretKeySpec(prk, "HmacSHA256"))
            expand.update(info)
            expand.update(0x01.toByte())
            val output = expand.doFinal()
            check(output.size == HASH_BYTES) { "native_mls_storage_key_length_invalid" }
            return output
        } finally {
            salt.fill(0)
            info.fill(0)
            prk?.fill(0)
        }
    }

    private val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
    private val UUID_PATTERN = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
    )
}
