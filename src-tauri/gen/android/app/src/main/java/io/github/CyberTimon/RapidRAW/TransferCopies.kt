package io.github.CyberTimon.RapidRAW

import android.content.Context
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

// Receipts are written by the native executor only. A WebView snapshot or a
// lost acknowledgement alone never authorizes removal of a staged original.
internal class TransferCopies(private val app: Context, scope: String) {
  init { require(scope.matches(Regex("[0-9a-f]{64}"))) }
  private val owner = File(app.noBackupFilesDir, "transfer-copies/$scope")

  private fun directory(job: JSONObject) = File(owner, UUID.fromString(job.getString("id")).toString())

  private fun sync(folder: File) {
    val fd = Os.open(folder.path, OsConstants.O_DIRECTORY or OsConstants.O_RDONLY, 0)
    try { Os.fsync(fd) } finally { Os.close(fd) }
  }

  fun confirm(job: JSONObject, path: String, asset: String) {
    val checksum = job.digest(path)
    val folder = File(directory(job),checksum)
    if (!folder.isDirectory) return
    val receipt = JSONArray().put(checksum).put(asset).toString().toByteArray()
    File(folder,".confirmed").outputStream().use { out ->
      out.write(receipt)
      out.fd.sync()
    }
    sync(folder)
  }

  fun ready(job: JSONObject): Boolean {
    if (!job.optBoolean("stage") || !job.available() || !job.items().all { it.confirmed() }) return false
    return job.optString("cleanup") == "requested" ||
      (!job.has("cleanup") && job.optBoolean("autoRemove", true))
  }

  fun clean(job: JSONObject) {
    require(ready(job))
    val folder = directory(job)
    if (folder.exists()) {
      // Check the entire directory before committing even a single removal.
      val expected = job.items().associate { job.digest(it.getString("path")) to it.getString("assetId") }
      for (copy in requireNotNull(folder.listFiles())) {
        if (copy.name == ".partial") continue
        val proof = JSONArray(File(copy,".confirmed").readText())
        require(copy.name == proof.getString(0) && expected[copy.name] == proof.getString(1))
      }
    }
    remove(job)
  }

  fun remove(job: JSONObject) {
    val folder = directory(job)
    val removing = File(owner, folder.name + ".removing")
    if (folder.exists()) {
      require(!removing.exists() && folder.renameTo(removing))
      sync(owner)
    }
    if (removing.exists()) {
      check(removing.deleteRecursively())
      sync(owner)
    }
  }
}
