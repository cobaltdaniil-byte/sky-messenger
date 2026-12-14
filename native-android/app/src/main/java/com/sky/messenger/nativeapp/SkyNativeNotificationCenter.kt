package com.sky.messenger.nativeapp

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * Native Android notification channels for incoming calls and messages.
 *
 * Message notifications are fed by the authenticated/decrypted message layer;
 * the class deliberately has no access to Android Contacts or phone numbers.
 */
class SkyNativeNotificationCenter(context: Context) {
    private val appContext = context.applicationContext
    private val manager = appContext.getSystemService(NotificationManager::class.java)

    init {
        createChannels(appContext)
    }

    fun showIncomingCall(callId: String, callerDisplayName: String): Boolean {
        if (callId.isBlank()) return false
        val caller = safeLabel(callerDisplayName, "Неизвестный контакт")
        val notification = Notification.Builder(appContext, CHANNEL_CALLS)
            .setSmallIcon(android.R.drawable.ic_menu_call)
            .setContentTitle("Входящий звонок")
            .setContentText(caller)
            .setStyle(Notification.BigTextStyle().bigText(caller))
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(
                Notification.Builder(appContext, CHANNEL_CALLS)
                    .setSmallIcon(android.R.drawable.ic_menu_call)
                    .setContentTitle("SKY")
                    .setContentText("Входящий звонок")
                    .build(),
            )
            .setContentIntent(openAppIntent(TYPE_CALL, callId, callId.hashCode()))
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .build()
        return post(notification, callNotificationId(callId))
    }

    fun clearIncomingCall(callId: String) {
        if (callId.isNotBlank()) manager.cancel(callNotificationId(callId))
    }

    /**
     * Call only after an incoming message has been authenticated and decrypted.
     * The preview is optional; when omitted, only the sender and generic label show.
     */
    fun showNewMessage(
        conversationId: String,
        messageId: String,
        senderDisplayName: String,
        preview: String? = null,
    ): Boolean {
        if (conversationId.isBlank() || messageId.isBlank()) return false
        val sender = safeLabel(senderDisplayName, "Новое сообщение")
        val body = preview
            ?.replace(Regex("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]"), "")
            ?.trim()
            ?.take(240)
            ?.takeIf { it.isNotBlank() }
            ?: "Новое сообщение"

        val notification = Notification.Builder(appContext, CHANNEL_MESSAGES)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle(sender)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(
                Notification.Builder(appContext, CHANNEL_MESSAGES)
                    .setSmallIcon(android.R.drawable.ic_dialog_email)
                    .setContentTitle("SKY")
                    .setContentText("Новое сообщение")
                    .build(),
            )
            .setContentIntent(openAppIntent(TYPE_MESSAGE, conversationId, messageId.hashCode()))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .build()
        return post(notification, messageNotificationId(messageId))
    }

    /**
     * A data-only FCM wake-up hint. It intentionally displays no message body and
     * does not count as a delivery receipt: delivery is confirmed only after the
     * authenticated message receiver has fetched and accepted the ciphertext.
     */
    fun showMessageWakeup(conversationId: String, messageId: String): Boolean {
        if (!isSafeNotificationId(conversationId) || !isSafeNotificationId(messageId)) return false
        val notification = Notification.Builder(appContext, CHANNEL_MESSAGES)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle("SKY")
            .setContentText("Новое сообщение")
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(
                Notification.Builder(appContext, CHANNEL_MESSAGES)
                    .setSmallIcon(android.R.drawable.ic_dialog_email)
                    .setContentTitle("SKY")
                    .setContentText("Новое сообщение")
                    .build(),
            )
            .setContentIntent(openAppIntent(TYPE_MESSAGE, conversationId, messageId.hashCode()))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .build()
        return post(notification, messageNotificationId(messageId))
    }

    private fun isSafeNotificationId(value: String): Boolean =
        value.length in 1..128 && value.all { it.isLetterOrDigit() || it in "._:-" }

    private fun post(notification: Notification, id: Int): Boolean {
        return try {
            manager.notify(id, notification)
            true
        } catch (_: SecurityException) {
            // Android 13+ notification permission may be denied by the user.
            false
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun openAppIntent(type: String, targetId: String, requestCode: Int): PendingIntent {
        val intent = Intent(appContext, MainActivity::class.java).apply {
            action = ACTION_OPEN_NOTIFICATION
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_NOTIFICATION_TYPE, type)
            putExtra(EXTRA_NOTIFICATION_TARGET, targetId)
        }
        return PendingIntent.getActivity(
            appContext,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun callNotificationId(callId: String): Int = 0x534B0000 or (callId.hashCode() and 0x0000FFFF)
    private fun messageNotificationId(messageId: String): Int = 0x534D0000 or (messageId.hashCode() and 0x0000FFFF)

    private fun safeLabel(value: String, fallback: String): String =
        value.replace(Regex("[\\r\\n\\t]"), " ").trim().take(80).ifBlank { fallback }

    companion object {
        const val CHANNEL_CALLS = "sky_incoming_calls"
        const val CHANNEL_MESSAGES = "sky_messages"
        const val ACTION_OPEN_NOTIFICATION = "com.sky.messenger.nativeapp.OPEN_NOTIFICATION"
        const val EXTRA_NOTIFICATION_TYPE = "sky.notification.type"
        const val EXTRA_NOTIFICATION_TARGET = "sky.notification.target"

        private const val TYPE_CALL = "call"
        private const val TYPE_MESSAGE = "message"

        fun createChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(NotificationManager::class.java)
            val calls = NotificationChannel(
                CHANNEL_CALLS,
                "Входящие звонки",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Уведомления о входящих аудиозвонках SKY"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 350, 180, 350)
                setShowBadge(true)
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            }
            val messages = NotificationChannel(
                CHANNEL_MESSAGES,
                "Новые сообщения",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "Уведомления о новых сообщениях SKY"
                enableVibration(true)
                setShowBadge(true)
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            }
            manager.createNotificationChannels(listOf(calls, messages))
        }
    }
}
