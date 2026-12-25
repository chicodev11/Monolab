plugins {
    id("fabric-loom") version "1.17.20"
    java
}

val mc: String = (findProperty("seMc") as String?) ?: "1.21.1"
val bridge: String = (findProperty("seBridge") as String?) ?: "mc1_21"
val named = mc.startsWith("26")
val loaderVersion: String = (findProperty("seLoader") as String?) ?: "0.19.3"
val apiVersion: String = (findProperty("seFabricApi") as String?) ?: "0.116.15+1.21.1"

version = property("seAddonVersion") as String
group = "cc.mnlab"

base {
    archivesName = "Monolab-fabric-$mc"
}

repositories {
    maven("https://maven.fabricmc.net/") { name = "Fabric" }
    mavenCentral()
}

dependencies {
    minecraft("com.mojang:minecraft:$mc")
    if (named) {
        mappings("net.fabricmc:intermediary:0.0.0:v2")
    } else {
        mappings(loom.officialMojangMappings())
    }
    compileOnly("io.github.llamalad7:mixinextras-common:0.5.0")
    modImplementation("net.fabricmc:fabric-loader:$loaderVersion")
    if (named) {
        compileOnly("net.fabricmc.fabric-api:fabric-api:$apiVersion")
    } else {
        modImplementation("net.fabricmc.fabric-api:fabric-api:$apiVersion")
    }
}

sourceSets {
    named("main") {
        java.srcDir(rootProject.file("addon/shared"))
        java.srcDir(rootProject.file("addon/brigadier"))
        java.srcDir(rootProject.file("addon/mojang"))
        java.srcDir(rootProject.file("addon/bridge/$bridge"))
        java.srcDir(rootProject.file("addon/blast/${if (bridge == "mc1_21") "old" else "new"}"))
        java.srcDir(rootProject.file("addon/fabric/chunks/${if (named) "new" else "old"}"))
        resources.srcDir(rootProject.file("addon/mojang-resources"))
    }
}

val javaLevel = if (named) 25 else 21

java {
    val level = JavaVersion.toVersion(javaLevel)
    sourceCompatibility = level
    targetCompatibility = level
    toolchain.languageVersion = JavaLanguageVersion.of(level.majorVersion)
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
}

tasks.processResources {
    inputs.property("version", project.version)
    inputs.property("mc", mc)
    inputs.property("java", javaLevel)
    from(rootProject.file("addon/paper/resources/history.sql"))
    filesMatching("monolab.mixins.json") {
        expand("java" to javaLevel)
    }
    filesMatching("fabric.mod.json") {
        expand("version" to project.version, "mc" to mc)
    }
}
