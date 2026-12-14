package com.sky.messenger.nativeapp.messaging

import org.junit.Assert.assertEquals
import org.junit.Test

class SkyMessageStatusReducerTest {
    @Test
    fun serverAcceptanceProducesOneCheckAndDeviceDeliveryProducesTwo() {
        val sent = SkyMessageStatusReducer.reduce(
            SkyMessageStatus.SENDING,
            SkyMessageReceiptEvent.SERVER_ACCEPTED,
        )
        assertEquals(SkyMessageStatus.SENT, sent)
        assertEquals(1, SkyMessageStatusReducer.presentation(sent).checkCount)

        val delivered = SkyMessageStatusReducer.reduce(
            sent,
            SkyMessageReceiptEvent.RECIPIENT_DEVICE_DELIVERED,
        )
        assertEquals(SkyMessageStatus.DELIVERED, delivered)
        assertEquals(2, SkyMessageStatusReducer.presentation(delivered).checkCount)
        assertEquals(false, SkyMessageStatusReducer.presentation(delivered).read)
    }

    @Test
    fun readReceiptImpliesDeliveryAndProducesBlueDoubleCheckPresentation() {
        val read = SkyMessageStatusReducer.reduce(
            SkyMessageStatus.SENDING,
            SkyMessageReceiptEvent.RECIPIENT_DEVICE_READ,
        )
        assertEquals(SkyMessageStatus.READ, read)
        val presentation = SkyMessageStatusReducer.presentation(read)
        assertEquals(2, presentation.checkCount)
        assertEquals(true, presentation.read)
        assertEquals(false, presentation.pending)
    }

    @Test
    fun staleReceiptsCannotDowngradeReadState() {
        val read = SkyMessageStatus.READ
        assertEquals(
            SkyMessageStatus.READ,
            SkyMessageStatusReducer.reduce(
                read,
                SkyMessageReceiptEvent.SERVER_ACCEPTED,
            ),
        )
        assertEquals(
            SkyMessageStatus.READ,
            SkyMessageStatusReducer.reduce(
                read,
                SkyMessageReceiptEvent.RECIPIENT_DEVICE_DELIVERED,
            ),
        )
    }

    @Test
    fun failedSendCanRetryButLateFailureCannotUndoServerAcceptance() {
        val failed = SkyMessageStatusReducer.reduce(
            SkyMessageStatus.SENDING,
            SkyMessageReceiptEvent.SEND_FAILED,
        )
        assertEquals(SkyMessageStatus.FAILED, failed)
        assertEquals(
            SkyMessageStatus.SENDING,
            SkyMessageStatusReducer.reduce(failed, SkyMessageReceiptEvent.RETRY_STARTED),
        )
        assertEquals(
            SkyMessageStatus.SENT,
            SkyMessageStatusReducer.reduce(
                SkyMessageStatus.SENT,
                SkyMessageReceiptEvent.SEND_FAILED,
            ),
        )
    }
}


    @Test
    fun mapsServerReceiptCountersToOneTwoGreyAndTwoBlueChecks() {
        assertEquals(
            SkyMessageStatus.SENT,
            SkyMessageStatusReducer.fromServerReceiptCounts(deliveredCount = 0, readCount = 0),
        )
        assertEquals(
            SkyMessageStatus.DELIVERED,
            SkyMessageStatusReducer.fromServerReceiptCounts(deliveredCount = 1, readCount = 0),
        )
        assertEquals(
            SkyMessageStatus.READ,
            SkyMessageStatusReducer.fromServerReceiptCounts(deliveredCount = 1, readCount = 1),
        )
        assertEquals(
            SkyMessageStatus.READ,
            SkyMessageStatusReducer.fromServerReceiptCounts(deliveredCount = 0, readCount = 1),
        )
    }
