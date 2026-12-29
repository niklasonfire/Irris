package io.github.CyberTimon.RapidRAW

import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // Match --color-panel behind the system navigation.
  private val safeMarginBackgroundColor = Color.rgb(28, 28, 28)
  private var webView: WebView? = null

  private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
  private val changes = object : ConnectivityManager.NetworkCallback() {
    private var allowed = false

    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
      changed(caps.unmeteredWifi())
    }

    override fun onLost(network: Network) = changed(false)

    private fun changed(next: Boolean) {
      if (next == allowed) return
      allowed = next
      runOnUiThread {
        webView?.evaluateJavascript("window.dispatchEvent(new Event('irris-network'))", null)
      }
    }
  }

  override fun onStart() {
    super.onStart()
    connectivity.registerDefaultNetworkCallback(changes)
  }

  override fun onStop() {
    connectivity.unregisterNetworkCallback(changes)
    super.onStop()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    val darkPanel = SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(statusBarStyle = darkPanel, navigationBarStyle = darkPanel)
    super.onCreate(savedInstanceState)

    val rootView: View = findViewById(android.R.id.content)
    rootView.setBackgroundColor(safeMarginBackgroundColor)

    ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
      val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val bottomPadding = if (insets.isVisible(WindowInsetsCompat.Type.ime())) {
        ime.bottom
      } else {
        systemBars.bottom
      }

      view.setPadding(
        systemBars.left,
        systemBars.top,
        systemBars.right,
        bottomPadding
      )

      // The WebView already lies inside the safe area. Avoid applying these insets again in CSS.
      WindowInsetsCompat.CONSUMED
    }

    ViewCompat.requestApplyInsets(rootView)
  }

  override fun onTrimMemory(level: Int) {
    super.onTrimMemory(level)
    webView?.evaluateJavascript("window.dispatchEvent(new Event('irris-trim-memory'))", null)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView

    webView.setBackgroundColor(safeMarginBackgroundColor)
    webView.settings.useWideViewPort = true

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        this@MainActivity.webView?.evaluateJavascript("window.__handleAndroidBack?.()") { handled ->
          if (handled == "false") moveTaskToBack(true)
        }
      }
    })
  }
}


internal fun NetworkCapabilities.unmeteredWifi() =
  hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
    !hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
    hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
