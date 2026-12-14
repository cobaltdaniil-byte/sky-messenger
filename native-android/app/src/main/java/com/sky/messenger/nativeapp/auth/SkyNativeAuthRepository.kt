package com.sky.messenger.nativeapp.auth

import android.content.Context
import com.sky.messenger.nativeapp.crypto.OpaqueNative
import com.sky.messenger.nativeapp.crypto.OpaqueServerKeyVerifier
import com.sky.messenger.nativeapp.crypto.SkyAccountKeyEnvelopeManager
import com.sky.messenger.nativeapp.crypto.SkyEncryptedEnvelope
import com.sky.messenger.nativeapp.network.SkyAccount
import com.sky.messenger.nativeapp.network.SkyAuthApi
import com.sky.messenger.nativeapp.network.SkyAuthStatus
import com.sky.messenger.nativeapp.network.SkyApiConfiguration
import com.sky.messenger.nativeapp.network.SkyHttpClient
import com.sky.messenger.nativeapp.network.SkyNetworkException
import com.sky.messenger.nativeapp.recovery.SkyRecoveryAuthNative
import com.sky.messenger.nativeapp.recovery.SkyRecoveryPhrase
import com.sky.messenger.nativeapp.security.EncryptedLocalValueStore
import com.sky.messenger.nativeapp.security.SkyNativeDeviceRegistration
import com.sky.messenger.nativeapp.SkyNativeFcmTokenProvider
import com.sky.messenger.nativeapp.SkyNativePushTokenApi
import org.json.JSONObject
import java.nio.charset.StandardCharsets

class SkyNativeAuthException(
    val code: String,
    cause: Throwable? = null,
) : Exception(code, cause)

data class SkyNativeAuthSession(
    val account: SkyAccount,
    val privateProfile: JSONObject?,
    val recoveryConfigured: Boolean,
)

data class SkyNativeMlsRuntimeCredentials(
    val identity: com.sky.messenger.nativeapp.security.SkyNativeMlsIdentity,
    val masterKey: ByteArray,
    val sessionCookieHeader: String,
)

class SkyPendingNativeRegistration internal constructor(
    val login: String,
    val displayName: String,
    val recoveryPhrase: String,
    internal val registrationTicket: String,
    internal val registrationResponse: String,
    internal val clientRegistrationState: String,
    internal val firstAccountSetup: Boolean,
    internal val password: CharArray,
) {
    private var active = true

    internal fun requireActive() {
        if (!active) throw SkyNativeAuthException("registration_session_closed")
    }

    fun dispose() {
        if (!active) return
        active = false
        password.fill('\u0000')
    }
}

/**
 * Native authentication coordinator. OPAQUE is performed by the Rust/JNI
 * implementation; server identity is pinned independently; session cookies,
 * account master key and private profile are stored only in the encrypted vault.
 */
class SkyNativeAuthRepository(context: Context) {
    private val appContext = context.applicationContext
    private val http = SkyHttpClient(
        appContext,
        SkyApiConfiguration.fromBuildConfiguration(),
    )
    private val api = SkyAuthApi(http)
    private val vault = EncryptedLocalValueStore(appContext)
    private val deviceRegistration = SkyNativeDeviceRegistration(http, vault)
    private val fcmTokenProvider = SkyNativeFcmTokenProvider(appContext)
    private val pushTokenApi = SkyNativePushTokenApi(http)
    private val wordlist by lazy { SkyRecoveryPhrase.loadEnglishWordlist(appContext) }
    private val envelopes by lazy { SkyAccountKeyEnvelopeManager(wordlist) }

    /**
     * Supplies only the account master key, public device identity and opaque KeyStore
     * handle to the in-process MLS runtime. The caller must wipe masterKey after bootstrap.
     */
    fun mlsRuntimeCredentials(accountPublicId: String): SkyNativeMlsRuntimeCredentials {
        val masterKey = vault.read(accountPublicId, MASTER_KEY_RECORD)
            ?: throw SkyNativeAuthException("account_master_key_missing")
        if (masterKey.size != 32) {
            masterKey.fill(0)
            throw SkyNativeAuthException("account_master_key_invalid")
        }
        try {
            val identity = deviceRegistration.mlsIdentity(accountPublicId)
            val cookie = http.sessionCookies.exportCookieHeader(accountPublicId)
            return SkyNativeMlsRuntimeCredentials(identity, masterKey, cookie)
        } catch (error: Exception) {
            masterKey.fill(0)
            throw mapError(error)
        }
    }

    /** Signs one bounded MLS transcript with the existing non-exportable device key. */
    fun signMlsPayload(
        accountPublicId: String,
        deviceId: String,
        handleId: String,
        payload: ByteArray,
    ): ByteArray = deviceRegistration.signMlsPayload(
        accountPublicId,
        deviceId,
        handleId,
        payload,
    )

    suspend fun status(): SkyAuthStatus = api.status()

    fun isOpaqueServerPinned(): Boolean = OpaqueServerKeyVerifier.isConfigured()

