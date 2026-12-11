plugins {
    id("com.android.application")
}

android {
    namespace = "com.sky.messenger.keystorepoc"
    compileSdk = 37

    defaultConfig {
        // Unique package lets the strict Delete proof run beside the earlier bridge POC without touching its saved identity.
        applicationId = "com.sky.messenger.keystorepoc.deleteproof"
        minSdk = 33
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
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
