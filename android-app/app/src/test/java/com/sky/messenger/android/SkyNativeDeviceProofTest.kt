package com.sky.messenger.android

import org.junit.Assert.assertArrayEquals
import org.junit.Test
import java.nio.charset.StandardCharsets

class SkyNativeDeviceProofTest {
    @Test
    fun registrationPayloadMatchesServerCanonicalFormat() {
        val actual = SkyNativeDeviceProof.registrationPayload(
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
        )
        val expected = (
            "SKY-DEVICE-REGISTRATION-v1\n" +
                "123456789\n" +
                "123e4567-e89b-42d3-a456-426614174000\n" +
                "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n" +
                "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE"
            ).toByteArray(StandardCharsets.UTF_8)
        assertArrayEquals(expected, actual)
    }

    @Test
    fun requestProofPayloadMatchesServerCanonicalFormatIncludingBinding() {
        val actual = SkyNativeDeviceProof.requestPayload(
            accountPublicId = "123456789",
            deviceId = "123e4567-e89b-42d3-a456-426614174000",
            method = "post",
            pathAndQuery = "/api/v1/conversations/123e4567-e89b-42d3-a456-426614174001/mls/deliveries",
            timestamp = "1797331200000",
            nonce = "123e4567-e89b-42d3-a456-426614174002",
            bodyDigest = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            requestBinding = "application\nclient-message-id-00000001\n\n\n\n\n",
        )
        val expected = (
            "SKY-DEVICE-REQUEST-v1\n" +
                "123456789\n" +
                "123e4567-e89b-42d3-a456-426614174000\n" +
                "POST\n" +
                "/api/v1/conversations/123e4567-e89b-42d3-a456-426614174001/mls/deliveries\n" +
                "1797331200000\n" +
                "123e4567-e89b-42d3-a456-426614174002\n" +
                "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n" +
                "application\nclient-message-id-00000001\n\n\n\n\n"
            ).toByteArray(StandardCharsets.UTF_8)
        assertArrayEquals(expected, actual)
    }

    @Test
    fun requestProofPayloadPreservesEmptyBindingForNonDeliveryRoutes() {
        val actual = SkyNativeDeviceProof.requestPayload(
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
            "GET",
            "/api/v1/conversations/123e4567-e89b-42d3-a456-426614174001/mls/deliveries?after=0%3A&limit=25",
            "1797331200000",
            "123e4567-e89b-42d3-a456-426614174002",
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        )
        val text = String(actual, StandardCharsets.UTF_8)
        assert(text.endsWith("\n"))
        assert(text.count { it.code == 10 } == 14)
    }
}
