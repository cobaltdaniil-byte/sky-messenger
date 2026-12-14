package com.sky.messenger.nativeapp

import android.app.Application

class SkyNativeApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        SkyNativeNotificationCenter.createChannels(this)
        SkyNativeFirebaseBootstrap.initialize(this)
    }
}
