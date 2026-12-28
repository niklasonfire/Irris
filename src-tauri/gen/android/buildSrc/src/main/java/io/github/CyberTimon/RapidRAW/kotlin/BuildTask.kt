import java.io.File
import org.apache.tools.ant.taskdefs.condition.Os
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.logging.LogLevel
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.TaskAction

open class BuildTask : DefaultTask() {
    @Input
    var rootDirRel: String? = null
    @Input
    var target: String? = null
    @Input
    var release: Boolean? = null

    @TaskAction
    fun assemble() {
        // On a fresh CI checkout, tauri android build already built and linked
        // the ARM64 library before starting Gradle. Don't run rustc beside the JVM.
        if (System.getenv("IRRIS_CI_PREBUILT_ARM64") == "true") {
            check(target == "aarch64")
            val profile = if (requireNotNull(release)) "release" else "debug"
            val root = File(project.projectDir, requireNotNull(rootDirRel))
            val built = File(root, "target/aarch64-linux-android/$profile/libirris_lib.so")
            val packaged = File(project.projectDir, "src/main/jniLibs/arm64-v8a/libirris_lib.so")
            check(built.isFile && built.length() > 0 && packaged.canonicalFile == built.canonicalFile) {
                "Missing or mismatched Tauri ARM64 library for $profile"
            }
            logger.lifecycle("Using the ARM64 $profile library from this Tauri build")
            return
        }
        val executable = """npm""";
        try {
            runTauriCli(executable)
        } catch (e: Exception) {
            if (Os.isFamily(Os.FAMILY_WINDOWS)) {
                // Try different Windows-specific extensions
                val fallbacks = listOf(
                    "$executable.exe",
                    "$executable.cmd",
                    "$executable.bat",
                )

                var lastException: Exception = e
                for (fallback in fallbacks) {
                    try {
                        runTauriCli(fallback)
                        return
                    } catch (fallbackException: Exception) {
                        lastException = fallbackException
                    }
                }
                throw lastException
            } else {
                throw e;
            }
        }
    }

    fun runTauriCli(executable: String) {
        val rootDirRel = rootDirRel ?: throw GradleException("rootDirRel cannot be null")
        val target = target ?: throw GradleException("target cannot be null")
        val release = release ?: throw GradleException("release cannot be null")
        val args = listOf("run", "--", "tauri", "android", "android-studio-script");

        project.exec {
            workingDir(File(project.projectDir, rootDirRel))
            executable(executable)
            args(args)
            if (project.logger.isEnabled(LogLevel.DEBUG)) {
                args("-vv")
            } else if (project.logger.isEnabled(LogLevel.INFO)) {
                args("-v")
            }
            if (release) {
                args("--release")
            }
            args(listOf("--target", target))
        }.assertNormalExitValue()
    }
}
