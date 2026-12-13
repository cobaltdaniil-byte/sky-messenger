plugins {
    id("com.android.application")
}

val skyBuildNumber = (System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull() ?: 3).coerceAtLeast(3)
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

    defaultConfig {
        applicationId = "com.sky.messenger.app"
        minSdk = 33
        targetSdk = 37
        versionCode = skyBuildNumber
        versionName = "0.2.$skyBuildNumber"
        manifestPlaceholders["appLabel"] = "SKY MESSENGER"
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
            // Keep the isolated diagnostic install separate from the user's release app.
            applicationIdSuffix = ".multi"
            versionNameSuffix = "-multi"
            manifestPlaceholders["appLabel"] = "SKY MESSENGER TEST"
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
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.coordinatorlayout:coordinatorlayout:1.3.0")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation(project(":capacitor-android"))
}
