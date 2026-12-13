package com.sky.messenger.nativeapp.network

import org.json.JSONObject

data class SkyAccount(
    val id: String,
    val name: String,
    val role: String,
    val verified: Boolean,
)

data class SkyAuthRegistrationStart(
    val registrationTicket: String,
    val registrationResponse: String,
    val serverStaticPublicKey: String,
    val firstAccountSetup: Boolean,
    val expiresInSeconds: Long,
)

data class SkyAuthLoginStart(
    val loginId: String,
    val loginResponse: String,
    val serverStaticPublicKey: String,
    val expiresInSeconds: Long,
)

data class SkyAuthLoginFinish(
    val account: SkyAccount,
    val passwordKeyEnvelope: JSONObject,
    val recoveryKeyEnvelope: JSONObject,
    val privateProfileEnvelope: JSONObject?,
    val recoveryConfigured: Boolean,
)

data class SkyAuthStatus(
    val service: String,
    val apiVersion: String,
    val stage: String,
    val authenticationConfigured: Boolean,
    val registrationEnabled: Boolean,
    val loginEnabled: Boolean,
    val privateMessagingEnabled: Boolean,
    val endToEndEncryptionEnabled: Boolean,
    val contactsEnabled: Boolean,
    val callsEnabled: Boolean,
    val botsEnabled: Boolean,
    val storiesEnabled: Boolean,
)

