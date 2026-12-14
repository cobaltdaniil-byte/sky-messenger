package com.sky.messenger.nativeapp

import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Obtains the current Firebase registration token after optional bootstrap.
 * The caller must register it with the authenticated, device-bound SKY API;
 * this class never logs the token or sends it to an unverified endpoint.
 */
class SkyNativeFcmTokenProvider(context: Context) {
    private val appContext = context.applicationContext

    suspend fun currentTokenOrNull(): String? {
        val firebaseApp = SkyNativeFirebaseBootstrap.initialize(appContext) ?: return null
        return suspendCancellableCoroutine { continuation ->
            try {
                FirebaseMessaging.getInstance(firebaseApp).token
                    .addOnSuccessListener { token ->
                        if (continuation.isActive) {
                            if (token.isNullOrBlank()) {
                                continuation.resumeWithException(
                                    IllegalStateException("fcm_registration_token_empty"),
                                )
                            } else {
                                continuation.resume(token)
                            }
                        }
                    }
                    .addOnFailureListener {
                        if (continuation.isActive) {
                            continuation.resumeWithException(
                                IllegalStateException("fcm_registration_token_unavailable"),
                            )
                        }
                    }
            } catch (_: Exception) {
                if (continuation.isActive) {
                    continuation.resumeWithException(
                        IllegalStateException("fcm_registration_token_unavailable"),
                    )
                }
            }
        }
    }
}
