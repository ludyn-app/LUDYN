package com.ludyn.android

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Seals what the phone keeps about its link to the computer (mobile/src/link/link-store.ts) with an AES-256-GCM key the
// Android Keystore holds and never lets out; in StrongBox when the phone has one.
// The sealed blob is the 12-byte IV the Keystore picked, then the ciphertext and tag. A blob that no longer opens (the
// key is gone: app data cleared, or restored onto another phone) reads as nothing: the phone is simply not paired.
internal object LinkVault {
  private const val ALIAS = "ludyn-link-v1"
  private const val TRANSFORM = "AES/GCM/NoPadding"

  private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun key(): SecretKey {
    (keyStore().getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    fun make(strongBox: Boolean): SecretKey {
      val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setIsStrongBoxBacked(strongBox)
        .build()
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      generator.init(spec)
      return generator.generateKey()
    }
    return try {
      make(Build.VERSION.SDK_INT >= 28)
    } catch (e: StrongBoxUnavailableException) {
      make(false)
    }
  }

  fun seal(plain: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORM)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val iv = cipher.iv
    check(iv.size == 12) { "Unexpected IV length." }
    return iv + cipher.doFinal(plain)
  }

  /** Null when the blob does not open with this phone's key. */
  fun open(sealed: ByteArray): ByteArray? {
    if (sealed.size < 12 + 16) return null
    val entry = keyStore().getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry ?: return null
    return try {
      val cipher = Cipher.getInstance(TRANSFORM)
      cipher.init(Cipher.DECRYPT_MODE, entry.secretKey, GCMParameterSpec(128, sealed.copyOfRange(0, 12)))
      cipher.doFinal(sealed.copyOfRange(12, sealed.size))
    } catch (e: AEADBadTagException) {
      null
    }
  }
}
