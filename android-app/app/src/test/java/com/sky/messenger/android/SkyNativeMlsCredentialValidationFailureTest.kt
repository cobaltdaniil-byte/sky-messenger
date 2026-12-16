package com.sky.messenger.android

import org.junit.Assert.assertEquals
import org.junit.Test

class SkyNativeMlsCredentialValidationFailureTest {
    @Test
    fun mapsPersistedCredentialRejectionToTheStableUiCode() {
        assertEquals(
            "mls_credential_rejected",
            SkyNativeMlsCredentialValidationFailure.fromStored("credential_rejected"),
        )
    }

    @Test
    fun mapsPersistedSenderMismatchToTheStableUiCode() {
        assertEquals(
            "mls_delivery_sender_mismatch",
            SkyNativeMlsCredentialValidationFailure.fromStored("delivery_sender_mismatch"),
        )
    }

    @Test
    fun unknownOrMissingQuarantineCodeFailsClosed() {
        assertEquals(
            "mls_credential_rejected",
            SkyNativeMlsCredentialValidationFailure.fromStored(null),
        )
        assertEquals(
            "mls_credential_rejected",
            SkyNativeMlsCredentialValidationFailure.fromStored("unexpected"),
        )
    }
}
