package io.github.CyberTimon.RapidRAW

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors

@TauriPlugin
class UpdatesPlugin(activity: Activity) : Plugin(activity) {
  private val host = activity
  private val io = Executors.newSingleThreadExecutor()
  private var releases = emptyList<AndroidRelease>()
  private val apk = File(host.cacheDir, "irris-update.apk")
  @Volatile private var percent = 0
  @Volatile private var cancelled = false

  override fun onDestroy(activity: AppCompatActivity) {
    cancelled = true
    io.shutdownNow()
  }

  @Command
  fun checkReleases(invoke: Invoke) {
    io.execute {
      try {
        apk.delete()
        releases = AndroidRelease.list()
        val installed = host.packageManager.getPackageInfo(host.packageName, 0)
        invoke.resolveObject(mapOf(
          "installed" to installed.code(),
          "versions" to releases.map {
            mapOf("code" to it.code, "version" to it.version, "preview" to it.preview, "notes" to it.notes)
          }
        ))
      } catch (e: Exception) {
        invoke.reject("check")
      }
    }
  }

  // The webview can select an existing release only. URLs, digests and paths stay native.
  private fun release(invoke: Invoke) = releases.single { it.code == invoke.getArgs().getLong("code") }

  @Command
  fun progress(invoke: Invoke) = invoke.resolveObject(percent)

  @Command
  fun cancel(invoke: Invoke) {
    cancelled = true
    invoke.resolve()
  }

  @Command
  fun download(invoke: Invoke) {
    cancelled = false
    percent = 0
    io.execute {
      try {
        val target = release(invoke)
        target.download(apk) {
          if (cancelled) throw CancellationException()
          percent = it
        }
        target.verify(host, apk)
        if (cancelled) throw CancellationException()
        invoke.resolveObject("ready")
      } catch (e: Exception) {
        apk.delete()
        invoke.resolveObject(when {
          cancelled -> "cancelled"
          e is IOException -> "network"
          else -> "invalid"
        })
      }
    }
  }

  private fun allowed() = Build.VERSION.SDK_INT < 26 || host.packageManager.canRequestPackageInstalls()

  @Suppress("DEPRECATION")
  @Command
  fun install(invoke: Invoke) {
    io.execute {
      try {
        // Recheck even after a return from Settings or a cancelled install.
        release(invoke).verify(host, apk)
        host.runOnUiThread {
          try {
            if (!allowed()) {
              val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${host.packageName}"))
              startActivityForResult(invoke, settings, "permissionResult")
            } else {
              val uri = FileProvider.getUriForFile(host, "${host.packageName}.fileprovider", apk)
              val intent = Intent(Intent.ACTION_INSTALL_PACKAGE, uri).apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                putExtra(Intent.EXTRA_RETURN_RESULT, true)
              }
              startActivityForResult(invoke, intent, "installerResult")
            }
          } catch (e: Exception) {
            invoke.reject("installer")
          }
        }
      } catch (e: Exception) {
        apk.delete()
        invoke.resolveObject("invalid")
      }
    }
  }

  @Suppress("UNUSED_PARAMETER")
  @ActivityCallback
  fun permissionResult(invoke: Invoke, result: ActivityResult) {
    if (allowed()) install(invoke) else invoke.resolveObject("permission")
  }

  @ActivityCallback
  fun installerResult(invoke: Invoke, result: ActivityResult) {
    when (result.resultCode) {
      Activity.RESULT_OK -> invoke.resolveObject("installed")
      Activity.RESULT_CANCELED -> invoke.resolveObject("cancelled")
      else -> invoke.reject("installer")
    }
  }
}
