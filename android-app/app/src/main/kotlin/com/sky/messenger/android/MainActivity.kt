package com.sky.messenger.android

import android.content.Intent
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        registerPlugin(SkyNativeMlsKeyPlugin::class.java)
        registerPlugin(SkyAudioRoutePlugin::class.java)
        registerPlugin(SkyFirebasePushPlugin::class.java)
        super.onCreate(savedInstanceState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val conversationId = intent.getStringExtra(SkyFirebaseMessagingService.EXTRA_CONVERSATION_ID)
        if (!conversationId.isNullOrBlank() && UUID_PATTERN.matches(conversationId)) {
            SkyFirebasePushPlugin.dispatchNotificationOpened(conversationId)
        }
    }

    companion object {
        private val UUID_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )
    }
}
