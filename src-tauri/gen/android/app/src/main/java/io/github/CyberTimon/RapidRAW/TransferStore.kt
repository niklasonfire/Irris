package io.github.CyberTimon.RapidRAW

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

// All callers run in this process. A revision protects against stale updates
// from an old Activity and from a queue reopened after a provider read.
internal object TransferStore {
  val epoch = UUID.randomUUID().toString()
  private const val KEY = "irris-transfer-session-v1"
  private val scopePattern = Regex("[0-9a-f]{64}")
  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
    return generator.generateKey()
  }

  private fun AtomicFile.commit(bytes: ByteArray) {
    val stream = startWrite()
    try {
      stream.write(bytes)
      stream.fd.sync()
      finishWrite(stream)
    } catch (e: Exception) {
      failWrite(stream)
      throw e
    }
    check(readFully().contentEquals(bytes))
  }

  private fun binding(context: Context) = AtomicFile(File(context.noBackupFilesDir, "transfer-session"))
  private fun bind(context: Context, session: JSONObject?) {
    val target = binding(context)
    if (session == null) {
      target.delete()
      check(!target.baseFile.exists())
      return
    }
    require(scopePattern.matches(session.getString("scope")))
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    target.commit(cipher.iv + cipher.doFinal(session.toString().toByteArray()))
  }

  @Synchronized fun session(context: Context): JSONObject? {
    val source = binding(context)
    if (!source.baseFile.exists()) return null
    val bytes = source.readFully()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
    return JSONObject(String(cipher.doFinal(bytes, 12, bytes.size - 12)))
  }

  private fun queue(context: Context, scope: String): AtomicFile {
    require(scopePattern.matches(scope))
    return AtomicFile(File(context.noBackupFilesDir, "transfers-$scope.json"))
  }

  @Synchronized fun read(context: Context, scope: String): JSONObject {
    val file = queue(context, scope)
    if (!file.baseFile.exists()) return JSONObject().put("revision", 0).put("jobs", JSONArray())
    val snapshot = JSONObject(String(file.readFully()))
    for (job in snapshot.getJSONArray("jobs").records()) {
      if (!job.optBoolean("stage") || job.optBoolean("cancelled")) continue
      for (item in job.items()) if (!item.confirmed() && item.has("copy") && item.optString("epoch") != epoch)
        item.put("verifying",true)
    }
    return snapshot
  }

  @Synchronized fun snapshotForWork(context: Context, scope: String): List<JSONObject> {
    val jobs = read(context,scope).getJSONArray("jobs").records()
    TransferRunner.cards(context,scope,jobs)
    return jobs
  }

  @Synchronized fun save(context: Context, scope: String, data: JSONObject) {
    data.put("revision", data.getLong("revision") + 1)
    queue(context, scope).commit(data.toString().toByteArray())
  }

  @Synchronized fun update(context: Context, scope: String, id: String, modify: (JSONObject) -> Boolean): Boolean {
    val data = read(context,scope)
    val job = data.getJSONArray("jobs").records().find { it.getString("id") == id } ?: return false
    if (!modify(job)) return false
    save(context, scope, data)
    return true
  }

  @Synchronized fun control(context: Context, scope: String, id: String, paused: Boolean?, mobile: Boolean?) {
    if (update(context, scope, id) { job ->
      if (paused != null) job.put("paused", paused)
      if (mobile != null) job.put("mobile", mobile)
      for (item in job.items()) if (item.optString("status") == "uploading") {
        item.put("status","queued")
        item.remove("percent")
      }
      true
    }) {
      TransferRunner.worker?.changed(id)
      TransferRunner.schedule(context)
    }
  }

  @Synchronized fun expire(context: Context, failed: JSONObject) {
    if (session(context)?.getString("token") != failed.getString("token")) return
    bind(context, null)
    TransferRunner.expired = failed.getString("scope")
  }

  // Stop before waiting for a provider read. Waiting while holding the store
  // lock would prevent a worker from closing its current file and exiting.
  fun request(context: Context, args: JSONObject): Map<String, Any> {
    if (args.optJSONObject("operation")?.optBoolean("discardAll") != true) return dispatch(context,args)
    val scope = args.getString("scope")
    require(scopePattern.matches(scope))
    if (session(context)?.optString("scope") == scope) TransferRunner.stop(context)
    val operation = args.getJSONObject("operation")
    val discarded = TransferRunner.executor.submit<Boolean> {
      discardAccount(context, scope, operation.getLong("revision"), operation.getInt("copies"))
    }.get()
    if (!discarded) {
      TransferRunner.schedule(context)
      return mapOf("conflict" to true)
    }
    return emptyMap()
  }

  @Synchronized private fun discardAccount(context: Context, scope: String, revision: Long, copies: Int): Boolean {
    // A copy in progress may have completed while we were stopping the worker.
    val data = read(context,scope)
    val storage = TransferCopies(context,scope)
    if (data.getLong("revision") != revision || storage.count() != copies) return false
    storage.discardAccount()
    // Keep a revision tombstone so delayed WebView writes cannot revive jobs.
    data.put("jobs",JSONArray())
    save(context,scope,data)
    if (TransferRunner.notice?.first == scope) TransferRunner.notice = null
    return true
  }

  @Synchronized fun discardPending(context: Context, scope: String): Boolean {
    val data = read(context,scope)
    val jobs = data.getJSONArray("jobs").records()
    val job = jobs.find { owner ->
      owner.optBoolean("cancelled") && owner.optString("cleanup") == "discard" &&
        jobs.none { other -> other.optString("storageJob") == owner.getString("id") &&
          !other.optBoolean("cancelled") && other.items().any { !it.confirmed() } }
    } ?: return false
    val result = runCatching { TransferCopies(context,scope).remove(job) }
    job.put("cleanup", if (result.isSuccess) "done" else "failed")
    save(context,scope,data)
    return true
  }

  @Synchronized private fun dispatch(context: Context, args: JSONObject): Map<String, Any> {
    if (args.has("session")) {
      val credentials = args.optJSONObject("session")
      val prior = runCatching { session(context) }.getOrNull()
      if (credentials == null || prior?.optString("token") != credentials.optString("token") ||
          prior?.optString("scope") != credentials.optString("scope")) {
        TransferRunner.stop(context)
        bind(context, credentials)
      }
      TransferRunner.expired = null
      if (credentials != null) TransferRunner.schedule(context)
      return emptyMap()
    }
    val scope = args.getString("scope")
    val operation = args.getJSONObject("operation")
    if (operation.optBoolean("resume")) TransferRunner.schedule(context)
    if (operation.has("id")) {
      val paused = if (operation.has("paused")) operation.getBoolean("paused") else null
      val mobile = if (operation.has("mobile")) operation.getBoolean("mobile") else null
      control(context,scope,operation.getString("id"),paused,mobile)
    }
    val data = read(context, scope)
    val jobs = data.getJSONArray("jobs")
    val changes = operation.optJSONArray("changes")
    if (operation.has("forget")) {
      if (operation.getLong("revision") != data.getLong("revision")) return mapOf("conflict" to true)
      val id = operation.getString("forget")
      val index = (0 until jobs.length()).first { jobs.getJSONObject(it).getString("id") == id }
      val job = jobs.getJSONObject(index)
      require(!job.optBoolean("stage") || job.has("storageJob") || job.optString("cleanup") == "done")
      require(job.optBoolean("cancelled") || (job.items().all { it.confirmed() } &&
        job.assignments().none { !it.optBoolean("waived") && (it.has("error") || it.pending(job).isNotEmpty()) }))
      // An unfinished sibling may still need the ID (or the ambiguous
      // create marker) from this history entry after a restart.
      val destinations = job.assignments().filter {
        it.optString("intent").isNotBlank() && (it.has("id") || it.optBoolean("creating"))
      }.associateBy { it.getString("intent") }
      jobs.remove(index)
      for (other in jobs.records()) for (target in other.assignments()) {
        if (target.has("id")) continue
        val source = destinations[target.optString("intent")] ?: continue
        if (source.has("id")) target.put("id",source.getString("id")).remove("creating")
        else target.put("creating",true)
      }
      save(context,scope,data)
      TransferRunner.clearCards(context)
    }
    if (changes != null) {
      if (operation.getLong("revision") != data.getLong("revision")) return mapOf("conflict" to true)
      for (i in 0 until changes.length()) {
        val change = changes.getJSONObject(i)
        val id = UUID.fromString(change.getString("id")).toString()
        val index = (0 until jobs.length()).firstOrNull { jobs.getJSONObject(it).getString("id") == id }
        jobs.put(index ?: jobs.length(), change)
      }
      save(context, scope, data)
      for (change in changes.records()) if (change.optBoolean("cancelled"))
        TransferRunner.worker?.changed(change.getString("id"))
      TransferRunner.clearCards(context)
      TransferRunner.worker?.wake = true
      TransferRunner.schedule(context)
    }
    val response = mutableMapOf<String, Any>("revision" to data.getLong("revision"))
    if (operation.optBoolean("count")) response["copies"] = TransferCopies(context,scope).count()
    if (!operation.has("since") && jobs.records().any { it.optString("cleanup") == "discard" }) {
      TransferRunner.executor.execute { while (discardPending(context,scope)) Unit }
    }
    if (changes == null && operation.optLong("since", -1) != data.getLong("revision"))
      response["jobs"] = jobs.toString()
    if (operation.optBoolean("notice")) {
      val notice = TransferRunner.notice
      if (notice != null && notice.first == scope) {
        TransferRunner.notice = null
        response["notice"] = notice.second
      }
      if (TransferRunner.expired == scope) {
        TransferRunner.expired = null
        response["expired"] = true
      }
    }
    return response
  }
}
