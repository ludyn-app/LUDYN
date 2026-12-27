package com.ludyn.android

import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.spec.NamedParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// The primitives the phone's Noise code takes (mobile/src/link/noise.ts Primitives), all from Android's own JCA
// (Conscrypt): no third-party crypto. X25519 is "XDH", from API 33 (minSdk 33).
// Raw 32-byte X25519 keys go in and out through the fixed DER prefixes of PKCS#8 and X.509 (RFC 8410), as the computer's
// src/core/phone/noise.ts does with node:crypto. Bytes cross to JavaScript as hex (small: a letter is at most 64 KiB).
internal object LinkCrypto {
  private val PKCS8_X25519 = hex("302e020100300506032b656e04220420")
  private val X509_X25519 = hex("302a300506032b656e032100")
  private val random = SecureRandom()

  fun generateKeyPair(): Pair<ByteArray, ByteArray> {
    val generator = KeyPairGenerator.getInstance("XDH")
    generator.initialize(NamedParameterSpec.X25519)
    val pair = generator.generateKeyPair()
    return rawPrivate(pair.private.encoded) to rawPublic(pair.public.encoded)
  }

  /** X25519(private, 9): the public key of a known private key (the test vectors give private keys only). */
  fun publicKeyOf(privateKey: ByteArray): ByteArray {
    val base = ByteArray(32).also { it[0] = 9 }
    return x25519(privateKey, base)
  }

  fun x25519(privateKey: ByteArray, publicKey: ByteArray): ByteArray {
    require(privateKey.size == 32 && publicKey.size == 32) { "X25519 keys are 32 bytes." }
    val factory = KeyFactory.getInstance("XDH")
    val agreement = KeyAgreement.getInstance("XDH")
    agreement.init(factory.generatePrivate(PKCS8EncodedKeySpec(PKCS8_X25519 + privateKey)))
    agreement.doPhase(factory.generatePublic(X509EncodedKeySpec(X509_X25519 + publicKey)), true)
    return agreement.generateSecret()
  }

  fun sha256(data: ByteArray): ByteArray = java.security.MessageDigest.getInstance("SHA-256").digest(data)

  fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
    // HMAC pads a short key with zeros, so an empty key is the same as 32 zero bytes (SecretKeySpec refuses empty keys).
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(if (key.isEmpty()) ByteArray(32) else key, "HmacSHA256"))
    return mac.doFinal(data)
  }

  fun aesGcmSeal(key: ByteArray, nonce: ByteArray, ad: ByteArray, plaintext: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
    cipher.updateAAD(ad)
    return cipher.doFinal(plaintext)
  }

  /** Null when the tag does not match. */
  fun aesGcmOpen(key: ByteArray, nonce: ByteArray, ad: ByteArray, sealed: ByteArray): ByteArray? {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
    cipher.updateAAD(ad)
    return try {
      cipher.doFinal(sealed)
    } catch (e: AEADBadTagException) {
      null
    }
  }

  fun random(length: Int): ByteArray = ByteArray(length).also { random.nextBytes(it) }

  private fun rawPrivate(der: ByteArray): ByteArray {
    check(der.size == PKCS8_X25519.size + 32 && der.copyOfRange(0, PKCS8_X25519.size).contentEquals(PKCS8_X25519)) { "Unexpected X25519 private key encoding." }
    return der.copyOfRange(PKCS8_X25519.size, der.size)
  }

  private fun rawPublic(der: ByteArray): ByteArray {
    check(der.size == X509_X25519.size + 32 && der.copyOfRange(0, X509_X25519.size).contentEquals(X509_X25519)) { "Unexpected X25519 public key encoding." }
    return der.copyOfRange(X509_X25519.size, der.size)
  }

  fun hex(text: String): ByteArray {
    require(text.length % 2 == 0) { "Not hex." }
    return ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  }

  fun toHex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }
}
