plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.flashdrop.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "org.flashdrop.app"
        minSdk = 29 // 29+ lets downloads go through MediaStore, so the app needs NO storage permission
        targetSdk = 35
        versionCode = 1
        versionName = "0.2.0-native-unbuilt"
    }
    buildTypes {
        release { isMinifyEnabled = false }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.documentfile:documentfile:1.0.1")
    testImplementation("junit:junit:4.13.2")
}

// The web app is bundled into the APK so it starts with no network. Build it first (see native/README.md):
//   npm run build        ->  ../../dist  (served under /FlashDrop/, exactly like GitHub Pages)
val copyWebApp by tasks.registering(Copy::class) {
    from(rootProject.file("../../dist"))
    into(layout.projectDirectory.dir("src/main/assets"))
    doFirst {
        require(rootProject.file("../../dist/index.html").exists()) { "Run `npm run build` in the FlashDrop root first (dist/index.html is missing)." }
    }
}
tasks.named("preBuild") { dependsOn(copyWebApp) }
