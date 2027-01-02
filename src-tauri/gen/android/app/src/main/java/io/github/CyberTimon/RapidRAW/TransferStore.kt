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
    return if (file.baseFile.exists()) JSONObject(String(file.readFully()))
    else JSONObject().put("revision", 0).put("jobs", JSONArray())
  }

  @Synchronized fun save(context: Context, scope: String, data: JSONObject) {
    data.put("revision", data.getLong("revision") + 1)
    queue(context, scope).commit(data.toString().toByteArray())
  }

  @Synchronized fun request(context: Context, args: JSONObject): Map<String, Any> {
    if (args.has("session")) {
      bind(context, args.optJSONObject("session"))
      return emptyMap()
    }
    val scope = args.getString("scope")
    val operation = args.getJSONObject("operation")
    val data = read(context, scope)
    val jobs = data.getJSONArray("jobs")
    val changes = operation.optJSONArray("changes")
    if (changes != null) {
      if (operation.getLong("revision") != data.getLong("revision")) return mapOf("conflict" to true)
      for (i in 0 until changes.length()) {
        val change = changes.getJSONObject(i)
        val id = UUID.fromString(change.getString("id")).toString()
        val index = (0 until jobs.length()).firstOrNull { jobs.getJSONObject(it).getString("id") == id }
        jobs.put(index ?: jobs.length(), change)
      }
      save(context, scope, data)
    }
    val response = mutableMapOf<String, Any>("revision" to data.getLong("revision"))
    if (changes == null && operation.optLong("since", -1) != data.getLong("revision"))
      response["jobs"] = jobs.toString()
    return response
  }
}
