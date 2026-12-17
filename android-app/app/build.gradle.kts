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
        versionCode = 204
        versionName = "2.0.4"
        manifestPlaceholders["appLabel"] = "SKY MESSENGER"
        buildConfigField("String", "OPAQUE_SERVER_PUBLIC_KEY", "\"$opaqueServerPublicKey\"")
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
        }
        release {
            if (skyReleaseSigningReady) {
                signingConfig = signingConfigs.getByName("release")
            }
            isMinifyEnabled = false
            manifestPlaceholders["appLabel"] = "SKY MESSENGER"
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
    testImplementation("junit:junit:4.13.2")
    // Android org.json is a stub on the host JVM; use the reference implementation for crypto unit tests only.
    testImplementation("org.json:json:20261213")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
}
