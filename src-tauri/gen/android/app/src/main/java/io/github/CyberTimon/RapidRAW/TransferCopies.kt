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

  private fun directory(job: JSONObject): File {
    val root = job.optString("storageJob", job.getString("id"))
    return File(owner, UUID.fromString(root).toString())
  }

  fun count(): Int {
    if (!owner.exists()) return 0
    return requireNotNull(owner.listFiles()).sumOf { requireNotNull(it.listFiles()).size }
  }

  fun discardAccount() {
    if (owner.exists()) check(owner.deleteRecursively())
  }

  private fun sync(folder: File) {
    val fd = Os.open(folder.path, OsConstants.O_RDONLY, 0)
    try { Os.fsync(fd) } finally { Os.close(fd) }
  }

  fun verifiedFile(job: JSONObject, path: String): File? {
    val checksum = job.digest(path)
    return runCatching { verify(File(directory(job),checksum),checksum) }.getOrNull()
  }

  private fun verify(folder:File, checksum:String):File {
    val receipt = JSONArray(File(folder,".receipt").readText())
    val name = receipt.getString(0)
    require(name == File(name).name && !name.startsWith('.') && receipt.getString(1) == checksum)
    val file = File(folder,name)
    check(file.isFile && file.digest() == checksum)
    return file
  }

  fun stage(job:JSONObject, path:String) {
    val checksum = job.digest(path)
    // The directory rename can be durable before its queue acknowledgement.
    if (verifiedFile(job,path) != null) return
    val root = directory(job)
    check(root.isDirectory || root.mkdirs())
    val partial = File(root,".partial")
    if (partial.exists()) check(partial.deleteRecursively())
    check(partial.mkdir())
    val required = job.items().filter { !it.has("copy") && !it.confirmed() }
      .sumOf { job.getJSONObject("files").getJSONObject(it.getString("path")).optLong("size") }
    try {
      UploadSources(app.contentResolver).copy(path, partial, required)
      verify(partial,checksum)
      sync(partial)
      val published = File(root,checksum)
      // Only replace an invalid receipt after verifying its replacement.
      if (published.exists()) check(published.deleteRecursively())
      check(partial.renameTo(published))
      sync(root)
    } catch (e: Exception) {
      val message=e.message.orEmpty()
      if (message.contains("no-space") || message.contains("ENOSPC")) throw TransferError("no-space")
      throw TransferError(if (e is SecurityException) "permission" else "source")
    } finally { partial.deleteRecursively() }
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
    if (job.has("storageJob") || !job.optBoolean("stage") || !job.available() || !job.items().all { it.confirmed() }) return false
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
    require(!job.has("storageJob"))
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
