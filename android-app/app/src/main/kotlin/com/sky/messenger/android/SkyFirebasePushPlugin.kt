package com.sky.messenger.android

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

@CapacitorPlugin(
    name = "SkyFirebasePush",
    permissions = [
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class SkyFirebasePushPlugin : Plugin() {
    override fun load() {
        activePlugin = this
    }

    override fun handleOnDestroy() {
        if (activePlugin === this) activePlugin = null
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getToken(call: PluginCall) {
        if (FirebaseApp.getApps(context).none { it.name == FirebaseApp.DEFAULT_APP_NAME }) {
            call.reject("Firebase is not configured in this APK", "fcm_not_configured")
            return
        }
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { token ->
                if (token.isNullOrBlank()) {
                    call.reject("Firebase returned an empty registration token", "fcm_token_empty")
                } else {
                    call.resolve(JSObject().put("token", token))
                }
            }
            .addOnFailureListener {
                call.reject("Could not obtain an FCM registration token", "fcm_token_unavailable")
            }
    }

    @PluginMethod
    fun getNotificationPermission(call: PluginCall) {
        call.resolve(JSObject().put("granted", notificationsAllowed()).put("configured", firebaseConfigured()))
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || notificationsAllowed()) {
            call.resolve(JSObject().put("granted", notificationsAllowed()))
            return
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback")
    }

    @PermissionCallback
    private fun notificationPermissionCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", notificationsAllowed()))
    }

    @PluginMethod
    fun getLaunchNotification(call: PluginCall) {
        val intent = activity.intent
        val conversationId = intent.getStringExtra(SkyFirebaseMessagingService.EXTRA_CONVERSATION_ID)
        val messageId = intent.getStringExtra(SkyFirebaseMessagingService.EXTRA_MESSAGE_ID)
        intent.removeExtra(SkyFirebaseMessagingService.EXTRA_CONVERSATION_ID)
        intent.removeExtra(SkyFirebaseMessagingService.EXTRA_MESSAGE_ID)
        val result = JSObject()
        if (!conversationId.isNullOrBlank()) result.put("conversationId", conversationId)
        if (!messageId.isNullOrBlank()) result.put("messageId", messageId)
        call.resolve(result)
    }

    private fun notificationsAllowed(): Boolean {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun firebaseConfigured(): Boolean =
        FirebaseApp.getApps(context).any { it.name == FirebaseApp.DEFAULT_APP_NAME }

    companion object {
        @Volatile
        private var activePlugin: SkyFirebasePushPlugin? = null

        fun dispatchTokenUpdated(token: String) {
            activePlugin?.notifyListeners("tokenReceived", JSObject().put("token", token))
        }

        fun dispatchNotificationOpened(conversationId: String) {
            activePlugin?.notifyListeners(
                "notificationOpened",
                JSObject().put("conversationId", conversationId),
            )
        }
    }
}
