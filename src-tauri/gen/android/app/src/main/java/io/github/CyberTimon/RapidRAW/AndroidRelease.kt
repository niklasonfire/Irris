package io.github.CyberTimon.RapidRAW

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipFile
import javax.net.ssl.HttpsURLConnection

private const val REPO = "niklasonfire/Irris"
private const val PAGE_SIZE = 100
private const val INDEX = "https://api.github.com/repos/$REPO/releases?per_page=$PAGE_SIZE"
private val tagPattern = Regex("""android-(stable|preview)-([1-9]\d{9})""")

// Never follow a redirect from the index. GitHub serves APKs via a signed CDN link.
private fun <T> readGitHub(address: URL, asset: Boolean, read: (InputStream) -> T): T {
  val connection = address.openConnection() as HttpsURLConnection
  try {
    connection.instanceFollowRedirects = false
    connection.connectTimeout = 12_000
    connection.readTimeout = 25_000
    connection.setRequestProperty("User-Agent", "Irris-Android")
    connection.setRequestProperty("Accept-Encoding", "identity")
    if (asset && connection.responseCode in listOf(301, 302, 303, 307, 308)) {
      val next = URL(connection.getHeaderField("Location"))
      require(next.protocol == "https" && next.authority == "release-assets.githubusercontent.com")
      return readGitHub(next, false, read)
    }
    if (connection.responseCode != 200) throw java.io.IOException()
    return connection.inputStream.use(read)
  } finally {
    connection.disconnect()
  }
}

@Suppress("DEPRECATION")
internal fun PackageInfo.code() = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()

@Suppress("DEPRECATION")
private fun PackageInfo.signer() = requireNotNull(
  if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners?.singleOrNull()
  else signatures?.singleOrNull()
)

internal class AndroidRelease(
  val code: Long, val preview: Boolean, val version: String, val notes: String,
  private val url: URL, private val size: Long, private val digest: String
) {
  companion object {
    fun list(): List<AndroidRelease> {
      // Codes increase across both channels. A page of previews says nothing about Stable.
      val latest = mutableMapOf<Boolean, AndroidRelease>()
      for (page in 1..10) {
        val releases = readPage(page)
        for (i in 0 until releases.length()) {
          val release = parse(releases.getJSONObject(i)) ?: continue
          if (release.code > (latest[release.preview]?.code ?: 0L)) latest[release.preview] = release
        }
        if (latest.containsKey(false) || releases.length() < PAGE_SIZE) return latest.values.toList()
      }
      throw java.io.IOException("Incomplete release history")
    }

    private fun readPage(page: Int): JSONArray =
      readGitHub(URL("$INDEX&page=$page"), false) { input ->
        val bytes = ByteArrayOutputStream()
        val buffer = ByteArray(16384)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          require(bytes.size() + count <= 8 * 1024 * 1024)
          bytes.write(buffer, 0, count)
        }
        JSONArray(bytes.toString("UTF-8"))
      }

    private fun parse(item: org.json.JSONObject): AndroidRelease? {
      if (item.getBoolean("draft")) return null
      val tag = item.getString("tag_name")
      val match = tagPattern.matchEntire(tag) ?: return null
      val (_, channel, number) = match.groupValues
      val code = number.toLong()
      val preview = channel == "preview"
      if (code !in 1000000001L..2100000000L || item.getBoolean("prerelease") != preview) return null
      val name = item.getString("name")
      if (!Regex("""Irris \d+\.\d+\.\d+-$channel\.$number""").matches(name)) return null
      val assets = item.getJSONArray("assets")
      if (assets.length() != 1) return null
      val apk = assets.getJSONObject(0)
      val filename = "Irris-$tag-arm64-v8a.apk"
      val url = "https://github.com/$REPO/releases/download/$tag/$filename"
      val digest = apk.optString("digest")
      val size = apk.getLong("size")
      if (apk.getString("name") != filename || apk.getString("browser_download_url") != url ||
        !Regex("sha256:[a-f0-9]{64}").matches(digest) || size !in 1L..536870912L) return null
      return AndroidRelease(code, preview, name.removePrefix("Irris "), item.getString("body"), URL(url), size, digest)
    }
  }

  fun download(file: File, progress: (Int) -> Unit) {
    readGitHub(url, true) { input ->
      file.outputStream().use { output ->
        var bytes = 0L
        val buffer = ByteArray(65536)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          bytes += count
          require(bytes <= size)
          output.write(buffer, 0, count)
          progress((bytes * 100 / size).toInt())
        }
        if (bytes != size) throw java.io.IOException()
      }
    }
  }

  @Suppress("DEPRECATION")
  fun verify(context: Context, file: File) {
    require(file.length() == size && "arm64-v8a" in Build.SUPPORTED_ABIS)
    val hash = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { stream ->
      val buffer = ByteArray(65536)
      while (true) {
        val count = stream.read(buffer)
        if (count < 0) break
        hash.update(buffer, 0, count)
      }
    }
    require("sha256:" + hash.digest().joinToString("") { "%02x".format(it) } == digest)

    // Request certificate verification for this external archive, using only the current signer.
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val pm = context.packageManager
    val installed = pm.getPackageInfo(context.packageName, flags)
    val apk = requireNotNull(pm.getPackageArchiveInfo(file.absolutePath, flags))
    require(apk.packageName == context.packageName && apk.code() == code && code > installed.code())
    require(apk.versionName == version && apk.signer() == installed.signer())
    val app = requireNotNull(apk.applicationInfo)
    require(app.minSdkVersion <= Build.VERSION.SDK_INT && app.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0)
    ZipFile(file).use { zip ->
      require(zip.getEntry("lib/arm64-v8a/libirris_lib.so") != null)
      require(zip.getEntry("lib/arm64-v8a/libonnxruntime.so") != null)
      require(zip.entries().asSequence().none {
        it.name.startsWith("lib/") && !it.name.startsWith("lib/arm64-v8a/")
      })
    }
  }
}