    suspend fun beginRegistration(
        login: String,
        displayName: String,
        password: CharArray,
    ): SkyPendingNativeRegistration {
        requireLogin(login)
        requireDisplayName(displayName)
        requirePassword(password)
        requirePinnedServer()

        val ownedPassword = password.copyOf()
        try {
            val status = api.status()
            if (!status.authenticationConfigured || !status.registrationEnabled) {
                throw SkyNativeAuthException("registration_unavailable")
            }

            val opaqueStart = OpaqueNative.startRegistration(ownedPassword)
            val serverStart = api.startRegistration(
                login = login,
                displayName = displayName,
                registrationRequest = opaqueStart.registrationRequest,
            )
            OpaqueServerKeyVerifier.requireBuildPinnedKey(serverStart.serverStaticPublicKey)

            return SkyPendingNativeRegistration(
                login = login,
                displayName = displayName,
                recoveryPhrase = SkyRecoveryPhrase.generate(wordlist),
                registrationTicket = serverStart.registrationTicket,
                registrationResponse = serverStart.registrationResponse,
                clientRegistrationState = opaqueStart.clientRegistrationState,
                firstAccountSetup = serverStart.firstAccountSetup,
                password = ownedPassword,
            )
        } catch (error: Exception) {
            ownedPassword.fill('\u0000')
            throw mapError(error)
        }
    }

    suspend fun completeRegistration(
        pending: SkyPendingNativeRegistration,
        recoveryAnswers: Map<Int, String>,
    ): SkyNativeAuthSession {
        pending.requireActive()
        if (!SkyRecoveryPhrase.verifyInitialWords(pending.recoveryPhrase, recoveryAnswers, wordlist)) {
            throw SkyNativeAuthException("recovery_phrase_confirmation_failed")
        }
        if (pending.firstAccountSetup) {
            throw SkyNativeAuthException("first_account_setup_requires_owner_bootstrap")
        }

        var masterKey: ByteArray? = null
        var privateProfileBytes: ByteArray? = null
        try {
            val opaqueFinish = OpaqueNative.finishRegistration(
                password = pending.password,
                clientRegistrationState = pending.clientRegistrationState,
                registrationResponse = pending.registrationResponse,
            )
            OpaqueServerKeyVerifier.requireBuildPinnedKey(opaqueFinish.serverStaticPublicKey)

            val profile = JSONObject()
                .put("displayName", pending.displayName)
                .put("phone", pending.login)
            val material = envelopes.create(
                opaqueExportKey = opaqueFinish.exportKey,
                recoveryPhrase = pending.recoveryPhrase,
                privateProfile = profile,
            )
            val accountMasterKey = material.masterKey
            masterKey = accountMasterKey
            val recoveryPublicKey = SkyRecoveryAuthNative.derivePublicKey(
                pending.recoveryPhrase,
                wordlist,
            )

            val account = api.finishRegistration(
                registrationTicket = pending.registrationTicket,
                registrationRecord = opaqueFinish.registrationRecord,
                passwordKeyEnvelope = material.passwordKeyEnvelope.toJson(),
                recoveryKeyEnvelope = material.recoveryKeyEnvelope.toJson(),
                privateProfileEnvelope = material.privateProfileEnvelope.toJson(),
                recoveryPublicKey = recoveryPublicKey,
                phoneSource = "manual",
            )

            privateProfileBytes = profile.toString().toByteArray(StandardCharsets.UTF_8)
            persistAuthenticatedMaterial(account.id, accountMasterKey, privateProfileBytes)
            deviceRegistration.ensureRegistered(account.id)
            syncPushTokenIfAvailable()
            return SkyNativeAuthSession(account, profile, recoveryConfigured = true)
        } catch (error: Exception) {
            http.sessionCookies.clearAccount()
            throw mapError(error)
        } finally {
            masterKey?.fill(0)
            privateProfileBytes?.fill(0)
            pending.dispose()
        }
    }

