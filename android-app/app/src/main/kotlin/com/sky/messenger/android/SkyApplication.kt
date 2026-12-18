package com.sky.messenger.android

import android.app.Application

/** Initializes Firebase in every SKY process, including a process started for a background push. */
class SkyApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        SkyNativeFirebaseMessaging.initialize(this)
    }
}
