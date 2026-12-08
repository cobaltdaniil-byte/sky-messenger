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
    // Match the explicit app-level AndroidX dependencies from Capacitor 9.1.1's official template.
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.coordinatorlayout:coordinatorlayout:1.3.0")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation(project(":capacitor-android"))
}
