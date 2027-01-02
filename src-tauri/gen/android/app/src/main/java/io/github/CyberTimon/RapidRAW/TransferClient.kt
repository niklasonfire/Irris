package io.github.CyberTimon.RapidRAW

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal class TransferError(val reason: String) : IOException(reason)
// Enforce a limit on the decoded body too. Content-Length may be missing,
// compressed or incorrect, particularly for very large album collections.
internal fun InputStream.transferReply(limit: Int = 2 * 1024 * 1024): String {
  val output = ByteArrayOutputStream()
  val buffer = ByteArray(8192)
  while (true) {
    val n = read(buffer)
    if (n < 0) return output.toString("UTF-8")
    if (n > limit - output.size()) throw TransferError("unconfirmed")
    output.write(buffer,0,n)
  }
}

internal fun JSONArray.records() = (0 until length()).map { getJSONObject(it) }
internal fun JSONArray.strings() = (0 until length()).map { getString(it) }
internal fun JSONObject.items() = getJSONArray("items").records()
internal fun JSONObject.digest(path: String): String = getJSONObject("files").getJSONObject(path)
  .getString("checksum").also { require(it.matches(Regex("[0-9a-f]{40}"))) }

internal fun ByteArray.digestText() = joinToString("") { "%02x".format(it) }
internal fun File.digest(): String {
  val hash = MessageDigest.getInstance("SHA-1")
  inputStream().buffered().use { input ->
    val buffer = ByteArray(128 * 1024)
    while (true) {
      val count = input.read(buffer)
      if (count < 0) break
      hash.update(buffer, 0, count)
    }
  }
  return hash.digest().digestText()
}

// Never send the fingerprint of an Android-redacted stream. A lost
// acknowledgement can be checked without reopening a verified original.
internal fun mayCheckOriginal(path: String, recovering: Boolean, readable: () -> Boolean): Boolean {
  if (!path.startsWith("device:")) return true
  return path.split(':',limit=4).getOrNull(2) == "true" && (recovering || readable())
}

