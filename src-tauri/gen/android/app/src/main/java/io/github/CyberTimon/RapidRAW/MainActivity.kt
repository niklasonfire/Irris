package io.github.CyberTimon.RapidRAW

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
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
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // Match --color-panel behind the system navigation.
  private val safeMarginBackgroundColor = Color.rgb(28, 28, 28)
  private var webView: WebView? = null

  private val mediaChanges = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = refreshCards()
  }

  private fun refreshCards() {
    webView?.evaluateJavascript("window.dispatchEvent(new Event('irris-storage'))", null)
  }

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

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    transferNotice(intent)
    OAuthBrowser.receive(intent)
  }

  override fun onResume() {
    super.onResume()
    // A redirect reaches onNewIntent first. Otherwise Back from the
    // browser ends this attempt and leaves the existing account intact.
    OAuthBrowser.cancel()
  }

  override fun onStart() {
    super.onStart()
    connectivity.registerDefaultNetworkCallback(changes)
    val media = IntentFilter().apply {
      addDataScheme("file")
      addAction(Intent.ACTION_MEDIA_MOUNTED)
      addAction(Intent.ACTION_MEDIA_EJECT)
      addAction(Intent.ACTION_MEDIA_UNMOUNTED)
      addAction(Intent.ACTION_MEDIA_REMOVED)
      addAction(Intent.ACTION_MEDIA_BAD_REMOVAL)
    }
    ContextCompat.registerReceiver(this, mediaChanges, media, ContextCompat.RECEIVER_NOT_EXPORTED)
    refreshCards()
  }

  override fun onStop() {
    unregisterReceiver(mediaChanges)
    connectivity.unregisterNetworkCallback(changes)
    super.onStop()
  }

  private fun transferNotice(intent: Intent) {
    val scope = intent.getStringExtra(TRANSFER_SCOPE) ?: return
    val job = intent.getStringExtra(TRANSFER_KEY) ?: return
    TransferRunner.notice = scope to job
    intent.removeExtra(TRANSFER_KEY)
    webView?.evaluateJavascript("window.dispatchEvent(new Event('irris-transfer-notice'))", null)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    val darkPanel = SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(statusBarStyle = darkPanel, navigationBarStyle = darkPanel)
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null) transferNotice(intent)

    val rootView: View = findViewById(android.R.id.content)
    rootView.setBackgroundColor(safeMarginBackgroundColor)

    var keyboardHeight = 0f
    ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
      val safeArea = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      val bars = insets.getInsets(safeArea)
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)

      // With adjustNothing the photo stays fitted. Let the tool picker alone
      // move above the keyboard, excluding the navigation padding already applied.
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val overlap = (ime.bottom - bars.bottom).coerceAtLeast(0) / view.resources.displayMetrics.density
      if (overlap != keyboardHeight) {
        keyboardHeight = overlap
        webView?.evaluateJavascript("document.documentElement.style.setProperty('--ime-bottom', '${overlap}px')", null)
      }

      WindowInsetsCompat.Builder(insets).setInsets(safeArea, Insets.NONE).build()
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
