plugins {
    id("com.android.application")
}

val skyBuildNumber = (System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull() ?: 100).coerceAtLeast(1)

android {
    namespace = "com.sky.messenger.android"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.sky.messenger.app"
        minSdk = 33
        targetSdk = 37
        versionCode = skyBuildNumber
        versionName = "0.2.$skyBuildNumber"
        manifestPlaceholders["appLabel"] = "SKY MESSENGER"
    }

    signingConfigs {
        create("skyPersistent") {
            storeFile = file(System.getenv("SKY_ANDROID_KEYSTORE_PATH") ?: "missing-sky-signing-key.p12")
            storeType = "PKCS12"
            storePassword = System.getenv("SKY_ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("SKY_ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("SKY_ANDROID_KEY_PASSWORD")
        }
    }

    buildTypes {
        debug {
            // The one-time .multi package is kept beside the older ephemeral T6
            // install. All future builds use this same package ID and signer.
            applicationIdSuffix = ".multi"
            signingConfig = signingConfigs.getByName("skyPersistent")
            manifestPlaceholders["appLabel"] = "SKY MESSENGER"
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
