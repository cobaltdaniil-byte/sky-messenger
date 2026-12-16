package com.sky.messenger.android

/** Maps compact, durable quarantine codes to stable user-visible error identifiers. */
internal object SkyNativeMlsCredentialValidationFailure {
    fun fromStored(code: String?): String = when (code) {
        "credential_rejected" -> "mls_credential_rejected"
        "delivery_sender_mismatch" -> "mls_delivery_sender_mismatch"
        else -> "mls_credential_rejected"
    }
}
