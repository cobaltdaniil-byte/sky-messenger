package com.sky.messenger.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyVoiceMessageFormatTest {
    private val validMediaId = "62d9bce2-5a25-45a1-82f7-7487b45ccbb8"

    @Test
    fun parsesWebmVoiceMarkerV1() {
        val marker = """SKY_VOICE_V1:{"version":1,"mediaId":"$validMediaId","contentType":"audio/webm","durationMs":12500,"sizeBytes":12048}"""

        val parsed = SkyVoiceMessageFormat.parse(marker)

        assertEquals(1, parsed?.version)
        assertEquals(validMediaId, parsed?.mediaId)
        assertEquals("audio/webm", parsed?.contentType)
        assertEquals(12_500L, parsed?.durationMs)
        assertEquals(12_048, parsed?.sizeBytes)
        assertTrue(SkyVoiceMessageFormat.isMarker(marker))
    }

    @Test
    fun createsBrowserCompatibleVoiceMarkerAndRoundTrips() {
        val marker = SkyVoiceMessageFormat.create(
            mediaId = validMediaId,
            contentType = "audio/webm",
            durationMs = 12_500L,
            sizeBytes = 12_048,
        )

        assertTrue(marker.startsWith(SkyVoiceMessageFormat.PREFIX))
        val parsed = SkyVoiceMessageFormat.parse(marker)
        assertEquals(validMediaId, parsed?.mediaId)
        assertEquals("audio/webm", parsed?.contentType)
        assertEquals(12_500L, parsed?.durationMs)
        assertEquals(12_048, parsed?.sizeBytes)
    }

    @Test
    fun createRejectsUnsupportedVoiceMetadata() {
        assertThrows(IllegalArgumentException::class.java) {
            SkyVoiceMessageFormat.create(validMediaId, "video/webm", 1_000L, 100)
        }
        assertThrows(IllegalArgumentException::class.java) {
            SkyVoiceMessageFormat.create(validMediaId, "audio/webm", 999L, 100)
        }
    }

    @Test
    fun acceptsOtherSupportedBrowserAudioTypes() {
        val marker = """SKY_VOICE_V1:{"version":1,"mediaId":"$validMediaId","contentType":"audio/ogg","durationMs":1000,"sizeBytes":1}"""

        assertEquals("audio/ogg", SkyVoiceMessageFormat.parse(marker)?.contentType)
    }

    @Test
    fun rejectsWrongVersionAndUnknownContentType() {
        val wrongVersion = """SKY_VOICE_V1:{"version":2,"mediaId":"$validMediaId","contentType":"audio/webm","durationMs":1000,"sizeBytes":1}"""
        val wrongType = """SKY_VOICE_V1:{"version":1,"mediaId":"$validMediaId","contentType":"video/webm","durationMs":1000,"sizeBytes":1}"""

        assertNull(SkyVoiceMessageFormat.parse(wrongVersion))
        assertNull(SkyVoiceMessageFormat.parse(wrongType))
    }

    @Test
    fun rejectsInvalidBoundsAndMalformedJson() {
        val tooLong = """SKY_VOICE_V1:{"version":1,"mediaId":"$validMediaId","contentType":"audio/webm","durationMs":120001,"sizeBytes":1}"""
        val tooLarge = """SKY_VOICE_V1:{"version":1,"mediaId":"$validMediaId","contentType":"audio/webm","durationMs":1000,"sizeBytes":6291457}"""
        val malformed = "SKY_VOICE_V1:{not-json}"

        assertNull(SkyVoiceMessageFormat.parse(tooLong))
        assertNull(SkyVoiceMessageFormat.parse(tooLarge))
        assertNull(SkyVoiceMessageFormat.parse(malformed))
        assertTrue(SkyVoiceMessageFormat.isMarker(malformed))
    }

    @Test
    fun ignoresUnrelatedMessageText() {
        assertFalse(SkyVoiceMessageFormat.isMarker("Привет"))
        assertNull(SkyVoiceMessageFormat.parse("Привет"))
    }
}
