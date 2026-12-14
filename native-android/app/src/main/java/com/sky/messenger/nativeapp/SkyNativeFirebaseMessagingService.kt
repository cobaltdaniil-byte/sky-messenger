package com.sky.messenger.nativeapp

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives data-only FCM wake-up hints. No message plaintext or delivery receipt
 * is accepted from push; the authenticated MLS receive layer must do that work.
 */
class SkyNativeFirebaseMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        if (data["type"] != MESSAGE_WAKEUP_TYPE) return

        val conversationId = data["conversationId"] ?: return
        val messageId = data["messageId"] ?: return
        SkyNativeNotificationCenter(this).showMessageWakeup(
            conversationId = conversationId,
            messageId = messageId,
        )
    }

    private companion object {
        const val MESSAGE_WAKEUP_TYPE = "message"
    }
}
