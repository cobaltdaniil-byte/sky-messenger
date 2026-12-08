plugins {
    id("com.android.application")
}

android {
    namespace = "com.sky.messenger.keystorepoc"
    compileSdk = 37

    defaultConfig {
        // Side-by-side package keeps the previously tested standalone APK and its data intact.
        applicationId = "com.sky.messenger.keystorepoc.bridge"
        minSdk = 33
        targetSdk = 37
        versionCode = 2
        versionName = "0.2.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

dependencies {
    implementation(project(":capacitor-android"))
}
