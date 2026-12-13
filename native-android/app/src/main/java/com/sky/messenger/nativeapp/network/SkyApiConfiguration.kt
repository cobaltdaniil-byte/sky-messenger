package com.sky.messenger.nativeapp.network

import com.sky.messenger.nativeapp.BuildConfig
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

class SkyNetworkException(
    val code: String,
    val httpStatus: Int? = null,
    cause: Throwable? = null,
) : Exception(code, cause)

data class SkyApiConfiguration private constructor(
    val baseUrl: HttpUrl,
) {
    fun resolveApiPath(path: String): HttpUrl {
        if (!path.startsWith("/api/v1/") ||
            path.contains("..") ||
            path.contains('\\') ||
            path.any { it.code < 0x20 }
        ) {
            throw SkyNetworkException("api_path_invalid")
        }

        val resolved = baseUrl.resolve(path)
            ?: throw SkyNetworkException("api_path_invalid")
        if (!resolved.encodedPath.startsWith("/api/v1/") ||
            !resolved.isHttps || resolved.host != baseUrl.host || resolved.port != baseUrl.port
        ) {
            throw SkyNetworkException("api_origin_mismatch")
        }
        return resolved
    }

    companion object {
        fun fromBuildConfiguration(): SkyApiConfiguration =
            fromBaseUrl(BuildConfig.SKY_API_BASE_URL)

        fun fromBaseUrl(value: String): SkyApiConfiguration {
            val parsed = value.trim().toHttpUrlOrNull()
                ?: throw SkyNetworkException("api_base_url_missing_or_invalid")
            if (!parsed.isHttps ||
                parsed.username.isNotEmpty() ||
                parsed.password.isNotEmpty() ||
                parsed.encodedPath != "/" ||
                parsed.query != null ||
                parsed.fragment != null ||
                parsed.port != 443
            ) {
                throw SkyNetworkException("api_base_url_must_be_https_origin")
            }
            return SkyApiConfiguration(
                parsed.newBuilder()
                    .encodedPath("/")
                    .query(null)
                    .fragment(null)
                    .build(),
            )
        }
    }
}
