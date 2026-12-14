package com.sky.messenger.nativeapp.calls

import java.util.ArrayDeque

/**
 * Bounded queue for remote ICE candidates that can arrive before setRemoteDescription
 * completes. ICE payloads are transient signalling data and are cleared on call end.
 */
internal class SkyRemoteIceBuffer<T>(
    private val capacity: Int = DEFAULT_CAPACITY,
) {
    enum class OfferResult {
        QUEUED,
        APPLY_NOW,
        REJECTED,
    }

    private val pending = ArrayDeque<T>()
    private var remoteDescriptionReady = false

    init {
        require(capacity > 0) { "remote_ice_capacity_invalid" }
    }

    @Synchronized
    fun offer(candidate: T): OfferResult {
        if (remoteDescriptionReady) return OfferResult.APPLY_NOW
        if (pending.size >= capacity) return OfferResult.REJECTED
        pending.addLast(candidate)
        return OfferResult.QUEUED
    }

    @Synchronized
    fun remoteDescriptionApplied(): List<T> {
        remoteDescriptionReady = true
        val flushed = ArrayList<T>(pending.size)
        while (pending.isNotEmpty()) flushed.add(pending.removeFirst())
        return flushed
    }

    @Synchronized
    fun clear() {
        pending.clear()
        remoteDescriptionReady = false
    }

    private companion object {
        const val DEFAULT_CAPACITY = 128
    }
}
