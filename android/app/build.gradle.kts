import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

/* Firebase (push) : le plugin ne s'applique que si les fichiers
   google-services.json sont presents — un par app dans src/gestion et
   src/locataire, ou un seul dans app/ qui couvre les deux identifiants.
   Sans eux, l'app se construit et fonctionne, sans notifications push. */
val firebase = file("google-services.json").exists() ||
    (file("src/gestion/google-services.json").exists() && file("src/locataire/google-services.json").exists())
if (firebase) apply(plugin = "com.google.gms.google-services")

/* Signature de publication : une cle par app, chacune celle de sa fiche
   Play Store (hors depot) :
     android/keystore-gestion.properties    (Locamp Gestion)
     android/keystore-locataire.properties  (Mon camping)
   contenant :
     storeFile=/chemin/vers/cle.keystore
     storePassword=…
     keyAlias=…
     keyPassword=…
   Sans ces fichiers, seules les versions de debug se signent. */
fun cle(nom: String) = Properties().apply {
    val f = rootProject.file("keystore-$nom.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val signatures = mapOf("gestion" to cle("gestion"), "locataire" to cle("locataire"))

android {
    namespace = "fr.locamp.app"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "2.2"
    }

    signingConfigs {
        for ((nom, s) in signatures) {
            if (s.isEmpty()) continue
            create(nom) {
                storeFile = file(s.getProperty("storeFile"))
                storePassword = s.getProperty("storePassword")
                keyAlias = s.getProperty("keyAlias")
                keyPassword = s.getProperty("keyPassword")
            }
        }
    }

    /* Deux apps, un seul code : ce qui les distingue vit dans
       src/<variante>/java/.../Configuration.kt et src/<variante>/res. */
    flavorDimensions += "app"
    productFlavors {
        create("gestion") {
            dimension = "app"
            // Meme identifiant que l'app actuelle du Play Store (TWA) :
            // la nouvelle app la remplace par une simple mise a jour.
            applicationId = "locamp.onrender.com"
            // A augmenter a chaque envoi au Play Store.
            versionCode = 102
            versionName = "2.3"
            // Signee avec la cle de sa propre fiche Play Store (le debug garde la cle de debug).
            signingConfigs.findByName("gestion")?.let { signingConfig = it }
            buildConfigField("String", "LOCAMP_URL", "\"https://locamp.fr/\"")
        }
        create("locataire") {
            dimension = "app"
            // Meme identifiant que l'app « portail » actuelle du Play Store (TWA) :
            // la nouvelle app la remplace par une simple mise a jour.
            applicationId = "com.locamp.portail"
            versionCode = 100
            signingConfigs.findByName("locataire")?.let { signingConfig = it }
            buildConfigField("String", "LOCAMP_URL", "\"https://locamp.fr/portail/\"")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }

    // Le pont avec le site (natif.js, natif-portail.js et leurs CSS) est
    // copie depuis backend/public : une seule source pour iOS, Android et web.
    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("pont").get().asFile)
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

val copierPont by tasks.registering(Copy::class) {
    from(rootProject.file("../backend/public")) { include("natif.js", "natif.css") }
    from(rootProject.file("../backend/public/portail")) { include("natif-portail.js", "natif-portail.css") }
    into(layout.buildDirectory.dir("pont"))
}
tasks.named("preBuild") { dependsOn(copierPont) }

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.splashscreen)
    implementation(libs.androidx.swiperefreshlayout)
    // swiperefreshlayout (et Firebase) tirent un ancien Fragment ; les ActivityResult
    // (choix de fichier, permission des notifications) exigent Fragment 1.3+.
    implementation(libs.androidx.fragment)

    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.icons.extended)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)

    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
}
