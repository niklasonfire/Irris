package io.github.CyberTimon.RapidRAW

import android.content.ContentResolver
import android.content.Intent
import android.database.Cursor
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract as Documents
import android.provider.DocumentsContract.Document
import android.util.Base64
import android.util.Size
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.security.DigestInputStream
import java.security.MessageDigest
import org.json.JSONArray

// All calls run on DocumentsPlugin.io. A single scan owns at most one open
// cursor. Original transfers use durable document IDs, never the active scan.
internal class UploadSources(private val resolver: ContentResolver) {
  private val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
    Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)

  private fun query(uri: Uri): Cursor {
    val cursor = requireNotNull(resolver.query(uri, columns, null, null, null))
    if (cursor.extras.getBoolean(Documents.EXTRA_LOADING) || cursor.extras.containsKey(Documents.EXTRA_ERROR)) {
      cursor.close()
      error("source")
    }
    return cursor
  }

  private fun volume(tree: Uri): String? {
    if (tree.authority != "com.android.externalstorage.documents" || !Documents.isTreeUri(tree)) return null
    return Documents.getTreeDocumentId(tree).substringBefore(':').takeUnless { it == "primary" || it == "home" }
  }

  fun cards(storage: StorageManager): List<Map<String, Any>> {
    val grants = resolver.persistedUriPermissions.filter { it.isReadPermission }.sortedByDescending { it.persistedTime }
    return storage.storageVolumes.mapNotNull { disk ->
      if (disk.isPrimary || !disk.isRemovable ||
        disk.state !in setOf(Environment.MEDIA_MOUNTED, Environment.MEDIA_MOUNTED_READ_ONLY)) return@mapNotNull null
      val id = disk.uuid ?: return@mapNotNull null
      // Android keeps persisted grants for unmounted volumes and deleted folders.
      val folders = grants.filter { id.equals(volume(it.uri), ignoreCase = true) }
        .mapNotNull { runCatching { describe(it.uri) }.getOrNull() }
      mapOf("volume" to id.uppercase(), "sources" to folders)
    }
  }

  fun pick(data: Intent, expected: String?): Map<String, Any> {
    val tree = requireNotNull(data.data)
    if (expected != null) check(expected.equals(volume(tree), ignoreCase = true)) { "source" }
    if (data.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION != 0) {
      resolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    return describe(tree)
  }

  fun describe(tree: Uri): Map<String, Any> {
    val root = Documents.getTreeDocumentId(tree)
    val name = query(Documents.buildDocumentUriUsingTree(tree, root)).use {
      check(it.moveToFirst() && it.getString(2) == Document.MIME_TYPE_DIR)
      requireNotNull(it.getString(1))
    }
    val id = volume(tree)
    val source = mutableMapOf<String, Any>("tree" to tree.toString(), "name" to name, "card" to (id != null))
    if (id != null) source["volume"] = id.uppercase()
    return source
  }

  // Include the grant, provider identity and revision. Names are display
  // metadata only. They are never used to open a document or match a card.
  private fun Cursor.number(column: Int) = if (isNull(column)) 0L else getLong(column)

  private fun path(tree: Uri, row: Cursor): String {
    val metadata = JSONArray().put(tree.toString()).put(row.getString(0)).put(row.getString(1))
      .put(row.number(3)).put(row.number(4))
    return "source:" + Base64.encodeToString(metadata.toString().toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP)
  }

  // Editing only lists immediate siblings, so a sidecar can be matched by name.
  fun folder(tree: Uri): Map<String, String> {
    val files = mutableMapOf<String, String>()
    query(Documents.buildChildDocumentsUriUsingTree(tree, Documents.getTreeDocumentId(tree))).use { row ->
      while (row.moveToNext()) {
        if (row.getString(2) == Document.MIME_TYPE_DIR) continue
        val name = row.getString(1) ?: continue
        check(files.put(name, path(tree, row)) == null)
      }
    }
    return files
  }

  private inner class Scan(val tree: Uri, val token: String) {
    val folders = ArrayDeque<String>().apply { add(Documents.getTreeDocumentId(tree)) }
    val seen = mutableSetOf(folders.first())
    var cursor: Cursor? = null

    fun read(): List<Map<String, Any>> {
      val files = mutableListOf<Map<String, Any>>()
      for (index in 0 until 128) {
        val folder = folders.firstOrNull() ?: break
        val row = cursor ?: query(Documents.buildChildDocumentsUriUsingTree(tree, folder)).also { cursor = it }
        if (!row.moveToNext()) {
          row.close()
          cursor = null
          folders.removeFirst()
          continue
        }
        val id = row.getString(0) ?: continue
        if (!seen.add(id)) continue
        if (row.getString(2) == Document.MIME_TYPE_DIR) {
          folders.add(id)
          continue
        }
        val name = row.getString(1) ?: continue
        val file = mutableMapOf<String, Any>("path" to path(tree, row), "folder" to folder, "name" to name)
        if (row.number(3) > 0) file["size"] = row.number(3)
        files.add(file)
      }
      return files
    }
  }

  private var current: Scan? = null

  fun page(tree: Uri, token: String, next: Boolean, close: Boolean): Map<String, Any> {
    if (!next) {
      current?.cursor?.close()
      current = Scan(tree, token)
    }
    val scan = requireNotNull(current)
    check(scan.tree == tree && scan.token == token)
    var more = false
    try {
      val files = if (close) emptyList() else scan.read()
      more = !close && scan.folders.isNotEmpty()
      return mapOf("files" to files, "more" to more)
    } finally {
      if (!more) {
        scan.cursor?.close()
        current = null
      }
    }
  }

  private inner class Source(val key: String) {
    init { require(key.startsWith("source:")) }
    private val fields = JSONArray(String(Base64.decode(key.removePrefix("source:"), Base64.URL_SAFE)))
    private val tree = Uri.parse(fields.getString(0))
    init { require(tree.scheme == ContentResolver.SCHEME_CONTENT && Documents.isTreeUri(tree)) }

    // The provider enforces the picked tree even when a caller changes the ID.
    val uri = Documents.buildDocumentUriUsingTree(tree, fields.getString(1))
    val name = fields.getString(2)
    val size = fields.getLong(3)
    val modified = fields.getLong(4)
    init { verify() }

    fun verify() {
      query(uri).use {
        check(it.moveToFirst() && it.getString(2) != Document.MIME_TYPE_DIR && key == path(tree, it))
      }
    }
  }

  fun thumbnail(key: String): String {
    val uri = Source(key).uri
    val image = if (Build.VERSION.SDK_INT >= 29) {
      resolver.loadThumbnail(uri, Size(384, 384), null)
    } else {
      @Suppress("DEPRECATION")
      requireNotNull(Documents.getDocumentThumbnail(resolver, uri, android.graphics.Point(384, 384), null))
    }
    try {
      val output = ByteArrayOutputStream()
      check(image.compress(Bitmap.CompressFormat.JPEG, 78, output))
      return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    } finally {
      image.recycle()
    }
  }

  // Check the grant, revision and byte count for both the initial streaming
  // checksum and the eventual copy. Preflight never writes a local original.
  private fun Source.read(directory: File? = null, required: Long = -1, consume: (InputStream) -> Long): Long {
    val count = requireNotNull(resolver.openAssetFileDescriptor(uri, "r")).use { descriptor ->
      val length = descriptor.length
      if (directory != null && required >= 0) {
        check(maxOf(size, length) > 0) { "source" }
        check(directory.usableSpace > maxOf(size, length, required)) { "no-space" }
      }
      val copied = descriptor.createInputStream().use(consume)
      check(copied > 0 && (length < 0 || length == copied))
      check(size <= 0 || size == copied)
      copied
    }
    verify()
    return count
  }

  private fun MessageDigest.hex() = digest().joinToString("") { "%02x".format(it) }

  fun checksum(key: String): Map<String, Any> {
    val digest = MessageDigest.getInstance("SHA-1")
    val count = Source(key).read { input ->
      val buffer = ByteArray(128 * 1024)
      var total = 0L
      while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
        total += n
      }
      total
    }
    return mapOf("checksum" to digest.hex(), "size" to count)
  }

  fun copy(key: String, directory: File, required: Long): String = with(Source(key)) {
    require(name.isNotEmpty() && name == File(name).name && !name.startsWith('.') && !name.contains("?vc="))
    val target = File(directory, name)
    val digest = if (required >= 0) MessageDigest.getInstance("SHA-1") else null
    read(directory, required) { input ->
      check(target.createNewFile())
      val source = if (digest == null) input else DigestInputStream(input, digest)
      target.outputStream().use {
        val count = source.copyTo(it)
        if (digest != null) it.fd.sync()
        count
      }
    }
    if (modified > 0) target.setLastModified(modified)
    if (digest != null) {
      // The digest belongs to the provider stream. Rust compares it to a fresh read of the copy.
      val receipt = JSONArray().put(name).put(digest.hex())
      File(directory, ".receipt").outputStream().use {
        it.write(receipt.toString().toByteArray())
        it.fd.sync()
      }
    }
    name
  }
}
