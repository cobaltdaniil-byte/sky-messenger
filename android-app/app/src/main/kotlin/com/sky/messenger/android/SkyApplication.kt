package com.sky.messenger.android

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions

class SkyApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        initializeFirebase()
        createMessageNotificationChannel()
    }

    private fun initializeFirebase() {
        val appId = BuildConfig.SKY_FIREBASE_APP_ID.trim()
        val apiKey = BuildConfig.SKY_FIREBASE_API_KEY.trim()
        val projectId = BuildConfig.SKY_FIREBASE_PROJECT_ID.trim()
        val senderId = BuildConfig.SKY_FIREBASE_SENDER_ID.trim()
        if (appId.isEmpty() || apiKey.isEmpty() || projectId.isEmpty() || senderId.isEmpty()) {
            Log.w(TAG, "Firebase client configuration is missing; FCM is disabled for this build.")
            return
        }

        if (FirebaseApp.getApps(this).none { it.name == FirebaseApp.DEFAULT_APP_NAME }) {
            val options = FirebaseOptions.Builder()
                .setApplicationId(appId)
                .setApiKey(apiKey)
                .setProjectId(projectId)
                .setGcmSenderId(senderId)
                .build()
            FirebaseApp.initializeApp(this, options)
        }
    }

    private fun createMessageNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            MESSAGE_CHANNEL_ID,
            "Сообщения",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Новые сообщения в SKY"
            enableVibration(true)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    companion object {
        const val MESSAGE_CHANNEL_ID = "sky_messages_v1"
        private const val TAG = "SKY-FCM"
    }
}
