package com.sky.messenger.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Durable, account-scoped storage for a device UUID and opaque AndroidKeyStore
 * handle. The Ed25519 private key itself never enters this file or the app heap.
 * Corrupt records fail closed; they are never silently replaced.
 */
internal class SkyNativeDeviceIdentityStore(context: Context) {
    private val app = context.applicationContext

    @Synchronized
    fun read(accountPublicId: String): StoredNativeDeviceIdentity? {
        validateAccount(accountPublicId)
        val file = fileFor(accountPublicId)
        if (!file.isFile) {
            // A surviving Keystore alias with a missing encrypted handle record
            // means local identity state was lost. Never silently create a new
            // device identity over an orphaned registered key.
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (keyStore.containsAlias(aliasFor(accountPublicId))) {
                throw IllegalStateException("device_identity_record_missing")
            }
            return null
        }

        var record: ByteArray? = null
        var iv: ByteArray? = null
        var ciphertext: ByteArray? = null
        var plaintext: ByteArray? = null
        val aad = aad(accountPublicId)
        try {
            val bytes = file.readBytes()
            record = bytes
            if (bytes.size !in (1 + IV_BYTES + TAG_BYTES + 2)..MAX_RECORD_BYTES ||
                bytes[0] != FORMAT_VERSION) {
                throw IllegalStateException("device_identity_record_invalid")
            }
            iv = bytes.copyOfRange(1, 1 + IV_BYTES)
            ciphertext = bytes.copyOfRange(1 + IV_BYTES, bytes.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, keyFor(accountPublicId, allowCreate = false), GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(aad)
            plaintext = cipher.doFinal(ciphertext)
            val json = JSONObject(String(plaintext, StandardCharsets.UTF_8))
            if (json.length() != 3 || json.optInt("version", -1) != 1) {
                throw IllegalStateException("device_identity_record_invalid")
            }
            val deviceId = json.getString("deviceId")
            val handle = NativeDeviceSigningHandle(
                version = 1,
                algorithm = "Ed25519",
                purpose = "device-signing",
                handleId = json.getString("handleId"),
            )
            if (!DEVICE_ID_PATTERN.matches(deviceId)) {
                throw IllegalStateException("device_identity_record_invalid")
            }
            NativeMlsKeyHandleCodec.encode(handle).fill(0) // strict handle validation
            return StoredNativeDeviceIdentity(deviceId, handle)
        } catch (error: Exception) {
            if (error is IllegalStateException &&
                error.message == "device_identity_record_invalid") throw error
            throw IllegalStateException("device_identity_store_unavailable", error)
        } finally {
            record?.fill(0)
            iv?.fill(0)
            ciphertext?.fill(0)
            plaintext?.fill(0)
            aad.fill(0)
        }
    }

    @Synchronized
    fun save(accountPublicId: String, identity: StoredNativeDeviceIdentity) {
        validateAccount(accountPublicId)
        require(DEVICE_ID_PATTERN.matches(identity.deviceId)) { "device_id_invalid" }
        val handleBytes = NativeMlsKeyHandleCodec.encode(identity.handle)
        handleBytes.fill(0)

        val plaintext = JSONObject()
            .put("version", 1)
            .put("deviceId", identity.deviceId)
            .put("handleId", identity.handle.handleId)
            .toString()
            .toByteArray(StandardCharsets.UTF_8)
        val aad = aad(accountPublicId)
        val file = fileFor(accountPublicId)
        val temporary = File(file.parentFile, file.name + ".tmp")
        var encrypted: ByteArray? = null
        var record: ByteArray? = null
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, keyFor(accountPublicId, allowCreate = !file.isFile))
            cipher.updateAAD(aad)
            encrypted = cipher.doFinal(plaintext)
            val bytes = ByteArray(1 + cipher.iv.size + encrypted.size)
            record = bytes
            bytes[0] = FORMAT_VERSION
            cipher.iv.copyInto(bytes, 1)
            encrypted.copyInto(bytes, 1 + cipher.iv.size)
            FileOutputStream(temporary).use { output ->
                output.write(bytes)
                output.fd.sync()
            }
            Files.move(
                temporary.toPath(), file.toPath(),
                StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING,
            )
        } finally {
            plaintext.fill(0)
            aad.fill(0)
            encrypted?.fill(0)
            record?.fill(0)
            temporary.delete()
        }
    }

    private fun keyFor(accountPublicId: String, allowCreate: Boolean): SecretKey {
        val alias = aliasFor(accountPublicId)
        val store = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        check(allowCreate) { "device_identity_keystore_key_missing" }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    private fun fileFor(accountPublicId: String): File {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(accountPublicId.toByteArray(StandardCharsets.UTF_8))
        val name = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        digest.fill(0)
        val dir = File(app.noBackupFilesDir, "sky-device-identities").apply { mkdirs() }
        return File(dir, "$name.bin")
    }

    private fun aliasFor(accountPublicId: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(accountPublicId.toByteArray(StandardCharsets.UTF_8))
        val suffix = Base64.getUrlEncoder().withoutPadding().encodeToString(digest.copyOfRange(0, 18))
        digest.fill(0)
        return app.packageName + ".sky.device.identity." + suffix
    }

    private fun aad(accountPublicId: String) =
        ("SKY-MESSENGER|ANDROID-DEVICE-IDENTITY|v1|" + app.packageName + "|" + accountPublicId)
            .toByteArray(StandardCharsets.UTF_8)

    private fun validateAccount(value: String) {
        require(ACCOUNT_PATTERN.matches(value)) { "account_public_id_invalid" }
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val FORMAT_VERSION: Byte = 1
        const val IV_BYTES = 12
        const val TAG_BITS = 128
        const val TAG_BYTES = 16
        const val MAX_RECORD_BYTES = 4096
        val ACCOUNT_PATTERN = Regex("^(?:1|[0-9]{9})$")
        val DEVICE_ID_PATTERN = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
    }
}

internal data class StoredNativeDeviceIdentity(
    val deviceId: String,
    val handle: NativeDeviceSigningHandle,
)
