package com.sky.messenger.keystorepoc

import android.os.Bundle
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(SkyNativeMlsKeyPlugin::class.java)
        registerPlugin(SkyAudioRoutePlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
