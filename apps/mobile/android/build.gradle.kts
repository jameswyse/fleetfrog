plugins {
    id("com.android.application") version "9.1.0"
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10"
}

android {
    namespace = "dev.fleetfrog.app"
    compileSdk = 36
    defaultConfig {
        applicationId = "dev.fleetfrog.app"
        minSdk = 28
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    sourceSets["main"].res.directories.add("../art")
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation(platform("androidx.compose:compose-bom:2026.03.00"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    implementation(platform("androidx.compose:compose-bom:2026.03.00"))
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core:1.7.8")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.10.0")
    implementation("androidx.browser:browser:1.9.0")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("org.commonmark:commonmark:0.33.0")
    implementation("org.commonmark:commonmark-ext-gfm-tables:0.33.0")
    implementation("org.commonmark:commonmark-ext-gfm-strikethrough:0.33.0")
    implementation("org.commonmark:commonmark-ext-task-list-items:0.33.0")
}

val dashboardResources = layout.buildDirectory.dir("generated/dashboardArt").get().asFile
val dashboardArt = tasks.register<Exec>("dashboardArt") {
    val web = file("../../web")
    inputs.files(web.resolve("mobileArt.ts"), web.resolve("src/ui/agentNames.ts"),
        web.resolve("src/ui/iconLibrary.ts"), web.resolve("package.json"),
        file("../../../packages/protocol/src/domain/agentNames.ts"))
    outputs.dir(dashboardResources)
    workingDir(web)
    commandLine("pnpm", "exec", "node", "mobileArt.ts", dashboardResources)
}

android.sourceSets["main"].resources.directories.add(dashboardResources.path)
tasks.named("preBuild") { dependsOn(dashboardArt) }
