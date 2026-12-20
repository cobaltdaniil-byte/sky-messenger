package com.sky.messenger.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyVoicePlaybackMathTest {
    @Test
    fun seekPositionClampsToTheRecordingBounds() {
        assertEquals(0L, SkyVoicePlaybackMath.seekPositionMs(-0.2f, 30_000L))
        assertEquals(15_000L, SkyVoicePlaybackMath.seekPositionMs(0.5f, 30_000L))
        assertEquals(30_000L, SkyVoicePlaybackMath.seekPositionMs(1.5f, 30_000L))
        assertEquals(0L, SkyVoicePlaybackMath.seekPositionMs(Float.NaN, 30_000L))
        assertEquals(0L, SkyVoicePlaybackMath.seekPositionMs(0.5f, 0L))
    }

    @Test
    fun clockFormattingHandlesMinutesAndLongVoiceNotes() {
        assertEquals("0:00", SkyVoicePlaybackMath.formatClock(0L))
        assertEquals("0:09", SkyVoicePlaybackMath.formatClock(9_999L))
        assertEquals("1:05", SkyVoicePlaybackMath.formatClock(65_000L))
        assertEquals("12:34", SkyVoicePlaybackMath.formatClock(754_000L))
    }

    @Test
    fun waveformSamplesAreStableAndFitTheUiRange() {
        val bytes = ByteArray(4_096) { index -> ((index * 37) % 256).toByte() }
        val first = SkyVoicePlaybackMath.waveformSamples(bytes, 64)
        val second = SkyVoicePlaybackMath.waveformSamples(bytes, 64)
        assertEquals(first, second)
        assertEquals(64, first.size)
        assertTrue(first.all { it in 10..100 })
    }

    @Test
    fun placeholderWaveformIsDeterministicAndBounded() {
        val first = SkyVoicePlaybackMath.placeholderWaveform("voice-id", 48)
        assertEquals(first, SkyVoicePlaybackMath.placeholderWaveform("voice-id", 48))
        assertEquals(48, first.size)
        assertTrue(first.all { it in 10..100 })
    }
}
