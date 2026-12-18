package com.sky.messenger.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Call metadata is stored locally as AES-GCM ciphertext under a dedicated Android Keystore alias. */
class SkyNativeCallHistoryStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("sky_call_history_encrypted_v1", Context.MODE_PRIVATE)

    @Synchronized
    fun list(): List<SkyNativeCallLogEntry> {
        val encoded = prefs.getString("history", null) ?: return emptyList()
        val bytes = try { Base64.decode(encoded, Base64.NO_WRAP) } catch (_: Exception) { return emptyList() }
        if (bytes.size !in 29..256_000) {
            bytes.fill(0)
            return emptyList()
        }
        val nonce = bytes.copyOfRange(0, 12)
        val ciphertext = bytes.copyOfRange(12, bytes.size)
        bytes.fill(0)
        val plain = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, nonce))
            cipher.doFinal(ciphertext)
        } catch (_: Exception) {
            ByteArray(0)
        } finally {
            nonce.fill(0)
            ciphertext.fill(0)
        }
        if (plain.isEmpty()) return emptyList()
        return try {
            val array = JSONArray(String(plain, Charsets.UTF_8))
            (0 until array.length()).mapNotNull { index ->
                val item = array.optJSONObject(index) ?: return@mapNotNull null
                val id = item.optString("conversationId")
                if (!UUID_PATTERN.matches(id)) return@mapNotNull null
                SkyNativeCallLogEntry(
                    conversationId = id,
                    peerName = item.optString("peerName").take(64),
                    direction = item.optString("direction").takeIf { it == "incoming" || it == "outgoing" } ?: "outgoing",
                    media = item.optString("media").takeIf { it == "video" } ?: "audio",
                    result = item.optString("result").take(24),
                    startedAt = item.optLong("startedAt", 0L),
                    durationSeconds = item.optLong("durationSeconds", 0L).coerceAtLeast(0L),
                )
            }.take(100)
        } catch (_: Exception) {
            emptyList()
        } finally {
            plain.fill(0)
        }
    }

    @Synchronized
    fun add(entry: SkyNativeCallLogEntry) {
        val entries = (list().filterNot {
            it.conversationId == entry.conversationId && it.startedAt == entry.startedAt
        } + entry).sortedByDescending { it.startedAt }.take(100)
        val array = JSONArray()
        entries.forEach { item ->
            array.put(JSONObject()
                .put("conversationId", item.conversationId)
                .put("peerName", item.peerName.take(64))
                .put("direction", item.direction)
                .put("media", item.media)
                .put("result", item.result)
                .put("startedAt", item.startedAt)
                .put("durationSeconds", item.durationSeconds))
        }
        val plain = array.toString().toByteArray(Charsets.UTF_8)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val sealed = cipher.doFinal(plain)
            val combined = cipher.iv + sealed
            try {
                prefs.edit().putString("history", Base64.encodeToString(combined, Base64.NO_WRAP)).apply()
            } finally {
                sealed.fill(0)
                combined.fill(0)
            }
        } finally {
            plain.fill(0)
        }
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val KEY_ALIAS = "sky.native.call-history.v1"
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
    }
}
