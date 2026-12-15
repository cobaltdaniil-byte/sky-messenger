package com.sky.messenger.android

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.Base64

internal data class SkyNativeMlsStoreStatus(
    val databasePath: String,
    val created: Boolean,
    val ciphersuite: Int,
    val storage: String,
    val signingIdentityCreated: Boolean,
    val signingPublicKeyHex: String,
)

/**
 * Account/device-scoped OpenMLS SQLCipher store bootstrap.
 *
 * The account master key is restored from its existing AndroidKeyStore-backed
 * envelope, combined with the registered device UUID using HKDF, and erased
 * immediately. Existing database files are only inspected; they are never
 * recreated, truncated, reset, or deleted after an open failure.
 */
internal class SkyNativeMlsStoreManager(context: Context) {
    private val app = context.applicationContext
    private val auth = SkyNativeAuthRepository(app)
    private val identities = SkyNativeDeviceIdentityStore(app)

    @Synchronized
    fun ensureReady(accountPublicId: String): SkyNativeMlsStoreStatus {
        require(ACCOUNT_ID_PATTERN.matches(accountPublicId)) {
            "native_mls_account_public_id_invalid"
        }
        val identity = identities.read(accountPublicId)
            ?: throw IllegalStateException("native_mls_device_identity_missing")
        var masterKey: ByteArray? = null
        var storageKey: ByteArray? = null
        try {
            masterKey = auth.restoreAccountMasterKey(accountPublicId)
                ?: throw IllegalStateException("native_mls_account_master_key_unavailable")
            storageKey = SkyNativeMlsStorageKey.derive(
                masterKey,
                accountPublicId,
                identity.deviceId,
            )
            val directory = File(app.noBackupFilesDir, "sky-mls-state-v1")
            if (!directory.exists() && !directory.mkdirs()) {
                throw IllegalStateException("native_mls_storage_directory_unavailable")
            }
            if (!directory.isDirectory) {
                throw IllegalStateException("native_mls_storage_directory_invalid")
            }
            val accountHash = MessageDigest.getInstance("SHA-256")
                .digest(accountPublicId.toByteArray(Charsets.UTF_8))
                .let { digest ->
                    try {
                        Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
                    } finally {
                        digest.fill(0)
                    }
                }
            val database = File(directory, "$accountHash-${identity.deviceId}.db")
            if (database.canonicalFile.parentFile != directory.canonicalFile) {
                throw IllegalStateException("native_mls_database_path_invalid")
            }

            val response = if (database.exists()) {
                SkyNativeMlsNative.inspectExistingStore(database.absolutePath, storageKey)
            } else {
                SkyNativeMlsNative.initializeNewStore(database.absolutePath, storageKey)
            }
            val json = JSONObject(response)
            if (!json.optBoolean("ok", false)) {
                val error = json.optString("error", "native_mls_store_unavailable")
                throw IllegalStateException(error)
            }
            val ciphersuite = json.optInt("ciphersuite", -1)
            val storage = json.optString("storage")
            if (ciphersuite != 1 || storage != "sqlcipher") {
                throw IllegalStateException("native_mls_store_parameters_invalid")
            }
            val storeCreated = json.optBoolean("created", false)
            val signingResponse = JSONObject(
                SkyNativeMlsNative.ensureSigningIdentity(
                    database.absolutePath,
                    storageKey,
                    allowCreate = storeCreated,
                ),
            )
            if (!signingResponse.optBoolean("ok", false)) {
                throw IllegalStateException(
                    signingResponse.optString("error", "native_mls_signing_identity_unavailable"),
                )
            }
            val publicKeyHex = signingResponse.optString("publicKeyHex")
            if (signingResponse.optString("algorithm") != "Ed25519" ||
                !Regex("^[0-9a-f]{64}$").matches(publicKeyHex)) {
                throw IllegalStateException("native_mls_signing_identity_response_invalid")
            }
            return SkyNativeMlsStoreStatus(
                databasePath = database.absolutePath,
                created = storeCreated,
                ciphersuite = ciphersuite,
                storage = storage,
                signingIdentityCreated = signingResponse.optBoolean("created", false),
                signingPublicKeyHex = publicKeyHex,
            )
        } finally {
            masterKey?.fill(0)
            storageKey?.fill(0)
        }
    }

    private companion object {
        val ACCOUNT_ID_PATTERN = Regex("^(?:1|[0-9]{9})$")
    }
}
