package io.github.CyberTimon.RapidRAW

import android.Manifest.permission
import android.content.Context
import android.content.ContentUris
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import android.os.storage.StorageManager
import android.provider.MediaStore
import android.provider.MediaStore.Images.Media
import android.util.Base64
import android.util.Size
import app.tauri.plugin.Invoke
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.concurrent.Executors
import org.json.JSONArray

internal class DeviceAlbums(private val host: Context) {
  private val resolver = host.contentResolver
  private val images = Media.EXTERNAL_CONTENT_URI
  // Like DocumentsPlugin.io, these queues belong to the process, not one activity.
  private companion object {
    val previews = Executors.newSingleThreadExecutor()
    val hashes = Executors.newSingleThreadExecutor()
  }

  private fun granted(name: String) = host.checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED

  fun access() = when {
    granted(if (Build.VERSION.SDK_INT >= 33) permission.READ_MEDIA_IMAGES else permission.READ_EXTERNAL_STORAGE) -> "full"
    Build.VERSION.SDK_INT >= 34 && granted(permission.READ_MEDIA_VISUAL_USER_SELECTED) -> "limited"
    else -> "denied"
  }

  fun originals() = Build.VERSION.SDK_INT < 29 || granted(permission.ACCESS_MEDIA_LOCATION)

  fun list(selection: JSONArray): Map<String, Any> {
    val selected = (0 until selection.length()).map { selection.getString(it) }.toSet()
    data class Album(val title: String, val cover: Map<String, String>, var count: Int = 0)
    val albums = mutableMapOf<String, Album>()
    val photos = mutableListOf<Map<String, Any>>()
    val access = access()
    val original = originals()
    val columns = mutableListOf(Media._ID, Media.BUCKET_ID, Media.BUCKET_DISPLAY_NAME,
      Media.DISPLAY_NAME, Media.DATE_MODIFIED, Media.SIZE, Media.DATE_TAKEN, Media.WIDTH, Media.HEIGHT)
    if (Build.VERSION.SDK_INT >= 30) columns.add(Media.GENERATION_MODIFIED)
    // Resolve MediaStore names against the same StorageVolume UUIDs as SAF.
    // Older Android releases and unknown volumes provide no safe exclusion.
    val volumes = mutableMapOf<String,String>()
    if (Build.VERSION.SDK_INT >= 29) {
      columns.add(Media.VOLUME_NAME)
      for (disk in host.getSystemService(StorageManager::class.java).storageVolumes) {
        val name = if (Build.VERSION.SDK_INT >= 30) disk.mediaStoreVolumeName
          else if (disk.isPrimary) MediaStore.VOLUME_EXTERNAL_PRIMARY else disk.uuid
        if (name.isNullOrBlank()) continue
        val id = if (disk.isRemovable) disk.uuid?.uppercase() ?: continue else "internal"
        volumes[name.lowercase()] = id
      }
    }
    if (access != "denied") {
      val filter = if (Build.VERSION.SDK_INT >= 29) "${Media.IS_PENDING}=0" else null
      // Count only rows visible to the app. A hidden album needs a cover, not its entire photo list.
      val order = "${Media.DATE_MODIFIED} DESC, ${Media._ID} DESC"
      requireNotNull(resolver.query(images, columns.toTypedArray(), filter, null, order)).use { cursor ->
        val volumeColumn = if (Build.VERSION.SDK_INT >= 29) cursor.getColumnIndex(Media.VOLUME_NAME) else -1
        while (cursor.moveToNext()) {
          val bucket = cursor.getString(1) ?: continue
          val album = albums[bucket]
          if (album != null && bucket !in selected) {
            album.count++
            continue
          }
          val id = cursor.getString(0)
          val modified = cursor.getLong(4)
          val generation = if (Build.VERSION.SDK_INT >= 30) cursor.getLong(9) else 0
          val version = "$original:$generation:$modified:${cursor.getLong(5)}"
          albums.getOrPut(bucket) {
            Album(cursor.getString(2) ?: bucket, mapOf("id" to id, "version" to version))
          }.count++
          if (bucket !in selected) continue
          val volume = if (volumeColumn >= 0) cursor.getString(volumeColumn)?.lowercase()?.let(volumes::get) else null
          photos.add(mapOf(
            "volume" to (volume ?: ""),
            "id" to id, "name" to (cursor.getString(3) ?: id), "album" to bucket,
            "original" to original, "version" to version,
            "taken" to cursor.getLong(6), "width" to cursor.getInt(7), "height" to cursor.getInt(8),
            "modified" to (cursor.getLong(6).takeIf { it > 0 }?.div(1000) ?: modified)
          ))
        }
      }
    }
    check(access == access() && original == originals())
    val summaries = albums.mapValues { (_, album) ->
      mapOf("title" to album.title, "count" to album.count, "cover" to album.cover)
    }
    return mapOf("original" to original, "access" to access, "albums" to summaries, "photos" to photos)
  }

  private fun uri(id: String) = ContentUris.withAppendedId(images, id.toLong())

