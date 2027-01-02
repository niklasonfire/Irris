package io.github.CyberTimon.RapidRAW

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import java.io.IOException
import java.util.concurrent.Executors
import org.json.JSONObject

internal const val TRANSFER_KEY = "io.github.CyberTimon.RapidRAW.transfer"
internal const val TRANSFER_SCOPE = "io.github.CyberTimon.RapidRAW.account"

internal fun JSONObject.confirmed() = optString("assetId").isNotBlank() &&
  optString("status") in listOf("uploaded", "existing")
internal fun JSONObject.available() = !optBoolean("paused") && !optBoolean("cancelled")
internal fun JSONObject.due() = !confirmed() && optString("status") != "failed" &&
  optLong("retryAt") <= System.currentTimeMillis()

internal fun JSONObject.retryLater() {
  val attempts = optInt("attempts").coerceIn(0, 8) + 1
  put("attempts", attempts).put("retryAt", System.currentTimeMillis() + (15000L shl attempts))
}

internal object TransferRunner {
  private const val ID = 5101
  private const val CHANNEL = "irris-transfers"
  val executor = Executors.newSingleThreadExecutor()
  val controls = Executors.newSingleThreadExecutor()
  @Volatile var worker: TransferWorker? = null
  @Volatile var notice: Pair<String, String>? = null
  @Volatile var expired: String? = null

  fun schedule(app: Context) {
    val scheduler = app.getSystemService(JobScheduler::class.java)
    if (worker != null) return
    val job = JobInfo.Builder(ID, ComponentName(app, TransferService::class.java))
      .setMinimumLatency(0)
      .setPersisted(true)
      .setBackoffCriteria(30000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
      .build()
    scheduler.schedule(job)
  }

  fun stop(app: Context) {
    worker?.stop()
    worker = null
    app.getSystemService(JobScheduler::class.java).cancel(ID)
    hide(app)
    clearCards(app)
  }

  fun hide(app: Context) = app.getSystemService(NotificationManager::class.java).cancel(ID)

  private val notices = mutableSetOf<String>()
  @Synchronized fun clearCards(app: Context) {
    val manager = app.getSystemService(NotificationManager::class.java)
    notices.forEach { manager.cancel(it,ID) }
    notices.clear()
  }

  @Synchronized fun cards(app: Context, scope: String, jobs: List<JSONObject>) {
    val uses = jobs.filterNot { it.optBoolean("cancelled") }.flatMap { job ->
      job.items().mapNotNull { item ->
        val path = item.getString("path")
        val source = job.optJSONObject("files")?.optJSONObject(path)?.optJSONObject("origin") ?: job
        if (!source.optBoolean("card", path.startsWith("device:"))) return@mapNotNull null
        CardUse(source.optString("volume").takeIf { it.isNotBlank() }, job.getString("id"),
          item.confirmed() || (item.has("copy") && !item.optBoolean("verifying")))
      }
    }
    val released = releasedCards(uses)
    (notices - released.keys).forEach {
      app.getSystemService(NotificationManager::class.java).cancel(it,ID)
      notices.remove(it)
    }
    for ((volume,id) in released) if (notices.add(volume)) {
      val job = jobs.first { it.optString("id") == id }
      notify(app, scope, job, 0, app.getString(R.string.transfer_safe), volume)
    }
  }

  fun notify(app: Context, scope: String, job: JSONObject, percent: Int, status: String? = null, release: String? = null) {
    if (Build.VERSION.SDK_INT >= 33 && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
      != PackageManager.PERMISSION_GRANTED) return
    val manager = app.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
      NotificationChannel(CHANNEL, app.getString(R.string.transfer_channel), NotificationManager.IMPORTANCE_LOW))
    val id = job.getString("id")
    fun Intent.bind() = putExtra(TRANSFER_KEY, id).putExtra(TRANSFER_SCOPE, scope)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val open = PendingIntent.getActivity(app, id.hashCode(), Intent(app, MainActivity::class.java).bind(), flags)
    val pause = PendingIntent.getBroadcast(app, id.hashCode(), Intent(app, TransferPause::class.java).bind(), flags)
    val rows = job.items()
    val done = rows.count { it.confirmed() }
    val message = NotificationCompat.Builder(app, CHANNEL)
      .setContentTitle(job.optString("source", app.getString(R.string.transfer_channel)))
      .setContentText(status ?: app.getString(R.string.transfer_progress, done, rows.size))
      .setSmallIcon(R.drawable.ic_irris_mono).setContentIntent(open).setOnlyAlertOnce(true)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setAutoCancel(release != null).setOngoing(release == null)
    if (release == null) message
      .setProgress(rows.size * 100, done * 100 + percent, false)
      .addAction(android.R.drawable.ic_media_pause, app.getString(R.string.transfer_pause), pause)
    manager.notify(release, ID, message.build())
  }
}

