package io.github.CyberTimon.RapidRAW

import android.content.Context
import java.io.IOException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal fun JSONObject.assignments() = listOfNotNull(optJSONObject("album")) +
  (optJSONArray("further")?.records() ?: emptyList())

internal fun JSONObject.pending(job: JSONObject): List<String> {
  if (optBoolean("waived") || has("error")) return emptyList()
  val paths = optJSONArray("paths")?.strings()?.toSet()
  val completed = optJSONArray("assigned")?.strings()?.toSet() ?: emptySet()
  val assets = optJSONArray("assets")?.strings().orEmpty() + job.items().filter { item ->
    item.confirmed() && (paths == null || item.getString("path") in paths)
  }.map { it.getString("assetId") }
  return assets.distinct().filterNot { it in completed }
}

// Each step commits the result for a single membership. After a lost reply
// the next run first asks the server about that exact asset and destination.
internal class TransferAlbums(
  private val app: Context,
  private val session: JSONObject,
  private val client: TransferClient,
  private val job: JSONObject,
  private val album: JSONObject,
  private val running: () -> Boolean,
) {
  private val scope = session.getString("scope")
  private val intent = album.getString("intent")

  private fun commit(action: (JSONObject) -> Unit) {
    if (!running()) throw TransferError("interrupted")
    val saved = TransferStore.update(app,scope,job.getString("id")) { live ->
      if (!live.available() || !running()) return@update false
      val target = live.assignments().find { it.optString("intent") == intent } ?: return@update false
      if (target.optBoolean("waived")) return@update false
      action(target)
      true
    }
    if (!saved) throw TransferError("interrupted")
  }

  private fun destination(): String {
    if (album.has("id")) return UUID.fromString(album.getString("id")).toString()
    val shared = TransferStore.read(app,scope).getJSONArray("jobs").records().flatMap { it.assignments() }
      .filter { it.optString("intent") == intent }
    val known = shared.find { it.has("id") }?.getString("id")
    if (known != null) {
      commit { it.put("id",known).remove("creating") }
      return UUID.fromString(known).toString()
    }
    if (shared.any { it.optBoolean("creating") }) {
      // A matching name is insufficient proof. Reconcile available targets
      // before asking for the explicit choice. Never repeat the create.
      commit { it.put("creating",true) }
      client.request("/albums")
      throw TransferError("unconfirmed")
    }
    commit { it.put("creating", true) }
    val response = client.request("/albums", "POST", JSONObject().put("albumName", album.getString("name")))
    val id = UUID.fromString(JSONObject(response).getString("id")).toString()
    commit { it.put("id",id).remove("creating") }
    return id
  }

  private fun assign(id: String, asset: String) {
    val assetId = UUID.fromString(asset).toString()
    val current = JSONArray(client.request("/albums?assetId=$assetId"))
    if (current.records().any { it.optString("id") == id }) return
    val owner = session.getString("user")
    val target = JSONArray(client.request("/albums")).records().find { it.optString("id") == id }
      ?: throw TransferError("changed")
    val editable = target.optString("ownerId") == owner || target.optJSONObject("owner")?.optString("id") == owner ||
      target.optJSONArray("albumUsers")?.records()?.any {
        it.optJSONObject("user")?.optString("id") == owner && it.optString("role") in setOf("owner","editor")
      } == true
    if (!editable) throw TransferError("forbidden")
    // Owning the original alone does not grant album permission.
    val photo = JSONObject(client.request("/assets/$assetId"))
    if (photo.optString("id") != assetId || photo.optString("ownerId") != owner ||
      photo.optBoolean("isTrashed") || !photo.isNull("deletedAt")) throw TransferError("changed")
    val payload = JSONObject().put("ids",JSONArray().put(assetId))
    val results = JSONArray(client.request("/albums/$id/assets", "PUT", payload))
    val result = results.records().find { it.optString("id") == assetId } ?: throw TransferError("changed")
    if (!result.optBoolean("success") && result.optString("error") != "duplicate") throw TransferError("forbidden")
  }

  fun step() {
    try {
      client.authenticate()
      val pending = album.pending(job)
      val asset = pending.first()
      val destination = destination()
      assign(destination, asset)
      commit { target ->
        val completed = target.optJSONArray("assigned") ?: JSONArray()
        target.put("assigned",completed.put(asset)).put("remaining",JSONArray(pending.drop(1)))
        target.remove("retryAt")
        target.remove("attempts")
      }
    } catch (e: Exception) {
      val reason = when (e) {
        is TransferError -> e.reason
        is IOException -> "offline"
        else -> "changed"
      }
      when (reason) {
        "unauthorized" -> { TransferStore.expire(app,session); throw e }
        "interrupted", "wifi" -> return
        "offline" -> commit {
          val attempts = (it.optInt("attempts") + 1).coerceAtMost(9)
          it.put("attempts",attempts).put("retryAt",System.currentTimeMillis() + (15000L shl attempts))
        }
        else -> commit { it.put("error",reason).put("remaining",JSONArray(album.pending(job))) }
      }
    }
  }
}
