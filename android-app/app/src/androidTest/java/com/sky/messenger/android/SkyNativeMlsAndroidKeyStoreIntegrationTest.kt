package com.sky.messenger.android

import android.security.keystore.KeyStoreException
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID

/**
 * Runs on an Android runtime, not the host JVM. It creates a fresh throwaway
 * AndroidKeyStore Ed25519 key and an isolated SQLCipher database, then asks
 * the real OpenMLS JNI builder to sign a KeyPackage through the production
 * Kotlin callback. No account identity, saved handle, or user alias is read.
 */
@RunWith(AndroidJUnit4::class)
class SkyNativeMlsAndroidKeyStoreIntegrationTest {
    @Test
    fun openMlsKeyPackageUsesDisposableAndroidKeyStoreSignerCallback() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val adapter = SkyDeviceSigningKeyStore()
        val accountPublicId = "123456789"
        val scope = NativeDeviceKeyScope(accountPublicId, UUID.randomUUID().toString())
        val database = File(context.cacheDir, "sky-stage10-${UUID.randomUUID()}.db")
        val storageKey = ByteArray(32).also(SecureRandom()::nextBytes)
        var generated: NativeDeviceKeyPairResult? = null
        var encodedKeyPackage: ByteArray? = null
        var tamperedKeyPackage: ByteArray? = null
        var fingerprintBytes: ByteArray? = null
        var databaseInitialized = false

        try {
            // A randomly scoped key is created only for this test invocation.
            generated = adapter.generate(scope)
            val identity = StoredNativeDeviceIdentity(scope.deviceId, generated.handle)
            val registeredPublicKey = generated.publicKey.copyOf()
            fingerprintBytes = MessageDigest.getInstance("SHA-256").digest(registeredPublicKey)
            val fingerprint = Base64.encodeToString(
                fingerprintBytes,
                Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
            )

            val callback = SkyNativeMlsSigningCallback(
                accountPublicId = accountPublicId,
                readIdentity = { identity },
                readPublicKey = { current -> adapter.publicKey(scope, current.handle) },
                signWithKeyStore = { current, payload ->
                    adapter.sign(scope, current.handle, payload)
                },
                expectedRegisteredPublicKey = registeredPublicKey,
            )

            val initialized = JSONObject(
                SkyNativeMlsNative.initializeNewStore(database.absolutePath, storageKey),
            )
            assertTrue("Temporary SQLCipher store must initialize", initialized.optBoolean("ok"))
            assertEquals("sqlcipher", initialized.optString("storage"))
            databaseInitialized = true

            // This crosses JNI into OpenMLS. Its Signer adapter calls callback.sign(),
            // which revalidates the device identity/key and signs with AndroidKeyStore.
            encodedKeyPackage = SkyNativeMlsNative.generateKeyPackage(
                database.absolutePath,
                storageKey,
                callback,
                accountPublicId,
                scope.deviceId,
                fingerprint,
                registeredPublicKey,
            )
            assertTrue("OpenMLS must produce a public KeyPackage", encodedKeyPackage!!.isNotEmpty())
            assertTrue(
                "The package signature and embedded device identity must validate",
                SkyNativeMlsNative.validateKeyPackage(
                    encodedKeyPackage!!,
                    accountPublicId,
                    scope.deviceId,
                    fingerprint,
                    registeredPublicKey,
                ),
            )

            tamperedKeyPackage = encodedKeyPackage!!.copyOf().also { bytes ->
                bytes[bytes.lastIndex] = (bytes.last().toInt() xor 0x01).toByte()
            }
            assertFalse(
                "A modified KeyPackage must fail signature validation",
                SkyNativeMlsNative.validateKeyPackage(
                    tamperedKeyPackage!!,
                    accountPublicId,
                    scope.deviceId,
                    fingerprint,
                    registeredPublicKey,
                ),
            )

            val reopened = JSONObject(
                SkyNativeMlsNative.inspectExistingStore(database.absolutePath, storageKey),
            )
            assertTrue("The generated SQLCipher store must reopen", reopened.optBoolean("ok"))
            assertFalse("Reopening must not initialize a new store", reopened.optBoolean("created"))
        } finally {
            encodedKeyPackage?.fill(0)
            tamperedKeyPackage?.fill(0)
            fingerprintBytes?.fill(0)
            storageKey.fill(0)
            generated?.publicKey?.fill(0)

            // Delete only the alias derived from the random handle created above.
            generated?.let { deleteDisposableAlias(scope, it.handle) }

            if (databaseInitialized) {
                database.delete()
                File(database.absolutePath + "-journal").delete()
                File(database.absolutePath + "-wal").delete()
                File(database.absolutePath + "-shm").delete()
            }
        }
    }

    private fun deleteDisposableAlias(
        scope: NativeDeviceKeyScope,
        handle: NativeDeviceSigningHandle,
    ) {
        val input = listOf(
            "SKY-ANDROID-KEY-ALIAS-v1",
            scope.accountPublicId,
            scope.deviceId,
            handle.handleId,
        ).joinToString("\n").toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(input)
        input.fill(0)
        val alias = "sky_device_ed25519_v1_" + Base64.encodeToString(
            digest,
            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
        )
        digest.fill(0)

        val keyStore = KeyStore.getInstance("AndroidKeyStore")
        keyStore.load(null)
        if (keyStore.containsAlias(alias)) {
            keyStore.deleteEntry(alias)
        }
    }
}
