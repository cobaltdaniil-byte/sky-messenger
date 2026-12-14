package com.sky.messenger.nativeapp

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.sky.messenger.nativeapp.network.SkyApiConfiguration
import com.sky.messenger.nativeapp.network.SkyHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/**
 * Receives data-only FCM wake-up hints. No message plaintext or delivery receipt
 * is accepted from push; the authenticated MLS receive layer must do that work.
 */
class SkyNativeFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        if (token.length !in 20..4096 || !token.all {
                it.isLetterOrDigit() || it == ':' || it == '_' || it == '-'
            }) return
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val http = SkyHttpClient(
                    applicationContext,
                    SkyApiConfiguration.fromBuildConfiguration(),
                )
                SkyNativePushTokenApi(http).register(token)
            } catch (_: Exception) {
                // Login/session restoration retries with the current token.
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        if (data["type"] != MESSAGE_WAKEUP_TYPE) return

        val conversationId = data["conversationId"] ?: return
        val messageId = data["messageId"] ?: return

        // Two grey checks are based on this authenticated device acknowledgement,
        // never on FCM's server-side "message accepted" response.
        runBlocking(Dispatchers.IO) {
            try {
                withTimeout(12_000) {
                    SkyNativeMessagingApi(applicationContext).markDelivered(conversationId, messageId)
                }
            } catch (_: Exception) {
                // Keep the notification useful; opening the chat will reconcile receipts.
            }
        }
        SkyNativeNotificationCenter(this).showMessageWakeup(
            conversationId = conversationId,
            messageId = messageId,
        )
    }

    private companion object {
        const val MESSAGE_WAKEUP_TYPE = "message"
    }
}
