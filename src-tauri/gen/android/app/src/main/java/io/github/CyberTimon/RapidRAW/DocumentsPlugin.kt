package io.github.CyberTimon.RapidRAW

import android.Manifest.permission
import android.os.Build
import android.os.storage.StorageManager
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.provider.DocumentsContract as Documents
import android.provider.DocumentsContract.Document
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.io.InputStream
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors

@TauriPlugin(permissions = [
  Permission(alias = "original", strings = [permission.ACCESS_MEDIA_LOCATION]),
  Permission(alias = "legacy", strings = [permission.READ_EXTERNAL_STORAGE]),
  Permission(alias = "images", strings = [permission.READ_MEDIA_IMAGES]),
  Permission(alias = "partial", strings = [permission.READ_MEDIA_IMAGES, permission.READ_MEDIA_VISUAL_USER_SELECTED])
])
class DocumentsPlugin(activity: Activity) : Plugin(activity) {
  private val media = DeviceAlbums(activity.applicationContext)
  private val host = activity
  private val resolver = activity.contentResolver
  private val sources = UploadSources(resolver)
  private val storage = activity.getSystemService(StorageManager::class.java)
  private val links = activity.getSharedPreferences("document-folders", Activity.MODE_PRIVATE)
  private val external = ExternalPhotos(links)
  private var selected: Uri? = null

  // Tauri keeps plugin instances across activity recreation. A pending picker
  // result must still have a live executor after Android replaces the activity.
  private companion object {
    val io = Executors.newSingleThreadExecutor()
  }

  @Command
  fun transfer(invoke: Invoke) {
    val args = invoke.getArgs()
    TransferRunner.controls.execute {
      try {
        val result = TransferStore.request(host.applicationContext, args)
        if (Build.VERSION.SDK_INT >= 33 && args.optJSONObject("operation")?.has("changes") == true &&
          host.checkSelfPermission(permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
          val preferences = host.getSharedPreferences("transfer-notifications", Activity.MODE_PRIVATE)
          if (!preferences.getBoolean("asked", false)) host.runOnUiThread {
            if (!host.isFinishing && !host.isDestroyed) {
              preferences.edit().putBoolean("asked", true).apply()
              host.requestPermissions(arrayOf(permission.POST_NOTIFICATIONS), 5101)
            }
          }
        }
        invoke.resolveObject(result)
      } catch (_: Exception) {
        invoke.reject("storage")
      }
    }
  }

  @Command
  fun oauthBrowser(invoke: Invoke) {
    host.runOnUiThread { OAuthBrowser.launch(host, invoke) }
  }

  @Command
  fun unmeteredWifi(invoke: Invoke) {
    val connectivity = host.getSystemService(ConnectivityManager::class.java)
    invoke.resolveObject(connectivity.getNetworkCapabilities(connectivity.activeNetwork)?.unmeteredWifi() == true)
  }

  private fun run(invoke: Invoke, action: () -> Any?) {
    io.execute {
      try {
        val result = action()
        if (result == null) invoke.resolve() else invoke.resolveObject(result)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "Document access failed")
      }
    }
  }

