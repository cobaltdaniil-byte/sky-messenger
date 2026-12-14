plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val nativeVersionCode = (System.getenv("SKY_NATIVE_VERSION_CODE")?.toIntOrNull() ?: 1000)
    .coerceAtLeast(1000)
val skyApiBaseUrl = (System.getenv("SKY_API_BASE_URL") ?: "https://sky-messenger.sky-messenger.workers.dev")
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
val opaqueServerPublicKey = (System.getenv("SKY_OPAQUE_SERVER_PUBLIC_KEY") ?: "")
    .trim()
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
val firebaseAppId = (System.getenv("SKY_FIREBASE_APP_ID") ?: "")
    .trim()
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
val firebaseApiKey = (System.getenv("SKY_FIREBASE_API_KEY") ?: "")
    .trim()
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
val firebaseProjectId = (System.getenv("SKY_FIREBASE_PROJECT_ID") ?: "")
    .trim()
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
val firebaseSenderId = (System.getenv("SKY_FIREBASE_SENDER_ID") ?: "")
    .trim()
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")

android {
    namespace = "com.sky.messenger.nativeapp"
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        // Reserved to replace the frozen 1.4.4 app as an in-place update only
        // after migration and end-to-end gates pass.
        applicationId = "com.sky.messenger.app.multi"
        minSdk = 33
        targetSdk = 37
        versionCode = nativeVersionCode
        versionName = "2.0.2"
        buildConfigField("String", "SKY_API_BASE_URL", "\"$skyApiBaseUrl\"")
        buildConfigField("String", "SKY_OPAQUE_SERVER_PUBLIC_KEY", "\"$opaqueServerPublicKey\"")
        buildConfigField("String", "SKY_FIREBASE_APP_ID", "\"$firebaseAppId\"")
        buildConfigField("String", "SKY_FIREBASE_API_KEY", "\"$firebaseApiKey\"")
        buildConfigField("String", "SKY_FIREBASE_PROJECT_ID", "\"$firebaseProjectId\"")
        buildConfigField("String", "SKY_FIREBASE_SENDER_ID", "\"$firebaseSenderId\"")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        create("skyPersistent") {
            val keystorePath = System.getenv("SKY_ANDROID_KEYSTORE_PATH")
            storeFile = if (keystorePath.isNullOrBlank()) {
                file("missing-sky-signing-key.p12")
            } else {
                file(keystorePath)
            }
            storeType = "PKCS12"
            storePassword = System.getenv("SKY_ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("SKY_ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("SKY_ANDROID_KEY_PASSWORD")
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("skyPersistent")
        }
        release {
            isMinifyEnabled = true
            signingConfig = signingConfigs.getByName("skyPersistent")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    // Native libwebrtc AAR; supports Android audio capture, ICE, DTLS-SRTP and hardware routing.
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("com.googlecode.libphonenumber:libphonenumber:9.0.45")
    implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
    implementation("com.google.firebase:firebase-messaging")

    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
