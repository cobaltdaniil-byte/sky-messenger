package com.sky.messenger.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.graphics.Bitmap
import android.graphics.Canvas
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.Executors

/**
 * Native FCM integration for the VDS data-only payload.
 * Message text and ciphertext never travel through Firebase.
 */
internal object SkyNativeFirebaseMessaging {
    private const val DEFAULT_APP_NAME = "[DEFAULT]"
    private const val CHANNEL_ID = "sky_messages_v1"
    private val worker = Executors.newSingleThreadExecutor()

    fun isConfigured(): Boolean =
        BuildConfig.FIREBASE_APP_ID.isNotBlank() &&
            BuildConfig.FIREBASE_API_KEY.isNotBlank() &&
            BuildConfig.FIREBASE_PROJECT_ID.isNotBlank() &&
            BuildConfig.FIREBASE_SENDER_ID.isNotBlank()

    @Synchronized
    private fun firebaseApp(context: Context): FirebaseApp? {
        if (!isConfigured()) return null
        return try {
            FirebaseApp.getApps(context).firstOrNull { it.name == DEFAULT_APP_NAME }
                ?: FirebaseApp.initializeApp(
                    context,
                    FirebaseOptions.Builder()
                        .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                        .setApiKey(BuildConfig.FIREBASE_API_KEY)
                        .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
                        .setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID)
                        .build(),
                )
        } catch (_: Exception) {
            null
        }
    }

    /** Initialize the default Firebase app before Android starts the background FCM service. */
    private const val STATUS_PREFS = "sky_native_push_status_v1"
    private const val STATUS_KEY = "registration_status"
    private const val LAST_RECEIVED_KEY = "last_received_at"

    private fun saveStatus(context: Context, status: String) {
        context.applicationContext.getSharedPreferences(STATUS_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(STATUS_KEY, status)
            .apply()
    }

    fun statusLabel(context: Context): String {
        val prefs = context.applicationContext.getSharedPreferences(STATUS_PREFS, Context.MODE_PRIVATE)
        val state = when (prefs.getString(STATUS_KEY, "not_started")) {
            "not_configured" -> "Firebase не настроен в APK"
            "ready" -> "Firebase запущен, токен ещё не зарегистрирован"
            "registering" -> "Регистрируем push-токен на сервере"
            "registered" -> "Push-токен зарегистрирован на сервере"
            "token_error" -> "Firebase не смог получить push-токен"
            "server_error" -> "Сервер не принял push-токен"
            else -> "Ожидаем инициализацию Firebase"
        }
        val permissionGranted = Build.VERSION.SDK_INT < 33 ||
            context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
        val permission = if (permissionGranted) {
            "разрешение Android выдано"
        } else {
            "уведомления запрещены в Android"
        }
        val lastReceivedAt = prefs.getLong(LAST_RECEIVED_KEY, 0L)
        val lastReceived = if (lastReceivedAt > 0L) {
            "последний push " + java.text.SimpleDateFormat(
                "HH:mm dd.MM",
                java.util.Locale.getDefault(),
            ).format(java.util.Date(lastReceivedAt))
        } else {
            "push ещё не приходил"
        }
        return "$state · $permission · $lastReceived"
    }

    fun recordReceived(context: Context) {
        context.applicationContext.getSharedPreferences(STATUS_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putLong(LAST_RECEIVED_KEY, System.currentTimeMillis())
            .apply()
    }

    fun initialize(context: Context) {
        val app = firebaseApp(context.applicationContext)
        if (app == null) {
            saveStatus(context, "not_configured")
        } else {
            val current = context.applicationContext
                .getSharedPreferences(STATUS_PREFS, Context.MODE_PRIVATE)
                .getString(STATUS_KEY, "not_started")
            if (current == "not_started" || current == "not_configured") {
                saveStatus(context, "ready")
            }
        }
        ensureChannel(context.applicationContext)
    }

    fun register(context: Context, accountPublicId: String) {
        val app = firebaseApp(context.applicationContext)
        if (app == null) {
            saveStatus(context, "not_configured")
            return
        }
        saveStatus(context, "registering")
        FirebaseMessaging.getInstance(app).token
            .addOnSuccessListener { token ->
                if (token.isNullOrBlank()) {
                    saveStatus(context, "token_error")
                    return@addOnSuccessListener
                }
                worker.execute {
                    try {
                        SkyNativeDeviceRegistrationRepository(context.applicationContext)
                            .registerPushToken(accountPublicId, token)
                        saveStatus(context, "registered")
                    } catch (_: Exception) {
                        saveStatus(context, "server_error")
                    }
                }
            }
            .addOnFailureListener {
                saveStatus(context, "token_error")
            }
    }

    fun refreshFromStoredSession(context: Context, refreshedToken: String) {
        if (refreshedToken.isBlank()) return
        saveStatus(context, "registering")
        worker.execute {
            try {
                val account = SkyNativeAuthRepository(context.applicationContext).currentAccount()
                    ?: return@execute
                SkyNativeDeviceRegistrationRepository(context.applicationContext)
                    .registerPushToken(account.id, refreshedToken)
                saveStatus(context, "registered")
            } catch (_: Exception) {
                saveStatus(context, "server_error")
            }
        }
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "Сообщения SKY",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Уведомления о новых сообщениях"
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            },
        )
    }

    /**
     * Render the app's adaptive launcher icon for the large notification artwork.
     * This keeps the full official SKY logo (blue/purple background and dove) in the notification shade.
     */
    private fun appBrandIcon(context: Context): Bitmap? {
        return try {
            val drawable = context.packageManager.getApplicationIcon(context.packageName)
            val size = (64f * context.resources.displayMetrics.density).toInt().coerceAtLeast(64)
            Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888).also { bitmap ->
                drawable.setBounds(0, 0, size, size)
                drawable.draw(Canvas(bitmap))
            }
        } catch (_: Exception) {
            null
        }
    }

    fun showMessageNotification(context: Context, conversationId: String, messageId: String) {
        if (!UUID_PATTERN.matches(conversationId) || !UUID_PATTERN.matches(messageId)) return
        ensureChannel(context)
        val intent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_OPEN_CONVERSATION
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_PUSH_CONVERSATION_ID, conversationId)
            putExtra(MainActivity.EXTRA_PUSH_MESSAGE_ID, messageId)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            conversationId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val notification = builder
            .setSmallIcon(R.drawable.ic_notification_sky)
            .setLargeIcon(appBrandIcon(context))
            .setContentTitle("SKY")
            .setContentText("Новое сообщение")
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setPriority(Notification.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        try {
            manager.notify(conversationId.hashCode(), notification)
        } catch (_: SecurityException) {
            // Android 13+ can block notifications until permission is granted.
        }
    }

    private val UUID_PATTERN = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
    )
    const val ACTION_OPEN_CONVERSATION = "com.sky.messenger.android.OPEN_CONVERSATION"
}

class SkyNativeFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        SkyNativeFirebaseMessaging.refreshFromStoredSession(applicationContext, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        if (data["type"] != "message") return
        val conversationId = data["conversationId"] ?: return
        val messageId = data["messageId"] ?: return
        if (!UUID_PATTERN.matches(conversationId) || !UUID_PATTERN.matches(messageId)) return
        SkyNativeFirebaseMessaging.recordReceived(applicationContext)

        if (MainActivity.isInForeground) {
            sendBroadcast(
                Intent(MainActivity.ACTION_FOREGROUND_MESSAGE)
                    .setPackage(packageName)
                    .putExtra(MainActivity.EXTRA_PUSH_CONVERSATION_ID, conversationId)
                    .putExtra(MainActivity.EXTRA_PUSH_MESSAGE_ID, messageId),
            )
        } else {
            // Background delivery keeps the normal system notification behavior.
            SkyNativeFirebaseMessaging.showMessageNotification(this, conversationId, messageId)
        }
        deliveryWorker.execute {
            try {
                SkyNativeMessagingRepository(this)
                    .markMessageDelivered(conversationId, messageId)
            } catch (_: Exception) {
                // Reconciliation on next app open is authoritative.
            }
        }
    }

    private companion object {
        val UUID_PATTERN = Regex(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
        )
        val deliveryWorker = Executors.newSingleThreadExecutor()
    }
}
