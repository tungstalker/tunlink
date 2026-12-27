plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val cliVersionCode = (project.findProperty("tunlinkVersionCode") as? String)?.toIntOrNull() ?: 204
val cliVersionName = (project.findProperty("tunlinkVersionName") as? String)?.takeIf { it.isNotBlank() } ?: "0.9.0-rust"

val ksPath = System.getenv("TUNLINK_KEYSTORE_PATH") ?: ""
val ksFile = when {
    ksPath.isNotBlank() -> file(ksPath)
    file("tunlink-release.jks").exists() -> file("tunlink-release.jks")
    else -> rootProject.file("tunlink-release.jks")
}
val hasReleaseKeystore = ksFile.exists()

android {
    namespace = "com.tunlink.agent"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.tunlink.agent"
        minSdk = 24
        targetSdk = 34
        versionCode = cliVersionCode
        versionName = cliVersionName

        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = ksFile
                storePassword = System.getenv("TUNLINK_KEYSTORE_PASS") ?: "tunlink123"
                keyAlias = System.getenv("TUNLINK_KEY_ALIAS") ?: "tunlink"
                keyPassword = System.getenv("TUNLINK_KEY_PASS") ?: (System.getenv("TUNLINK_KEYSTORE_PASS") ?: "tunlink123")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}