class TransferPause : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val scope = intent.getStringExtra(TRANSFER_SCOPE) ?: return
    val id = intent.getStringExtra(TRANSFER_KEY) ?: return
    val pending = goAsync()
    TransferRunner.controls.execute {
      try {
        TransferStore.control(context, scope, id, true, null)
      } finally { pending.finish() }
    }
  }
}

class TransferService : JobService() {
  private var current: TransferWorker? = null

  override fun onStartJob(params: JobParameters): Boolean {
    val task = TransferWorker(applicationContext)
    current = task
    TransferRunner.worker = task
    TransferRunner.executor.execute {
      val retry = runCatching { task.run() }.getOrDefault(true)
      Handler(Looper.getMainLooper()).post {
        if (current === task) {
          current = null
          TransferRunner.worker = null
          jobFinished(params, retry)
          if (task.wake) TransferRunner.schedule(applicationContext)
        }
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    current?.stop()
    if (TransferRunner.worker === current) TransferRunner.worker = null
    current = null
    return true
  }
}

internal class TransferWorker(private val app: Context) {
  @Volatile private var stopped = false
  @Volatile var wake = false
  @Volatile private var current: String? = null
  @Volatile private var client: TransferClient? = null
  private val connectivity = app.getSystemService(ConnectivityManager::class.java)
  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onLost(network: Network) { client?.abort() }
    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
      client?.checkConnection()
    }
  }

  fun stop() {
    stopped = true
    client?.abort()
    TransferRunner.hide(app)
  }

  fun changed(id: String) {
    wake = true
    if (current == id) {
      client?.abort()
      TransferRunner.hide(app)
    }
  }

  private fun change(scope: String, job: JSONObject, path: String, action: (JSONObject) -> Unit): Boolean {
    if (stopped) return false
    return TransferStore.update(app, scope, job.getString("id")) { live ->
      if (stopped || !live.available() || live.optBoolean("mobile") != job.optBoolean("mobile")) return@update false
      val item = live.items().find { it.getString("path") == path } ?: return@update false
      if (item.confirmed()) return@update false
      action(item)
      true
    }
  }

