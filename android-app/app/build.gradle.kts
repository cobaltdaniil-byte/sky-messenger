plugins {
    id("com.android.application")
}

android {
    namespace = "com.sky.messenger.android"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.sky.messenger.app"
        minSdk = 33
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
        manifestPlaceholders["appLabel"] = "SKY"
    }

    buildTypes {
        debug {
            // Each CI run uses a fresh debug signature. A fresh package suffix lets
            // this APK install beside every previous test build without touching its data.
            applicationIdSuffix = ".icetest6update"
            versionNameSuffix = "-test-6-update"
            manifestPlaceholders["appLabel"] = "SKY MESSENGER TEST 6 UPDATE"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.coordinatorlayout:coordinatorlayout:1.3.0")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation(project(":capacitor-android"))
}
