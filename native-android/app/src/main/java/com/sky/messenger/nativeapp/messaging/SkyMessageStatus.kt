package com.sky.messenger.nativeapp.messaging

/**
 * Delivery state for one outgoing message.
 *
 * SENT means the SKY server accepted the encrypted envelope.
 * DELIVERED means at least one recipient device acknowledged receiving it.
 * READ means a recipient device explicitly acknowledged opening the message.
 */
enum class SkyMessageStatus {
    SENDING,
    SENT,
    DELIVERED,
    READ,
    FAILED,
}

enum class SkyMessageReceiptEvent {
    SERVER_ACCEPTED,
    RECIPIENT_DEVICE_DELIVERED,
    RECIPIENT_DEVICE_READ,
    SEND_FAILED,
    RETRY_STARTED,
}

data class SkyMessageStatusPresentation(
    val checkCount: Int,
    val read: Boolean,
    val pending: Boolean,
    val failed: Boolean,
)

object SkyMessageStatusReducer {
    fun reduce(
        current: SkyMessageStatus,
        event: SkyMessageReceiptEvent,
    ): SkyMessageStatus = when (event) {
        SkyMessageReceiptEvent.SERVER_ACCEPTED -> when (current) {
            SkyMessageStatus.SENDING, SkyMessageStatus.FAILED -> SkyMessageStatus.SENT
            else -> current
        }

        SkyMessageReceiptEvent.RECIPIENT_DEVICE_DELIVERED ->
            if (current == SkyMessageStatus.READ) SkyMessageStatus.READ
            else SkyMessageStatus.DELIVERED

        SkyMessageReceiptEvent.RECIPIENT_DEVICE_READ -> SkyMessageStatus.READ

        SkyMessageReceiptEvent.SEND_FAILED ->
            if (current == SkyMessageStatus.SENDING) SkyMessageStatus.FAILED else current

        SkyMessageReceiptEvent.RETRY_STARTED ->
            if (current == SkyMessageStatus.FAILED) SkyMessageStatus.SENDING else current
    }

    fun fromServerReceiptCounts(deliveredCount: Int, readCount: Int): SkyMessageStatus =
        when {
            readCount > 0 -> SkyMessageStatus.READ
            deliveredCount > 0 -> SkyMessageStatus.DELIVERED
            else -> SkyMessageStatus.SENT
        }

    fun presentation(status: SkyMessageStatus): SkyMessageStatusPresentation =
        when (status) {
            SkyMessageStatus.SENDING -> SkyMessageStatusPresentation(
                checkCount = 0, read = false, pending = true, failed = false,
            )
            SkyMessageStatus.SENT -> SkyMessageStatusPresentation(
                checkCount = 1, read = false, pending = false, failed = false,
            )
            SkyMessageStatus.DELIVERED -> SkyMessageStatusPresentation(
                checkCount = 2, read = false, pending = false, failed = false,
            )
            SkyMessageStatus.READ -> SkyMessageStatusPresentation(
                checkCount = 2, read = true, pending = false, failed = false,
            )
            SkyMessageStatus.FAILED -> SkyMessageStatusPresentation(
                checkCount = 0, read = false, pending = false, failed = true,
            )
        }
}
