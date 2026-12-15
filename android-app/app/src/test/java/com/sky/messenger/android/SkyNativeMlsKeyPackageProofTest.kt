package com.sky.messenger.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.nio.charset.StandardCharsets

class SkyNativeMlsKeyPackageProofTest {
    @Test
    fun attestationPayloadMatchesServerCanonicalFormat() {
        val actual = SkyNativeMlsKeyPackageProof.attestationPayload(
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
            "123e4567-e89b-42d3-a456-426614174001",
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        )
        val expected = (
            "SKY-MLS-KEYPACKAGE-ATTESTATION-v1\\n" +
                "123456789\\n" +
                "123e4567-e89b-42d3-a456-426614174000\\n" +
                "123e4567-e89b-42d3-a456-426614174001\\n" +
                "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
            ).toByteArray(StandardCharsets.UTF_8)
        assertArrayEquals(expected, actual)
    }

    @Test
    fun attestationPayloadRejectsMalformedDigest() {
        assertThrows(IllegalArgumentException::class.java) {
            SkyNativeMlsKeyPackageProof.attestationPayload(
                "123456789",
                "123e4567-e89b-42d3-a456-426614174000",
                "123e4567-e89b-42d3-a456-426614174001",
                "not-a-sha256-digest",
            )
        }
    }
}
