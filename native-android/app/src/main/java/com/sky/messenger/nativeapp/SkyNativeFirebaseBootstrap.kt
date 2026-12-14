package com.sky.messenger.nativeapp

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.sky.messenger.nativeapp.BuildConfig

/**
 * Initializes the default Firebase app only when all public Android client
 * options were supplied by the build environment. Missing config is not fatal.
 */
object SkyNativeFirebaseBootstrap {
    fun initialize(context: Context): FirebaseApp? {
        val appContext = context.applicationContext
        FirebaseApp.getApps(appContext)
            .firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }
            ?.let { return it }

        val appId = BuildConfig.SKY_FIREBASE_APP_ID.trim()
        val apiKey = BuildConfig.SKY_FIREBASE_API_KEY.trim()
        val projectId = BuildConfig.SKY_FIREBASE_PROJECT_ID.trim()
        val senderId = BuildConfig.SKY_FIREBASE_SENDER_ID.trim()
        if (appId.isEmpty() || apiKey.isEmpty() || projectId.isEmpty() || senderId.isEmpty()) {
            return null
        }

        return try {
            FirebaseApp.initializeApp(
                appContext,
                FirebaseOptions.Builder()
                    .setApplicationId(appId)
                    .setApiKey(apiKey)
                    .setProjectId(projectId)
                    .setGcmSenderId(senderId)
                    .build(),
            )
        } catch (_: IllegalStateException) {
            FirebaseApp.getApps(appContext)
                .firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
