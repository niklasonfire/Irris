package io.github.CyberTimon.RapidRAW

import android.app.Activity
import android.content.Intent
import android.net.Uri
import app.tauri.plugin.Invoke

// All access runs on the activity thread. Never persist an authorization
// code, replay a callback after process death or log a browser URL.
internal object OAuthBrowser {
  private data class Pending(val attempt: String, val state: String, val invoke: Invoke)
  private var pending: Pending? = null

  fun launch(activity: Activity, invoke: Invoke) {
    val args = invoke.getArgs()
    val attempt = args.getString("attempt")
    if (args.optBoolean("cancel")) {
      if (pending?.attempt == attempt) cancel()
      invoke.resolve()
      return
    }
    cancel()
    try {
      val uri = Uri.parse(args.getString("url"))
      require(uri.scheme == "https" || uri.scheme == "http")
      pending = Pending(attempt, args.getString("state"), invoke)
      activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
    } catch (_: Exception) {
      pending = null
      invoke.reject("Cannot open the browser")
    }
  }

  fun receive(intent: Intent) {
    val login = pending ?: return
    val uri = intent.data ?: return
    if (intent.action != Intent.ACTION_VIEW || uri.scheme != "io.github.cybertimon.rapidraw" ||
        uri.encodedAuthority != "oauth" || uri.encodedPath != "/callback" ||
        uri.fragment != null || uri.getQueryParameters("state") != listOf(login.state)) return
    pending = null
    login.invoke.resolveObject(uri.toString())
  }

  fun cancel() {
    val login = pending ?: return
    pending = null
    login.invoke.resolve()
  }
}
