package com.sky.messenger.nativeapp.network

import okhttp3.Interceptor
import okhttp3.Response

internal class SkySessionCookiePolicyInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        try {
            response.headers("Set-Cookie").forEach(SkySessionCookiePolicy::validateSetCookieHeader)
        } catch (error: Exception) {
            response.close()
            throw error
        }
        return response
    }
}
