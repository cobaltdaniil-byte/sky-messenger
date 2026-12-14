package com.sky.messenger.nativeapp.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SkyRemoteIceBufferTest {
    @Test
    fun candidatesArrivingBeforeRemoteSdpAreFlushedInArrivalOrder() {
        val buffer = SkyRemoteIceBuffer<String>(capacity = 3)

        assertEquals(SkyRemoteIceBuffer.OfferResult.QUEUED, buffer.offer("candidate-1"))
        assertEquals(SkyRemoteIceBuffer.OfferResult.QUEUED, buffer.offer("candidate-2"))
        assertEquals(
            listOf("candidate-1", "candidate-2"),
            buffer.remoteDescriptionApplied(),
        )
        assertEquals(
            SkyRemoteIceBuffer.OfferResult.APPLY_NOW,
            buffer.offer("candidate-3"),
        )
        assertEquals(emptyList<String>(), buffer.remoteDescriptionApplied())
    }

    @Test
    fun queueIsBoundedAndRejectsOverflow() {
        val buffer = SkyRemoteIceBuffer<String>(capacity = 2)

        assertEquals(SkyRemoteIceBuffer.OfferResult.QUEUED, buffer.offer("candidate-1"))
        assertEquals(SkyRemoteIceBuffer.OfferResult.QUEUED, buffer.offer("candidate-2"))
        assertEquals(SkyRemoteIceBuffer.OfferResult.REJECTED, buffer.offer("candidate-3"))
        assertEquals(listOf("candidate-1", "candidate-2"), buffer.remoteDescriptionApplied())
    }

    @Test
    fun clearDropsPendingCandidatesAndResetsRemoteDescriptionState() {
        val buffer = SkyRemoteIceBuffer<String>(capacity = 2)

        buffer.offer("old-candidate")
        buffer.clear()

        assertEquals(
            SkyRemoteIceBuffer.OfferResult.QUEUED,
            buffer.offer("new-call-candidate"),
        )
        assertEquals(
            listOf("new-call-candidate"),
            buffer.remoteDescriptionApplied(),
        )
    }

    @Test
    fun capacityMustBePositive() {
        assertThrows(IllegalArgumentException::class.java) {
            SkyRemoteIceBuffer<String>(capacity = 0)
        }
    }
}
