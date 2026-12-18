plugins {
    id("com.android.application")
}

val opaqueServerPublicKey = System.getenv("VITE_OPAQUE_SERVER_PUBLIC_KEY")?.trim().orEmpty()
require(opaqueServerPublicKey.isEmpty() || opaqueServerPublicKey.matches(Regex("^[A-Za-z0-9_-]+$"))) {
    "The pinned OPAQUE server public key must be canonical Base64URL."
}

val skyReleaseStoreFile = System.getenv("SKY_RELEASE_STORE_FILE")
val skyReleaseStorePassword = System.getenv("SKY_RELEASE_STORE_PASSWORD")
val skyReleaseKeyAlias = System.getenv("SKY_RELEASE_KEY_ALIAS")
val skyReleaseKeyPassword = System.getenv("SKY_RELEASE_KEY_PASSWORD")
val firebaseAppId = System.getenv("SKY_FIREBASE_APP_ID")?.trim().orEmpty()
val firebaseApiKey = System.getenv("SKY_FIREBASE_API_KEY")?.trim().orEmpty()
val firebaseProjectId = System.getenv("SKY_FIREBASE_PROJECT_ID")?.trim().orEmpty()
val firebaseSenderId = System.getenv("SKY_FIREBASE_SENDER_ID")?.trim().orEmpty()
val firebaseDebugAppId = System.getenv("SKY_FIREBASE_DEBUG_APP_ID")?.trim().orEmpty()
val firebaseDebugApiKey = System.getenv("SKY_FIREBASE_DEBUG_API_KEY")?.trim().orEmpty()
val firebaseDebugProjectId = System.getenv("SKY_FIREBASE_DEBUG_PROJECT_ID")?.trim().orEmpty()
val firebaseDebugSenderId = System.getenv("SKY_FIREBASE_DEBUG_SENDER_ID")?.trim().orEmpty()
fun buildConfigString(value: String): String = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

val skyReleaseSigningReady = listOf(
    skyReleaseStoreFile,
    skyReleaseStorePassword,
    skyReleaseKeyAlias,
    skyReleaseKeyPassword
).all { !it.isNullOrBlank() }

android {
    namespace = "com.sky.messenger.android"
    compileSdk = 37

    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        applicationId = "com.sky.messenger.app"
        minSdk = 33
        targetSdk = 37
        versionCode = 1015
        versionName = "2.0.15"
        manifestPlaceholders["appLabel"] = "SKY MESSENGER"
        buildConfigField("String", "OPAQUE_SERVER_PUBLIC_KEY", "\"$opaqueServerPublicKey\"")
        buildConfigField("String", "FIREBASE_APP_ID", buildConfigString(""))
        buildConfigField("String", "FIREBASE_API_KEY", buildConfigString(""))
        buildConfigField("String", "FIREBASE_PROJECT_ID", buildConfigString(""))
        buildConfigField("String", "FIREBASE_SENDER_ID", buildConfigString(""))
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (skyReleaseSigningReady) {
            create("release") {
                storeFile = file(skyReleaseStoreFile!!)
                storePassword = skyReleaseStorePassword
                keyAlias = skyReleaseKeyAlias
                keyPassword = skyReleaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            // Keep diagnostics separate from the user's release installation.
            applicationIdSuffix = ".icetest4"
            versionNameSuffix = "-ice-test-4"
            manifestPlaceholders["appLabel"] = "SKY MESSENGER TEST 4"
            // The test package has its own optional Firebase app ID (package suffix .icetest4).
            buildConfigField("String", "FIREBASE_APP_ID", buildConfigString(firebaseDebugAppId))
            buildConfigField("String", "FIREBASE_API_KEY", buildConfigString(firebaseDebugApiKey))
            buildConfigField("String", "FIREBASE_PROJECT_ID", buildConfigString(firebaseDebugProjectId))
            buildConfigField("String", "FIREBASE_SENDER_ID", buildConfigString(firebaseDebugSenderId))
        }
        release {
            if (skyReleaseSigningReady) {
                signingConfig = signingConfigs.getByName("release")
            }
            isMinifyEnabled = false
            manifestPlaceholders["appLabel"] = "SKY MESSENGER"
            // Production Firebase app is registered for applicationId com.sky.messenger.app.
            buildConfigField("String", "FIREBASE_APP_ID", buildConfigString(firebaseAppId))
            buildConfigField("String", "FIREBASE_API_KEY", buildConfigString(firebaseApiKey))
            buildConfigField("String", "FIREBASE_PROJECT_ID", buildConfigString(firebaseProjectId))
            buildConfigField("String", "FIREBASE_SENDER_ID", buildConfigString(firebaseSenderId))
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

dependencies {
    // The native application intentionally has no Capacitor or WebView dependency.
    implementation("com.google.code.gson:gson:2.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.1")
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
    implementation("com.google.firebase:firebase-messaging")
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    testImplementation("junit:junit:4.13.2")
    // Android org.json is a stub on the host JVM; use the reference implementation for crypto unit tests only.
    testImplementation("org.json:json:20261213")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
}
