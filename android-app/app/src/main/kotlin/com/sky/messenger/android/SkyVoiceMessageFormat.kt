package com.sky.messenger.android

import org.json.JSONObject

/**
 * Metadata marker used by the browser voice-message format SKY_VOICE_V1.
 * Audio bytes are stored separately and fetched from the authenticated media endpoint.
 */
internal data class SkyVoiceMessageMetadata(
    val version: Int,
    val mediaId: String,
    val contentType: String,
    val durationMs: Long,
    val sizeBytes: Int,
)

internal object SkyVoiceMessageFormat {
    const val PREFIX = "SKY_VOICE_V1:"
    private const val MAX_MARKER_LENGTH = 512
    const val MAX_MEDIA_BYTES = 6 * 1024 * 1024
    private val UUID_PATTERN = Regex(
        "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        RegexOption.IGNORE_CASE,
    )
    private val CONTENT_TYPES = setOf("audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg")

    fun create(
        mediaId: String,
        contentType: String,
        durationMs: Long,
        sizeBytes: Int,
    ): String {
        val normalizedType = contentType.lowercase()
        require(UUID_PATTERN.matches(mediaId)) { "invalid_voice_media_id" }
        require(normalizedType in CONTENT_TYPES) { "invalid_voice_content_type" }
        require(durationMs in 1_000L..120_000L) { "invalid_voice_duration" }
        require(sizeBytes in 1..MAX_MEDIA_BYTES) { "invalid_voice_size" }
        return PREFIX + JSONObject()
            .put("version", 1)
            .put("mediaId", mediaId.lowercase())
            .put("contentType", normalizedType)
            .put("durationMs", durationMs)
            .put("sizeBytes", sizeBytes)
            .toString()
    }

    fun isMarker(value: String?): Boolean = value?.startsWith(PREFIX) == true

    fun parse(value: String?): SkyVoiceMessageMetadata? {
        if (!isMarker(value) || value == null || value.length > MAX_MARKER_LENGTH) return null
        return try {
            val json = JSONObject(value.substring(PREFIX.length))
            val versionValue = json.opt("version")
            val durationValue = json.opt("durationMs")
            val sizeValue = json.opt("sizeBytes")
            if (versionValue !is Number || durationValue !is Number || sizeValue !is Number) {
                return null
            }
            val version = versionValue.toInt()
            val duration = durationValue.toLong()
            val size = sizeValue.toLong()
            val mediaId = json.optString("mediaId", "")
            val contentType = json.optString("contentType", "").lowercase()
            if (version != 1 ||
                !UUID_PATTERN.matches(mediaId) ||
                contentType !in CONTENT_TYPES ||
                duration !in 1_000L..120_000L ||
                size !in 1L..MAX_MEDIA_BYTES.toLong()) {
                return null
            }
            SkyVoiceMessageMetadata(version, mediaId.lowercase(), contentType, duration, size.toInt())
        } catch (_: Exception) {
            null
        }
    }
}