internal class TransferClient(
  private val app: Context,
  private val session: JSONObject,
  private val job: JSONObject,
  private val running: () -> Boolean,
) {
  private val connectivity = app.getSystemService(ConnectivityManager::class.java)
  private val mobile = job.optBoolean("mobile")
  private val server = session.getString("server").trimEnd('/') + "/api"
  private val owner = session.getString("user")
  private val token = session.getString("token")
  private val network = eligibleNetwork(connectivity, mobile)
  @Volatile private var aborted = false
  @Volatile private var connection: HttpURLConnection? = null

  companion object {
    fun eligibleNetwork(cm: ConnectivityManager, mobile: Boolean): Network? {
      val network = cm.activeNetwork ?: return null
      val caps = cm.getNetworkCapabilities(network) ?: return null
      if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return null
      return network.takeIf { mobile || caps.unmeteredWifi() }
    }
  }

  fun checkConnection() {
    if (network != eligibleNetwork(connectivity, mobile)) abort()
  }

  fun abort() {
    aborted = true
    connection?.disconnect()
  }

  private fun ensureActive() {
    if (aborted || !running()) throw TransferError("interrupted")
    if (network == null || network != eligibleNetwork(connectivity, mobile)) throw TransferError("wifi")
  }

  fun request(path: String, method: String = "GET", json: JSONObject? = null,
              type: String = "application/json", send: ((OutputStream) -> Unit)? = null): String {
    ensureActive()
    val http = network!!.openConnection(URL(server + path)) as HttpURLConnection
    connection = http
    try {
      http.instanceFollowRedirects = false
      http.useCaches = false
      http.connectTimeout = 15000
      http.readTimeout = 90000
      http.requestMethod = method
      http.setRequestProperty("Accept", "application/json")
      http.setRequestProperty("Authorization", "Bearer $token")
      ensureActive()
      if (json != null || send != null) {
        http.doOutput = true
        http.setRequestProperty("Content-Type", type)
        if (send != null) http.setChunkedStreamingMode(64 * 1024)
        http.outputStream.buffered().use { out ->
          if (send != null) send(out) else out.write(json.toString().toByteArray())
        }
      }
      ensureActive()
      when (http.responseCode) {
        401 -> throw TransferError("unauthorized")
        403 -> throw TransferError("forbidden")
        408, 429, in 500..599 -> throw TransferError("offline")
        !in 200..299 -> throw TransferError("changed")
      }
      return http.inputStream.use { it.transferReply() }.also { ensureActive() }
    } finally {
      connection = null
      http.disconnect()
    }
  }

  fun authenticate() {
    if (JSONObject(request("/users/me")).getString("id") != owner) throw TransferError("unauthorized")
  }

  fun verify(id: String, checksum: String): String {
    val asset = JSONObject(request("/assets/" + UUID.fromString(id)))
    val encoded = asset.getString("checksum")
    val actual = if (encoded.matches(Regex("[0-9a-fA-F]{40}"))) encoded.lowercase()
      else Base64.decode(encoded, Base64.DEFAULT).digestText()
    if (asset.getString("id") != id || asset.optString("ownerId") != owner ||
      asset.optString("type") != "IMAGE" || asset.optBoolean("isTrashed") || !asset.isNull("deletedAt") ||
      actual != checksum) throw TransferError("unconfirmed")
    return id
  }

  fun lookup(checksum: String): String? {
    val entry = JSONObject().put("id", checksum).put("checksum", checksum)
    val query = JSONObject().put("assets", JSONArray().put(entry))
    val results = JSONObject(request("/assets/bulk-upload-check", "POST", query)).getJSONArray("results")
    val result = results.records().singleOrNull() ?: throw TransferError("unconfirmed")
    if (result.getString("id") != checksum) throw TransferError("unconfirmed")
    if (result.optString("action") == "accept") return null
    if (result.optString("action") != "reject" || result.optString("reason") != "duplicate")
      throw TransferError("unconfirmed")
    return verify(result.getString("assetId"), checksum)
  }

  private fun direct(path: String, folder: File): File {
    return try {
      when {
        path.startsWith("source:") -> File(folder, UploadSources(app.contentResolver).copy(path, folder, -1))
        path.startsWith("device:") -> {
          if (path.split(':').getOrNull(2) != "true") throw TransferError("permission")
          File(folder, DeviceAlbums(app).copy(path, folder))
        }
        else -> {
          val root = File(app.externalMediaDirs.first(), ".library").canonicalFile
          val file = File(path).canonicalFile
          require(file.isFile && file.path.startsWith(root.path + File.separator))
          // Snapshot imported bytes too. A concurrent file replacement must
          // not change a stream after its checksum was verified.
          file.copyTo(File(folder, file.name)).also { it.setLastModified(file.lastModified()) }
        }
      }
    } catch (e: Exception) {
      throw TransferError(if (path.startsWith("device:") || e is SecurityException) "permission" else "source")
    }
  }

  fun upload(row: JSONObject, staged: File?, progress: (Int) -> Unit): Pair<String, String> {
    val path = row.getString("path")
    if (!mayCheckOriginal(path,row.optBoolean("verifyFirst")) { DeviceAlbums(app).canReadOriginal(path) })
      throw TransferError("permission")
    val checksum = job.digest(path)
    // The card might already be disconnected after a lost reply.
    lookup(checksum)?.let { return "existing" to it }
    if (job.optBoolean("stage") && staged == null) throw TransferError("missing-copy")
    val scratch = File(app.cacheDir, "transfer-current")
    if (staged == null) {
      scratch.deleteRecursively()
      check(scratch.mkdir())
    }
    try {
      val file = staged ?: direct(path, scratch)
      if (!file.isFile || file.digest() != checksum)
        throw TransferError(if (staged == null) "source" else "missing-copy")
      val boundary = "irris-" + UUID.randomUUID()
      val type = "multipart/form-data; boundary=$boundary"
      val name = file.name.replace(Regex("[\\r\\n\"]"), "_")
      val time = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).apply {
        timeZone = TimeZone.getTimeZone("UTC")
      }.format(Date(file.lastModified()))
      val uploaded = JSONObject(request("/assets", "POST", type = type) { out ->
        fun text(value: String) = out.write(value.toByteArray())
        for ((key, value) in mapOf("fileCreatedAt" to time, "fileModifiedAt" to time, "filename" to name)) {
          text("--$boundary\r\nContent-Disposition: form-data; name=\"$key\"\r\n\r\n$value\r\n")
        }
        val mime = HttpURLConnection.guessContentTypeFromName(name) ?: "application/octet-stream"
        text("--$boundary\r\nContent-Disposition: form-data; name=\"assetData\"; filename=\"$name\"\r\nContent-Type: $mime\r\n\r\n")
        file.inputStream().use { input ->
          val length = file.length().coerceAtLeast(1)
          val chunk = ByteArray(128 * 1024)
          var sent = 0L
          while (true) {
            val count = input.read(chunk)
            if (count < 0) break
            if (aborted || !running()) throw TransferError("interrupted")
            out.write(chunk, 0, count)
            sent += count
            progress((sent * 100 / length).toInt())
          }
        }
        text("\r\n--$boundary--\r\n")
      })
      return (if (uploaded.optString("status") == "duplicate") "existing" else "uploaded") to
        verify(uploaded.getString("id"), checksum)
    } finally {
      if (staged == null) scratch.deleteRecursively()
    }
  }
}
