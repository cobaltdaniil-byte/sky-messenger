package com.sky.messenger.nativeapp.network

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class SkyContactMatch(
    val phoneNumber: String,
    val accountId: String,
    val accountName: String,
    val accountVerified: Boolean,
    val phoneOwnershipVerified: Boolean,
)

/**
 * Explicit, authenticated contact discovery.
 *
 * The app sends normalized E.164 numbers over HTTPS for one-time matching.
 * The API does not persist the submitted address-book numbers; it compares
 * server-keyed digests against users who opted in to phone discovery.
 */
class SkyContactDiscoveryApi(context: Context) {
    private val http = SkyHttpClient(
        context.applicationContext,
        SkyApiConfiguration.fromBuildConfiguration(),
    )

    suspend fun isOwnPhoneDiscoveryEnabled(): Boolean =
        http.getJson("/api/v1/contacts/phone").optBoolean("phoneDiscoveryEnabled")

    suspend fun enableOwnPhone(phoneNumber: String) {
        val response = http.postJson(
            "/api/v1/contacts/phone",
            JSONObject()
                .put("phoneNumber", phoneNumber)
                .put("allowDiscovery", true),
        )
        if (!response.optBoolean("phoneDiscoveryEnabled")) {
            throw SkyNetworkException("phone_discovery_enable_not_confirmed")
        }
    }

    suspend fun disableOwnPhone() {
        val response = http.postJson(
            "/api/v1/contacts/phone/remove",
            JSONObject(),
        )
        if (response.optBoolean("phoneDiscoveryEnabled")) {
            throw SkyNetworkException("phone_discovery_disable_not_confirmed")
        }
    }

    suspend fun matchContacts(phoneNumbers: List<String>): List<SkyContactMatch> {
        val uniqueNumbers = phoneNumbers.distinct()
        require(uniqueNumbers.isNotEmpty() && uniqueNumbers.size <= MAX_LOOKUP_NUMBERS) {
            "contact_lookup_batch_invalid"
        }

        val payload = JSONObject().put("phoneNumbers", JSONArray(uniqueNumbers))
        val response = http.postJson("/api/v1/contacts/match", payload)
        val items = response.optJSONArray("matches") ?: JSONArray()
        return buildList(items.length()) {
            for (index in 0 until items.length()) {
                val item = items.optJSONObject(index) ?: continue
                val account = item.optJSONObject("account") ?: continue
                val phone = item.optString("phoneNumber")
                val id = account.optString("id")
                val name = account.optString("name")
                if (phone.isBlank() || id.isBlank() || name.isBlank()) continue
                add(
                    SkyContactMatch(
                        phoneNumber = phone,
                        accountId = id,
                        accountName = name,
                        accountVerified = account.optBoolean("verified"),
                        phoneOwnershipVerified = item.optBoolean("phoneOwnershipVerified"),
                    ),
                )
            }
        }
    }

    private companion object {
        const val MAX_LOOKUP_NUMBERS = 250
    }
}