  private fun children(tree: Uri): Map<String, Uri> {
    val folder = Documents.buildChildDocumentsUriUsingTree(tree, Documents.getTreeDocumentId(tree))
    val columns = arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE)
    val entries = mutableMapOf<String, Uri>()
    requireNotNull(resolver.query(folder, columns, null, null, null)).use { cursor ->
      check(!cursor.extras.getBoolean(Documents.EXTRA_LOADING) && !cursor.extras.containsKey(Documents.EXTRA_ERROR))
      while (cursor.moveToNext()) {
        if (cursor.getString(2) == Document.MIME_TYPE_DIR) continue
        val uri = Documents.buildDocumentUriUsingTree(tree, cursor.getString(1))
        check(entries.put(cursor.getString(0), uri) == null)
      }
    }
    return entries
  }

  @Command
  fun copyLog(invoke: Invoke) {
    host.runOnUiThread {
      try {
        val text = invoke.getArgs().getString("text")
        host.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(host.getString(R.string.app_name), text))
        invoke.resolve()
      } catch (e: Exception) {
        invoke.reject("clipboard")
      }
    }
  }

  @Command
  fun deviceAlbums(invoke: Invoke) {
    val args = invoke.getArgs()
    if (args.optBoolean("original") && !media.originals() && media.access() != "denied") {
      requestPermissionForAlias("original", invoke, "albumsGranted")
    } else if (args.getBoolean("request") && media.access() != "full") {
      val alias = when {
        Build.VERSION.SDK_INT >= 34 -> "partial"
        Build.VERSION.SDK_INT >= 33 -> "images"
        else -> "legacy"
      }
      requestPermissionForAlias(alias, invoke, "albumsGranted")
    } else albumsGranted(invoke)
  }

  @PermissionCallback
  fun albumsGranted(invoke: Invoke) = run(invoke) { media.list(invoke.getArgs().getJSONArray("albums")) }

  @Command
  fun deviceImage(invoke: Invoke) = media.image(invoke)

  @Command
  fun deviceChecksums(invoke: Invoke) = media.checksums(invoke)

  @Command
  fun copyDevice(invoke: Invoke) = run(invoke) {
    val args = invoke.getArgs()
    media.copy(args.getString("path"), File(args.getString("directory")))
  }

  @Command
  fun pickPhotos(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      // Some providers expose camera RAW files as application/octet-stream.
      type = "*/*"
      putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
    }
    startActivityForResult(invoke, intent, "photosPicked")
  }

  @ActivityCallback
  fun photosPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
    if (result.resultCode != Activity.RESULT_OK) return@run null
    val data = result.data ?: return@run null
    val uri = data.data ?: return@run null
    check(uri.scheme == "content")
    if (data.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION != 0) {
      runCatching { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
    uri.toString()
  }

  @Command
  fun removableCards(invoke: Invoke) = run(invoke) { sources.cards(storage) }

  private fun requestedVolume(invoke: Invoke) = invoke.getArgs().optString("volume").takeIf { it.isNotEmpty() }

  @Command
  fun pickUploadSource(invoke: Invoke) {
    val id = requestedVolume(invoke)
    val disk = id?.let { storage.storageVolumes.firstOrNull { id.equals(it.uuid, ignoreCase = true) } }
    val intent = if (disk != null && Build.VERSION.SDK_INT >= 29) disk.createOpenDocumentTreeIntent()
      else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
    startActivityForResult(invoke, intent, "uploadSourcePicked")
  }

  @ActivityCallback
  fun uploadSourcePicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
    if (result.resultCode == Activity.RESULT_OK) result.data?.let { sources.pick(it, requestedVolume(invoke)) } else null
  }

  @Command
  fun uploadFiles(invoke: Invoke) = run(invoke) {
    val args = invoke.getArgs()
    sources.page(Uri.parse(args.getString("tree")), args.getString("scan"), args.getBoolean("next"), args.optBoolean("close"))
  }

  @Command
  fun sourceThumbnail(invoke: Invoke) = run(invoke) {
    sources.thumbnail(invoke.getArgs().getString("path"))
  }

  @Command
  fun sourceChecksum(invoke: Invoke) = run(invoke) {
    sources.checksum(invoke.getArgs().getString("path"))
  }

  @Command
  fun copySource(invoke: Invoke) = run(invoke) {
    val args = invoke.getArgs()
    sources.copy(args.getString("path"), File(args.getString("directory")), args.optLong("required", -1L))
  }

  @Command
  fun pickFolder(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "folderPicked")
  }

  @ActivityCallback
  fun folderPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
    val data = result.data ?: return@run null
    if (result.resultCode != Activity.RESULT_OK) return@run null
    val tree = data.data ?: return@run null
    val flags = data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
    if (data.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION != 0) {
      runCatching { resolver.takePersistableUriPermission(tree, flags) }
    }
    selected = tree
    sources.folder(tree)
  }

  private fun input(uri: Uri) = requireNotNull(resolver.openInputStream(uri))

  private fun digest(stream: InputStream, copy: File? = null): String {
    val hash = MessageDigest.getInstance("SHA-256")
    DigestInputStream(stream, hash).use { source ->
      if (copy != null) copy.outputStream().use { source.copyTo(it) }
      else {
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        while (source.read(buffer) != -1) continue
      }
    }
    return Base64.encodeToString(hash.digest(), Base64.NO_WRAP)
  }

  @Command
  fun copyPhoto(invoke: Invoke) = run(invoke) {
    val args = invoke.getArgs()
    val file = File(args.getString("file"))
    val reopen = args.getString("reopen", null)
    val saved = reopen?.let { requireNotNull(links.getString("$it/photo", null)) }
    val device = args.getString("device", null) ?: saved?.takeIf { it.startsWith("device:") }
    if (device != null) return@run media.copyForEdit(device, file)
    val tree = when {
      reopen != null -> links.getString("$reopen/tree", null)?.let(Uri::parse)
      args.isNull("uri") -> requireNotNull(selected)
      else -> null
    }
    val files = tree?.let { children(it) }
    val photo = when {
      files != null -> files.getValue(file.name)
      saved != null -> Uri.parse(saved)
      else -> Uri.parse(args.getString("uri"))
    }
    if (saved != null) check(photo.toString() == saved)
    val edits = files?.get(file.name + ".rrdata")
    val hash = MessageDigest.getInstance("SHA-1")
    requireNotNull(resolver.openAssetFileDescriptor(photo, "r")).use { descriptor ->
      val expected = descriptor.length
      val copied = DigestInputStream(descriptor.createInputStream(), hash).use { source ->
        file.outputStream().use { source.copyTo(it) }
      }
      check(copied > 0 && (expected < 0 || copied == expected))
    }
    val version = edits?.let { digest(input(it), File(file.path + ".rrdata")) }
    // A tree grant and a single-document grant can address the same file.
    val document = if (Documents.isDocumentUri(host, photo)) {
      Documents.buildDocumentUri(requireNotNull(photo.authority), Documents.getDocumentId(photo))
    } else photo
    mapOf("tree" to tree?.toString(), "photo" to photo.toString(), "document" to document.toString(), "version" to version,
      "checksum" to hash.digest().joinToString("") { "%02x".format(it) })
  }

  private fun writable(tree: Uri) =
    resolver.persistedUriPermissions.any { it.uri == tree && it.isWritePermission } ||
      host.checkUriPermission(tree, android.os.Process.myPid(), android.os.Process.myUid(),
        Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED

  @Command
  fun openDocument(invoke: Invoke) = run(invoke) {
    val args = invoke.getArgs()
    val tree = args.getString("tree", null)?.let(Uri::parse)
    external.open(args, tree != null && writable(tree)) { digest(it.inputStream()) }
  }

  @Command
  fun closeDocument(invoke: Invoke) = run(invoke) {
    external.close(invoke.getArgs().getString("token"))
    null
  }

  private fun create(tree: Uri, name: String, data: InputStream, mime: String = "application/octet-stream"): Uri = data.use { source ->
    val parent = Documents.buildDocumentUriUsingTree(tree, Documents.getTreeDocumentId(tree))
    val uri = requireNotNull(Documents.createDocument(resolver, parent, mime, name))
    try {
      check(children(tree)[name] == uri)
      requireNotNull(resolver.openOutputStream(uri)).use { source.copyTo(it) }
      uri
    } catch (e: Exception) {
      Documents.deleteDocument(resolver, uri)
      throw e
    }
  }

  private fun edits(invoke: Invoke): InputStream {
    val args = invoke.getArgs()
    val file = File(args.getString("path") + ".rrdata")
    return if (file.exists()) file.inputStream() else args.getString("empty").byteInputStream()
  }

  private fun replace(tree: Uri, name: String, previous: Uri?, invoke: Invoke): String {
    val id = UUID.randomUUID()
    val staged = create(tree, "$id.tmp", edits(invoke))
    try {
      val version = digest(input(staged))
      check(version == digest(edits(invoke)))
      val backup = previous?.let { requireNotNull(Documents.renameDocument(resolver, it, "$id.bak")) }
      try {
        if (backup != null) {
          val path = invoke.getArgs().getString("path")
          check(digest(input(backup)) == links.getString("$path/version", null))
        }
        val published = requireNotNull(Documents.renameDocument(resolver, staged, name))
        check(children(tree)[name] == published && digest(input(published)) == version)
      } catch (e: Exception) {
        if (backup != null) Documents.renameDocument(resolver, backup, name)
        throw e
      }
      if (backup != null) Documents.deleteDocument(resolver, backup)
      return version
    } catch (e: Exception) {
      runCatching { Documents.deleteDocument(resolver, staged) }
      throw e
    }
  }

  private fun linked(invoke: Invoke, write: Boolean) = run(invoke) {
    val path = invoke.getArgs().getString("path")
    val tree = links.getString(path, null)?.let { Uri.parse(it) } ?: return@run false
    if (write) check(links.edit().putBoolean("$path/pending", true).commit())
    else if (links.getBoolean("$path/pending", false)) return@run false
    val files = children(tree)
    val name = File(path).name
    check(files[name]?.toString() == links.getString("$path/photo", null))
    val target = "$name.rrdata"
    val previous = files[target]
    check(previous?.let { digest(input(it)) } == links.getString("$path/version", null))
    if (write) {
      val version = replace(tree, target, previous, invoke)
      check(links.edit().putString("$path/version", version).remove("$path/pending").commit())
    }
    writable(tree)
  }

  @Command
  fun status(invoke: Invoke) = linked(invoke, false)

  @Command
  fun persist(invoke: Invoke) = linked(invoke, true)

  @Command
  fun shareImage(invoke: Invoke) {
    try {
      val file = File(invoke.getArgs().getString("file"))
      val uri = FileProvider.getUriForFile(host, "${host.packageName}.fileprovider", file)
      val send = Intent(Intent.ACTION_SEND).apply {
        type = "image/jpeg"
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newUri(resolver, file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      host.startActivity(Intent.createChooser(send, null))
      invoke.resolveObject(true)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "Sharing failed")
    }
  }

  @Command
  fun exportImage(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "imageFolderPicked")
  }

  @ActivityCallback
  fun imageFolderPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
    val tree = result.data?.data ?: return@run null
    val file = File(invoke.getArgs().getString("file"))
    check(file.name !in children(tree))
    create(tree, file.name, file.inputStream(), if (file.extension == "tiff") "image/tiff" else "image/jpeg")
    true
  }

  @Command
  fun exportPair(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "exportPicked")
  }

  @ActivityCallback
  fun exportPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
    val tree = result.data?.data ?: return@run null
    val photo = File(invoke.getArgs().getString("path"))
    val name = photo.name + ".rrdata"
    val files = children(tree)
    check(photo.name !in files && name !in files)
    val original = create(tree, photo.name, photo.inputStream())
    try {
      create(tree, name, edits(invoke))
    } catch (e: Exception) {
      Documents.deleteDocument(resolver, original)
      throw e
    }
    true
  }
}