  // Recheck the MediaStore version on either side of the copy, including
  // whether Android can supply the original stream or only a redacted one.
  fun copy(path: String, directory: File, hash: MessageDigest? = null): String {
    val parts = path.split(':', limit = 3)
    require(parts.size == 3 && parts[0] == "device")
    val photo = uri(parts[1])
    val columns = mutableListOf(Media.DISPLAY_NAME, Media.DATE_MODIFIED, Media.SIZE)
    if (Build.VERSION.SDK_INT >= 30) columns.add(Media.GENERATION_MODIFIED)
    fun metadata(): Pair<String, Long> {
      check(access() != "denied")
      return requireNotNull(resolver.query(photo, columns.toTypedArray(), null, null, null)).use { cursor ->
        check(cursor.moveToFirst())
        val generation = if (Build.VERSION.SDK_INT >= 30) cursor.getLong(3) else 0
        val size = cursor.getLong(2)
        check(parts[2] == "${originals()}:$generation:${cursor.getLong(1)}:$size")
        val name = requireNotNull(cursor.getString(0))
        check(name.isNotEmpty() && name == File(name).name && name != "." && name != "..")
        name to size
      }
    }
    val expected = metadata()
    val destination = File(directory, expected.first)
    check(destination.createNewFile())
    val source = if (Build.VERSION.SDK_INT >= 29 && originals()) MediaStore.setRequireOriginal(photo) else photo
    val copied = requireNotNull(resolver.openInputStream(source)).use { input ->
      val stream = if (hash == null) input else DigestInputStream(input, hash)
      destination.outputStream().use { stream.copyTo(it) }
    }
    check(copied > 0 && copied == expected.second && metadata() == expected)
    return destination.name
  }

  // Keep the versioned selection for reopening. The edit identity uses the
  // MediaStore URI and the bytes Android actually allowed us to read.
  fun copyForEdit(path: String, file: File): Map<String, String> {
    val hash = MessageDigest.getInstance("SHA-1")
    check(copy(path, requireNotNull(file.parentFile), hash) == file.name)
    return mapOf("photo" to path, "document" to uri(path.split(':', limit = 3)[1]).toString(),
      "checksum" to hash.digest().joinToString("") { "%02x".format(it) })
  }

  fun canReadOriginal(path: String): Boolean {
    val parts = path.split(':', limit = 3)
    return parts.size == 3 && parts[0] == "device" && access() != "denied" && originals() &&
      runCatching { revision(parts[1]) == parts[2] }.getOrDefault(false)
  }

  private fun revision(id: String): String {
    val columns = mutableListOf(Media.DATE_MODIFIED, Media.SIZE)
    if (Build.VERSION.SDK_INT >= 30) columns.add(Media.GENERATION_MODIFIED)
    return requireNotNull(resolver.query(uri(id), columns.toTypedArray(), null, null, null)).use { cursor ->
      check(cursor.moveToFirst())
      val generation = if (Build.VERSION.SDK_INT >= 30) cursor.getLong(2) else 0
      "${originals()}:$generation:${cursor.getLong(0)}:${cursor.getLong(1)}"
    }
  }

  // Match Immich's original-file checksum without materializing a local copy.
  fun checksums(invoke: Invoke) {
    hashes.execute {
      val ids = invoke.getArgs().getJSONArray("ids")
      val versions = invoke.getArgs().getJSONArray("versions")
      val result = mutableMapOf<String, String>()
      val buffer = ByteArray(65536)
      for (index in 0 until ids.length()) {
        if (access() == "denied") break
        val id = ids.getString(index)
        try {
          val version = versions.getString(index)
          val permission = access()
          check(permission != "denied" && revision(id) == version)
          val source = if (Build.VERSION.SDK_INT >= 29 && originals()) {
            MediaStore.setRequireOriginal(uri(id))
          } else uri(id)
          resolver.openInputStream(source)?.use { input ->
            val hash = MessageDigest.getInstance("SHA-1")
            var total = 0L
            while (true) {
              val n = input.read(buffer)
              if (n < 0) break
              total += n
              hash.update(buffer, 0, n)
            }
            check(total > 0 && permission == access() && revision(id) == version)
            if (originals()) check(total == version.substringAfterLast(':').toLong())
            result[id] = hash.digest().joinToString("") { "%02x".format(it) }
          }
        } catch (_: Exception) {
          // A photo may have been deleted or permission revoked during this batch.
        }
      }
      invoke.resolveObject(result)
    }
  }

  fun image(invoke: Invoke) {
    previews.execute {
      try {
        check(access() != "denied")
        val args = invoke.getArgs()
        val source = uri(args.getString("id"))
        val preview = args.getBoolean("preview")
        val bitmap = if (!preview && Build.VERSION.SDK_INT >= 29) {
          resolver.loadThumbnail(source, Size(384, 384), null)
        } else decode(source, if (args.optBoolean("detail")) 3072 else if (preview) 2048 else 384)
        try {
          val output = ByteArrayOutputStream()
          check(bitmap.compress(Bitmap.CompressFormat.JPEG, if (preview) 90 else 78, output))
          invoke.resolveObject(Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP))
        } finally {
          bitmap.recycle()
        }
      } catch (_: Exception) {
        invoke.reject("Photo unavailable")
      }
    }
  }

  private fun decode(source: Uri, edge: Int): Bitmap {
    if (Build.VERSION.SDK_INT >= 28) {
      return ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, source)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val scale = maxOf(info.size.width, info.size.height).toDouble() / edge
        if (scale > 1) decoder.setTargetSize(maxOf(1, (info.size.width / scale).toInt()), maxOf(1, (info.size.height / scale).toInt()))
      }
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(source).use { BitmapFactory.decodeStream(it, null, options) }
    options.inJustDecodeBounds = false
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > edge) options.inSampleSize *= 2
    val bitmap = requireNotNull(resolver.openInputStream(source).use { BitmapFactory.decodeStream(it, null, options) })
    val degrees = resolver.query(source, arrayOf(Media.ORIENTATION), null, null, null)?.use {
      if (it.moveToFirst()) it.getInt(0) else 0
    } ?: 0
    if (degrees == 0) return bitmap
    return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, Matrix().apply { postRotate(degrees.toFloat()) }, true)
  }
}
