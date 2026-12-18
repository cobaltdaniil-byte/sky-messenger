plugins {
    id("com.android.application")
}

val skyFirebaseAppId = providers.environmentVariable("SKY_FIREBASE_APP_ID").orElse("").get()
val skyFirebaseApiKey = providers.environmentVariable("SKY_FIREBASE_API_KEY").orElse("").get()
val skyFirebaseProjectId = providers.environmentVariable("SKY_FIREBASE_PROJECT_ID").orElse("").get()
val skyFirebaseSenderId = providers.environmentVariable("SKY_FIREBASE_SENDER_ID").orElse("").get()

fun buildConfigString(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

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
        buildConfigField("String", "SKY_FIREBASE_APP_ID", buildConfigString(skyFirebaseAppId))
        buildConfigField("String", "SKY_FIREBASE_API_KEY", buildConfigString(skyFirebaseApiKey))
        buildConfigField("String", "SKY_FIREBASE_PROJECT_ID", buildConfigString(skyFirebaseProjectId))
        buildConfigField("String", "SKY_FIREBASE_SENDER_ID", buildConfigString(skyFirebaseSenderId))
    }

    buildTypes {
        debug {
            // Each CI run uses a fresh debug signature. A fresh package suffix lets
            // this APK install beside every previous test build without touching its data.
            applicationIdSuffix = ".icetest4"
            versionNameSuffix = "-ice-test-4"
            manifestPlaceholders["appLabel"] = "SKY MESSENGER TEST 4"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

buildFeatures {
    buildConfig = true
}

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
    implementation("com.google.firebase:firebase-messaging")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.coordinatorlayout:coordinatorlayout:1.3.0")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation(project(":capacitor-android"))
}
