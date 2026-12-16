package com.sky.messenger.android

import java.nio.ByteBuffer
import java.nio.ByteOrder

internal data class SkyNativeMlsGroupBootstrap(
    val groupId: ByteArray,
    val commit: ByteArray,
    val welcome: ByteArray,
) {
    companion object {
        private val MAGIC = byteArrayOf(0x53, 0x4b, 0x59, 0x4d, 0x4c, 0x53, 0x31)
        private const val MAX_GROUP_ID_BYTES = 256
        private const val MAX_PACKET_BYTES = 256 * 1024

        /** Parses the native length-prefixed frame and erases its temporary copy. */
        fun decodeAndErase(frame: ByteArray): SkyNativeMlsGroupBootstrap {
            try {
                require(frame.size >= MAGIC.size + 12) { "mls_group_bootstrap_frame_invalid" }
                val input = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
                val magic = ByteArray(MAGIC.size)
                input.get(magic)
                require(magic.contentEquals(MAGIC)) { "mls_group_bootstrap_magic_invalid" }
                val groupLength = input.int
                val commitLength = input.int
                val welcomeLength = input.int
                require(groupLength in 1..MAX_GROUP_ID_BYTES) { "mls_group_id_size_invalid" }
                require(commitLength in 1..MAX_PACKET_BYTES && welcomeLength in 1..MAX_PACKET_BYTES) {
                    "mls_group_bootstrap_packet_size_invalid"
                }
                require(input.remaining() == groupLength + commitLength + welcomeLength) {
                    "mls_group_bootstrap_frame_length_invalid"
                }
                val groupId = ByteArray(groupLength).also(input::get)
                val commit = ByteArray(commitLength).also(input::get)
                val welcome = ByteArray(welcomeLength).also(input::get)
                return SkyNativeMlsGroupBootstrap(groupId, commit, welcome)
            } finally {
                frame.fill(0)
            }
        }
    }
}