    suspend fun login(login: String, password: CharArray): SkyNativeAuthSession {
        requireLogin(login)
        requirePassword(password)
        requirePinnedServer()

        val ownedPassword = password.copyOf()
        var masterKey: ByteArray? = null
        var privateProfileBytes: ByteArray? = null
        try {
            val status = api.status()
            if (!status.authenticationConfigured || !status.loginEnabled) {
                throw SkyNativeAuthException("login_unavailable")
            }

            val opaqueStart = OpaqueNative.startLogin(ownedPassword)
            val serverStart = api.startLogin(login, opaqueStart.startLoginRequest)
            OpaqueServerKeyVerifier.requireBuildPinnedKey(serverStart.serverStaticPublicKey)

            val opaqueFinish = OpaqueNative.finishLogin(
                password = ownedPassword,
                clientLoginState = opaqueStart.clientLoginState,
                loginResponse = serverStart.loginResponse,
            ) ?: throw SkyNativeAuthException("opaque_credentials_invalid")
            OpaqueServerKeyVerifier.requireBuildPinnedKey(opaqueFinish.serverStaticPublicKey)

            val authenticated = api.finishLogin(
                loginId = serverStart.loginId,
                finishLoginRequest = opaqueFinish.finishLoginRequest,
            )
            val accountMasterKey = envelopes.restoreMasterKeyFromPassword(
                opaqueExportKey = opaqueFinish.exportKey,
                envelope = SkyEncryptedEnvelope.fromJson(authenticated.passwordKeyEnvelope),
            )
            masterKey = accountMasterKey
            val privateProfile = authenticated.privateProfileEnvelope?.let { encoded ->
                envelopes.decryptPrivateProfile(
                    accountMasterKey,
                    SkyEncryptedEnvelope.fromJson(encoded),
                )
            }
            privateProfileBytes = privateProfile?.toString()?.toByteArray(StandardCharsets.UTF_8)
            persistAuthenticatedMaterial(authenticated.account.id, accountMasterKey, privateProfileBytes)
            deviceRegistration.ensureRegistered(authenticated.account.id)
            syncPushTokenIfAvailable()

            return SkyNativeAuthSession(
                account = authenticated.account,
                privateProfile = privateProfile,
                recoveryConfigured = authenticated.recoveryConfigured,
            )
        } catch (error: Exception) {
            http.sessionCookies.clearAccount()
            throw mapError(error)
        } finally {
            ownedPassword.fill('\u0000')
            masterKey?.fill(0)
            privateProfileBytes?.fill(0)
        }
    }

    suspend fun restoreSession(): SkyNativeAuthSession {
        try {
            val account = api.currentAccount()
            val masterKey = vault.read(account.id, MASTER_KEY_RECORD)
                ?: throw SkyNativeAuthException("account_master_key_missing")
            try {
                if (masterKey.size != 32) throw SkyNativeAuthException("account_master_key_invalid")
                deviceRegistration.ensureRegistered(account.id)
            } finally {
                masterKey.fill(0)
            }
            syncPushTokenIfAvailable()

            val profileBytes = vault.read(account.id, PRIVATE_PROFILE_RECORD)
            val profile = profileBytes?.let {
                try {
                    JSONObject(String(it, StandardCharsets.UTF_8))
                } catch (error: Exception) {
                    throw SkyNativeAuthException("private_profile_local_record_invalid", error)
                } finally {
                    it.fill(0)
                }
            }
            return SkyNativeAuthSession(account, profile, recoveryConfigured = false)
        } catch (error: Exception) {
            throw mapError(error)
        }
    }

    suspend fun logout() {
        try {
            try { pushTokenApi.remove() } catch (_: Exception) {
                // Push cleanup is best-effort; it must not block logout.
            }
            api.logout()
        } catch (error: Exception) {
            http.sessionCookies.clearAccount()
            throw mapError(error)
        }
    }

    private suspend fun syncPushTokenIfAvailable() {
        val token = try {
            fcmTokenProvider.currentTokenOrNull()
        } catch (_: Exception) {
            null
        } ?: return
        try {
            pushTokenApi.register(token)
        } catch (_: Exception) {
            // Authentication must still succeed if Firebase is unavailable.
        }
    }

    private fun persistAuthenticatedMaterial(
        accountId: String,
        masterKey: ByteArray,
        privateProfileBytes: ByteArray?,
    ) {
        if (masterKey.size != 32) throw SkyNativeAuthException("account_master_key_invalid")
        vault.write(accountId, MASTER_KEY_RECORD, masterKey)
        if (privateProfileBytes != null) {
            vault.write(accountId, PRIVATE_PROFILE_RECORD, privateProfileBytes)
        }
    }

    private fun requirePinnedServer() {
        if (!OpaqueServerKeyVerifier.isConfigured()) {
            throw SkyNativeAuthException("opaque_server_key_not_pinned")
        }
    }

    private fun requireLogin(value: String) {
        if (value.isBlank() || value.length > 128 ||
            value.any { it.code < 0x20 || it.code == 0x7f }
        ) throw SkyNativeAuthException("login_format_invalid")
    }

    private fun requireDisplayName(value: String) {
        if (value.isBlank() || value.trim().length > 64 ||
            value.any { it.code < 0x20 || it.code == 0x7f }
        ) throw SkyNativeAuthException("display_name_invalid")
    }

    private fun requirePassword(value: CharArray) {
        if (value.size !in 10..256 || value.any { it == '\u0000' }) {
            throw SkyNativeAuthException("password_policy_rejected")
        }
    }

    private fun mapError(error: Exception): SkyNativeAuthException =
        when (error) {
            is SkyNativeAuthException -> error
            is SkyNetworkException -> SkyNativeAuthException(error.code, error)
            else -> SkyNativeAuthException(
                error.message?.takeIf { it.matches(Regex("^[a-zA-Z0-9_.-]{1,100}$")) }
                    ?: "native_auth_failed",
                error,
            )
        }

    private companion object {
        const val MASTER_KEY_RECORD = "sky-account-master-key-v1"
        const val PRIVATE_PROFILE_RECORD = "sky-private-profile-v1"
    }
}
