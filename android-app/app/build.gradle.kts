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
            // Keep diagnostic APKs side-by-side with the regular SKY app.
            // This avoids replacing an installed app or disturbing its local Keystore/data.
            applicationIdSuffix = ".icetest3"
            versionNameSuffix = "-ice-test"
            manifestPlaceholders["appLabel"] = "SKY MESSENGER TEST"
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