class SkyAuthApi(
    private val http: SkyHttpClient,
) {
    suspend fun status(): SkyAuthStatus {
        val body = http.getJson("/api/v1/status")
        val features = body.optJSONObject("features")
            ?: throw SkyNetworkException("auth_status_features_missing")
        return SkyAuthStatus(
            service = body.requiredString("service"),
            apiVersion = body.requiredString("apiVersion"),
            stage = body.requiredString("stage"),
            authenticationConfigured = body.requiredBoolean("authenticationConfigured"),
            registrationEnabled = features.requiredBoolean("registration"),
            loginEnabled = features.requiredBoolean("authentication"),
            privateMessagingEnabled = features.requiredBoolean("privateMessaging"),
            endToEndEncryptionEnabled = features.requiredBoolean("endToEndEncryption"),
            contactsEnabled = features.requiredBoolean("contacts"),
            callsEnabled = features.requiredBoolean("calls"),
            botsEnabled = features.requiredBoolean("bots"),
            storiesEnabled = features.requiredBoolean("stories"),
        )
    }

    suspend fun startRegistration(
        login: String,
        displayName: String,
        registrationRequest: String,
    ): SkyAuthRegistrationStart {
        val body = http.postJson(
            "/api/v1/auth/registration/start",
            JSONObject()
                .put("login", login)
                .put("displayName", displayName)
                .put("registrationRequest", registrationRequest),
        )
        return SkyAuthRegistrationStart(
            registrationTicket = body.requiredString("registrationTicket"),
            registrationResponse = body.requiredString("registrationResponse"),
            serverStaticPublicKey = body.requiredString("serverStaticPublicKey"),
            firstAccountSetup = body.requiredBoolean("firstAccountSetup"),
            expiresInSeconds = body.requiredLong("expiresInSeconds"),
        )
    }

    suspend fun finishRegistration(
        registrationTicket: String,
        registrationRecord: String,
        passwordKeyEnvelope: JSONObject,
        recoveryKeyEnvelope: JSONObject,
        privateProfileEnvelope: JSONObject,
        recoveryPublicKey: String,
        phoneSource: String,
    ): SkyAccount {
        require(phoneSource == "manual" || phoneSource == "android_hint")
        val body = http.postJson(
            "/api/v1/auth/registration/finish",
            JSONObject()
                .put("registrationTicket", registrationTicket)
                .put("registrationRecord", registrationRecord)
                .put("passwordKeyEnvelope", passwordKeyEnvelope)
                .put("recoveryKeyEnvelope", recoveryKeyEnvelope)
                .put("privateProfileEnvelope", privateProfileEnvelope)
                .put("recoveryPublicKey", recoveryPublicKey)
                .put("phoneSource", phoneSource),
        )
        if (!body.optBoolean("ok", false)) throw SkyNetworkException("registration_not_confirmed")
        val account = body.optJSONObject("account")?.toSkyAccount()
            ?: throw SkyNetworkException("registration_account_missing")
        http.sessionCookies.activateAccount(account.id)
        return account
    }

    suspend fun startLogin(
        login: String,
        startLoginRequest: String,
    ): SkyAuthLoginStart {
        val body = http.postJson(
            "/api/v1/auth/login/start",
            JSONObject()
                .put("login", login)
                .put("startLoginRequest", startLoginRequest),
        )
        return SkyAuthLoginStart(
            loginId = body.requiredString("loginId"),
            loginResponse = body.requiredString("loginResponse"),
            serverStaticPublicKey = body.requiredString("serverStaticPublicKey"),
            expiresInSeconds = body.requiredLong("expiresInSeconds"),
        )
    }

    suspend fun finishLogin(
        loginId: String,
        finishLoginRequest: String,
    ): SkyAuthLoginFinish {
        val body = http.postJson(
            "/api/v1/auth/login/finish",
            JSONObject()
                .put("loginId", loginId)
                .put("finishLoginRequest", finishLoginRequest),
        )
        val account = body.optJSONObject("account")?.toSkyAccount()
            ?: throw SkyNetworkException("login_account_missing")
        http.sessionCookies.activateAccount(account.id)
        return SkyAuthLoginFinish(
            account = account,
            passwordKeyEnvelope = body.optJSONObject("passwordKeyEnvelope")
                ?: body.optString("passwordKeyEnvelope").toJSONObjectOrThrow("password_key_envelope"),
            recoveryKeyEnvelope = body.optJSONObject("recoveryKeyEnvelope")
                ?: body.optString("recoveryKeyEnvelope").toJSONObjectOrThrow("recovery_key_envelope"),
            privateProfileEnvelope = when {
                body.optJSONObject("privateProfileEnvelope") != null -> body.optJSONObject("privateProfileEnvelope")
                body.optString("privateProfileEnvelope").isNotBlank() ->
                    body.optString("privateProfileEnvelope").toJSONObjectOrThrow("private_profile_envelope")
                else -> null
            },
            recoveryConfigured = body.requiredBoolean("recoveryConfigured"),
        )
    }

    suspend fun currentAccount(): SkyAccount {
        val body = http.getJson("/api/v1/auth/me")
        return body.optJSONObject("account")?.toSkyAccount()
            ?: throw SkyNetworkException("current_account_missing")
    }

    suspend fun logout() {
        val body = http.postJson("/api/v1/auth/logout", JSONObject())
        if (!body.optBoolean("ok", false)) throw SkyNetworkException("logout_not_confirmed")
        http.sessionCookies.clearAccount()
    }
}

private fun JSONObject.requiredString(key: String): String {
    val value = optString(key)
    if (value.isBlank()) throw SkyNetworkException("api_field_missing_$key")
    return value
}

private fun JSONObject.requiredBoolean(key: String): Boolean {
    if (!has(key) || isNull(key)) throw SkyNetworkException("api_field_missing_$key")
    return getBoolean(key)
}

private fun JSONObject.requiredLong(key: String): Long {
    val value = optLong(key, -1L)
    if (value < 0L) throw SkyNetworkException("api_field_invalid_$key")
    return value
}

private fun JSONObject.toSkyAccount(): SkyAccount {
    val id = requiredString("id")
    if (!Regex("^(?:1|[0-9]{9})$").matches(id)) {
        throw SkyNetworkException("api_account_id_invalid")
    }
    val role = requiredString("role")
    if (role !in setOf("owner", "admin", "moderator", "support", "user")) {
        throw SkyNetworkException("api_account_role_invalid")
    }
    return SkyAccount(
        id = id,
        name = requiredString("name"),
        role = role,
        verified = requiredBoolean("verified"),
    )
}

private fun String.toJSONObjectOrThrow(field: String): JSONObject =
    try {
        JSONObject(this)
    } catch (error: Exception) {
        throw SkyNetworkException("api_field_invalid_$field", cause = error)
    }