  private fun upload(session: JSONObject, job: JSONObject, row: JSONObject) {
    val scope = session.getString("scope")
    val path = row.getString("path")
    val id = job.getString("id")
    current = id
    val transport = TransferClient(app, session, job) { !stopped }
    client = transport
    if (!change(scope, job, path) { it.put("status","uploading").put("verifyFirst",true).put("percent",0).remove("error") }) return
    TransferRunner.notify(app, scope, job, 0)
    var last = 0L
    try {
      transport.authenticate()
      val staged = if (job.optBoolean("stage")) TransferCopies(app, scope).verifiedFile(job, path) else null
      val (state, asset) = transport.upload(row, staged) { percent ->
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - last >= 1000) {
          last = now
          if (!change(scope, job, path) { it.put("percent", percent) }) throw TransferError("interrupted")
          TransferRunner.notify(app, scope, job, percent)
        }
      }
      if (job.optBoolean("stage")) TransferCopies(app, scope).confirm(job, path, asset)
      change(scope, job, path) {
        it.put("assetId", asset).put("status",state)
        it.remove("verifyFirst")
        it.remove("verifying")
        it.remove("retryAt")
        it.remove("attempts")
        it.remove("percent")
      }
    } catch (e: Exception) {
      val reason = when (e) {
        is TransferError -> e.reason
        is IOException -> "offline"
        else -> "unconfirmed"
      }
      if (reason == "unauthorized") {
        TransferStore.expire(app, session)
        stopped = true
        return
      }
      change(scope, job, path) {
        it.remove("percent")
        when (reason) {
          "wifi", "interrupted" -> it.put("status","queued")
          "offline" -> {
            it.put("status","queued").retryLater()
          }
          else -> {
            if (reason == "permission") it.remove("verifyFirst")
            if (reason == "missing-copy") {
              it.remove("copy")
              it.remove("verifyFirst")
            }
            it.put("status","failed").put("error",reason)
          }
        }
      }
    } finally {
      client = null
      current = null
    }
  }

  private fun toStage(row: JSONObject): Boolean = !row.confirmed() && !row.optBoolean("verifyFirst") &&
    (row.optBoolean("verifying") || (!row.has("copy") && row.optString("status") in listOf("queued","copying")))

  private fun stage(copies: TransferCopies, scope: String, job: JSONObject) {
    val row = job.items().first(::toStage)
    val path = row.getString("path")
    val id = job.getString("id")
    current = id
    if (!change(scope, job, path) { it.put("status","copying") }) return
    TransferRunner.notify(app,scope,job,0,app.getString(R.string.transfer_copy))
    val result = runCatching { copies.stage(job,path) }
    // A user pause may let this local operation finish. Do not lose the
    // receipt or start any network I/O on behalf of a paused request.
    TransferStore.update(app,scope,id) { live ->
      if (live.optBoolean("cancelled") || stopped) return@update false
      val item = live.items().find { it.optString("path") == path } ?: return@update false
      if (item.confirmed()) return@update false
      item.remove("verifying")
      if (result.isSuccess) {
        item.put("copy", job.digest(path)).put("epoch",TransferStore.epoch)
        if (!item.has("error")) item.put("status","queued") else item.put("status","failed")
      } else {
        item.remove("copy")
        item.put("status","failed").put("error",(result.exceptionOrNull() as? TransferError)?.reason ?: "source")
      }
      true
    }
    current = null
  }

  private fun album(session: JSONObject,job: JSONObject,album:JSONObject) {
    current = job.getString("id")
    val transport = TransferClient(app,session,job) { !stopped }
    client = transport
    TransferRunner.notify(app,session.getString("scope"),job,0)
    try {
      TransferAlbums(app,session,transport,job,album) { !stopped }.step()
    } finally { client = null; current = null }
  }

  fun run(): Boolean {
    val session = TransferStore.session(app) ?: return false
    val scope = session.getString("scope")
    val copies = TransferCopies(app,scope)
    connectivity.registerDefaultNetworkCallback(callback)
    try {
      while (!stopped) {
        wake = false
        val all = TransferStore.snapshotForWork(app,scope)
        if (all.any { it.optString("cleanup") == "discard" } && TransferStore.discardPending(app,scope)) continue
        val jobs = all.filter { it.available() }
        val copying = jobs.firstOrNull { it.optBoolean("stage") && it.items().any(::toStage) }
        if (copying != null) {
          stage(copies,scope,copying)
          continue
        }
        val cleanup = jobs.firstOrNull(copies::ready)
        if (cleanup != null) {
          TransferStore.update(app, scope, cleanup.getString("id")) { live ->
            if (!copies.ready(live) || stopped) return@update false
            val result = runCatching { copies.clean(live) }
            live.put("cleanup", if (result.isSuccess) "done" else "failed")
            true
          }
          continue
        }
        val eligible = jobs.filter {
          TransferClient.eligibleNetwork(connectivity,it.optBoolean("mobile")) != null
        }
        val sending = eligible.firstOrNull { job -> job.items().any { it.due() } }
        if (sending != null) {
          upload(session,sending,sending.items().first { it.due() })
          continue
        }
        // Album and cleanup outcomes do not gate delivery of other originals.
        val next = eligible.firstNotNullOfOrNull { job ->
          job.assignments().find {
            it.optLong("retryAt") <= System.currentTimeMillis() && it.pending(job).isNotEmpty()
          }?.let { job to it }
        }
        if (next != null) {
          album(session, next.first, next.second)
          continue
        }
        return jobs.any { job ->
          job.items().any { !it.confirmed() && it.optString("status") != "failed" } ||
            job.assignments().any { it.pending(job).isNotEmpty() }
        }
      }
      return false
    } finally {
      connectivity.unregisterNetworkCallback(callback)
      TransferRunner.hide(app)
    }
  }
}
