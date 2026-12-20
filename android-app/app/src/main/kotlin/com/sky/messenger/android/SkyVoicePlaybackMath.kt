package com.sky.messenger.android

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sqrt

internal object SkyVoicePlaybackMath {
    fun seekPositionMs(fraction: Float, durationMs: Long): Long {
        if (durationMs <= 0L) return 0L
        val safeFraction = if (fraction.isFinite()) fraction.coerceIn(0f, 1f) else 0f
        return (durationMs.toDouble() * safeFraction.toDouble()).toLong()
            .coerceIn(0L, durationMs)
    }

    fun formatClock(positionMs: Long): String {
        val totalSeconds = (positionMs.coerceAtLeast(0L) / 1_000L)
        return "%d:%02d".format(totalSeconds / 60L, totalSeconds % 60L)
    }

    /** Stable placeholder bars before media is loaded; replaced with media-derived bars on first play. */
    fun placeholderWaveform(seed: String, count: Int = 56): List<Int> {
        val size = count.coerceIn(12, 120)
        var state = seed.hashCode().toLong().let { if (it == 0L) 0x5EEDL else it }
        var previous = 24
        return List(size) {
            state = (state * 1_103_515_245L + 12_345L) and 0x7fffffffL
            val random = ((state ushr 8) % 78L).toInt() + 10
            previous = ((previous * 2) + random) / 3
            previous.coerceIn(10, 100)
        }
    }

    /**
     * Builds a compact visual envelope from the encoded media bytes. Compressed voice
     * codecs are not PCM, so this is a stable visual preview rather than audio analysis.
     */
    fun waveformSamples(audioBytes: ByteArray, count: Int = 56): List<Int> {
        if (audioBytes.isEmpty()) return placeholderWaveform("empty", count)
        val size = count.coerceIn(12, 120)
        return List(size) { index ->
            val start = (index.toLong() * audioBytes.size / size).toInt()
            val end = max(start + 1, ((index + 1L) * audioBytes.size / size).toInt())
                .coerceAtMost(audioBytes.size)
            var sum = 0.0
            var samples = 0
            var cursor = start
            while (cursor < end) {
                val value = audioBytes[cursor].toInt() and 0xff
                val centered = abs(value - 128).toDouble() / 128.0
                sum += centered * centered
                samples += 1
                cursor += max(1, (end - start) / 80)
            }
            val level = if (samples == 0) 0.28 else sqrt(sum / samples)
            (12.0 + level * 88.0).toInt().coerceIn(10, 100)
        }
    }
}
