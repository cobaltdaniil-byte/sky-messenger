package com.sky.messenger.android

import android.content.Context

/**
 * Opens an existing SKY recovery-key envelope locally with the user's 12-word
 * BIP-39 phrase. The phrase is never sent over the network. The restored master
 * key is immediately re-encrypted by AndroidKeyStore before the temporary bytes
 * are cleared.
 */
class SkyNativeAccountRecovery(context: Context) {
    private val phrases = SkyRecoveryPhrase(context.applicationContext)
    private val masterKeys = SkyAccountMasterKeyStore(context.applicationContext)

    fun restoreFromRecoveryPhrase(
        accountPublicId: String,
        recoveryPhrase: String,
        serializedRecoveryEnvelope: String,
    ): ByteArray {
        var seed: ByteArray? = null
        var masterKey: ByteArray? = null
        try {
            seed = phrases.deriveSeed(recoveryPhrase)
            masterKey = SkyEnvelopeCrypto.restoreMasterKeyFromRecovery(
                seed,
                serializedRecoveryEnvelope,
            )
            masterKeys.save(accountPublicId, masterKey)
            return masterKey.copyOf()
        } finally {
            seed?.fill(0)
            masterKey?.fill(0)
        }
    }

    fun isRecoveryPhraseValid(recoveryPhrase: String): Boolean =
        phrases.isValid(recoveryPhrase)
}
