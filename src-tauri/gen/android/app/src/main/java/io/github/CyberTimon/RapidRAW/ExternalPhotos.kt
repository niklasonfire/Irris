package io.github.CyberTimon.RapidRAW

import android.content.SharedPreferences
import app.tauri.plugin.JSObject
import java.io.File

// Serialized with the existing sidecar writer on DocumentsPlugin.io. A working
// photo lives only as long as its editor. Metadata and the reopen grant survive.
internal class ExternalPhotos(private val links: SharedPreferences) {
  private val current = "external-document"
  private val token = "external-session"

  fun close(session: String?) {
    if (session != links.getString(token, null)) return
    val path = links.getString(current, null) ?: return
    val photo = File(path)
    check(!photo.exists() || photo.delete())
    check(links.edit().remove(current).remove(token).commit())
  }

  fun open(args: JSObject, writable: Boolean, digest: (File) -> String): Map<String, Boolean> {
    close(links.getString(token, null))
    val path = args.getString("path")
    val photo = File(path)
    check(photo.parentFile!!.isDirectory || photo.parentFile!!.mkdirs())
    val staged = File(args.getString("file"))
    val local = File("$path.rrdata")
    val incoming = File("$staged.rrdata")
    val tree = args.getString("tree", null)
    val previous = links.getString("$path/version", null)
    val remote = args.getString("version", null)
    val localVersion = if (local.exists()) digest(local) else null
    val decision = resolveEdits(tree != null, localVersion, previous, remote, args.getBoolean("valid"))
    val conflict = decision == EditSource.CONFLICT
    if (decision == EditSource.FOLDER) check(incoming.renameTo(local))

    val prefs = links.edit()
      .putString(current, path).putString(token, args.getString("token"))
      .putString("$path/photo", args.getString("photo"))
      .putString("$path/tree", tree)
      .putString(path, tree?.takeUnless { conflict || !writable })
    // Only a matching source may become a new baseline. A single-file open or
    // failed write must never make a conflicting version safe to overwrite.
    if (tree != null && !conflict) prefs.putString("$path/version", remote).remove("$path/pending")
    check(prefs.commit())
    check(staged.renameTo(photo))
    return mapOf("linked" to (writable && !conflict), "conflict" to conflict)
  }
}

internal enum class EditSource { LOCAL, FOLDER, CONFLICT }

internal fun resolveEdits(folder: Boolean, local: String?, previous: String?, remote: String?, valid: Boolean): EditSource =
  when {
    !folder -> EditSource.LOCAL
    !valid -> EditSource.CONFLICT
    local == null -> if (remote != null) EditSource.FOLDER else EditSource.LOCAL
    local == remote || remote == previous -> EditSource.LOCAL
    local == previous && remote != null -> EditSource.FOLDER
    else -> EditSource.CONFLICT
  }
