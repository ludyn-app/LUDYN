package com.ludyn.android

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.view.View
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest
import java.util.UUID

// What the notebook needs from Android that React Native does not give:
// - the system bars' insets, so nothing sits under the status bar or the gesture bar (edge to edge);
// - the app's version and when it was installed or updated (Settings, ph.set.ver);
// - a fresh id for each note (java.util.UUID, from the platform's SecureRandom).
// - the crypto primitives of the phone's Noise code (LinkCrypto.kt), bytes as hex;
// - sealing what the phone keeps about its link with a Keystore key (LinkVault.kt), this phone's name as the
//   computer will show it, and the mailbox address this build was made with (a string resource the config plugin
//   writes from LUDYN_MAILBOX_URL; "" for none);
// - text shared in from another app: ACTION_SEND with text/plain only, and the name of the app it came from
//   (Activity.getReferrer() -> PackageManager label; nothing when that is unknown, never the package name).
private const val PREFS = "ludyn-share"
private const val TAKEN = "taken-launch-share"

class LudynAndroidModule : Module() {
  private var lastInsets: Map<String, Double>? = null

  override fun definition() = ModuleDefinition {
    Name("LudynAndroid")

    Events("onInsets", "onShared", "onPairLink")

    // The scanner's preview (QrScannerView.kt). Only in a build with an https mailbox is the CAMERA permission there.
    View(QrScannerView::class) {
      Events("onCode", "onTrouble")
      Prop("active") { view: QrScannerView, active: Boolean -> view.setActive(active) }
    }

    // The camera: the app's own words first, then Android's question. Resolves to whether it may be used.
    AsyncFunction("askCamera") { promise: Promise ->
      val context = appContext.reactContext ?: return@AsyncFunction promise.resolve(false)
      if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) return@AsyncFunction promise.resolve(true)
      val permissions = appContext.permissions ?: return@AsyncFunction promise.resolve(false)
      permissions.askForPermissions({ result -> promise.resolve(result[Manifest.permission.CAMERA]?.status == PermissionsStatus.GRANTED) }, Manifest.permission.CAMERA)
    }

    Function("hasCamera") {
      val context = appContext.reactContext ?: return@Function false
      ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    }

    Function("newId") {
      UUID.randomUUID().toString()
    }

    Function("appInfo") {
      val context = appContext.reactContext ?: return@Function null
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      mapOf("version" to (info.versionName ?: ""), "updatedAt" to info.lastUpdateTime.toDouble())
    }

    Function("insets") {
      lastInsets
    }

    Function("cryptoGenerateKeyPair") {
      val (privateKey, publicKey) = LinkCrypto.generateKeyPair()
      mapOf("privateKey" to LinkCrypto.toHex(privateKey), "publicKey" to LinkCrypto.toHex(publicKey))
    }
    Function("cryptoPublicKeyOf") { privateKey: String -> LinkCrypto.toHex(LinkCrypto.publicKeyOf(LinkCrypto.hex(privateKey))) }
    Function("cryptoX25519") { privateKey: String, publicKey: String ->
      LinkCrypto.toHex(LinkCrypto.x25519(LinkCrypto.hex(privateKey), LinkCrypto.hex(publicKey)))
    }
    Function("cryptoSha256") { data: String -> LinkCrypto.toHex(LinkCrypto.sha256(LinkCrypto.hex(data))) }
    Function("cryptoHmacSha256") { key: String, data: String -> LinkCrypto.toHex(LinkCrypto.hmacSha256(LinkCrypto.hex(key), LinkCrypto.hex(data))) }
    Function("cryptoAesGcmSeal") { key: String, nonce: String, ad: String, plaintext: String ->
      LinkCrypto.toHex(LinkCrypto.aesGcmSeal(LinkCrypto.hex(key), LinkCrypto.hex(nonce), LinkCrypto.hex(ad), LinkCrypto.hex(plaintext)))
    }
    Function("cryptoAesGcmOpen") { key: String, nonce: String, ad: String, sealed: String ->
      LinkCrypto.aesGcmOpen(LinkCrypto.hex(key), LinkCrypto.hex(nonce), LinkCrypto.hex(ad), LinkCrypto.hex(sealed))?.let { LinkCrypto.toHex(it) }
    }
    Function("vaultSeal") { plain: String -> LinkCrypto.toHex(LinkVault.seal(LinkCrypto.hex(plain))) }
    Function("vaultOpen") { sealed: String -> LinkVault.open(LinkCrypto.hex(sealed))?.let { LinkCrypto.toHex(it) } }

    Function("phoneName") {
      val context = appContext.reactContext ?: return@Function Build.MODEL ?: ""
      // The name the user gave the phone (Settings › About), readable without a permission; else the model.
      Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: (Build.MODEL ?: "")
    }

    Function("mailboxUrl") {
      val context = appContext.reactContext ?: return@Function ""
      val id = context.resources.getIdentifier("ludyn_mailbox_url", "string", context.packageName)
      if (id == 0) "" else context.getString(id).trim()
    }

    Function("cryptoRandom") { length: Int -> LinkCrypto.toHex(LinkCrypto.random(length)) }

    // A share that opened the app: JavaScript asks once it is running, and keeps it as a note at once (SQLite).
    // Android hands the same launch intent over again when the activity is restored (savedInstanceState) or reopened
    // from the recent apps screen. Such a replay is skipped only if this very share was taken before (its fingerprint
    // is kept in SharedPreferences when taken), so a share the app never got to keep is still kept, and a new share
    // with the same words, which comes fresh, is kept too.
    Function("takeShared") {
      val activity = appContext.currentActivity ?: return@Function null
      val intent = activity.intent ?: return@Function null
      val shared = readShare(activity, intent) ?: return@Function null
      val print = fingerprint(intent, activity.referrer?.toString() ?: "")
      val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val replay = LaunchState.restored || (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
      if (replay && prefs.getString(TAKEN, null) == print) return@Function null
      prefs.edit().putString(TAKEN, print).commit()
      activity.intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
      shared
    }

    // A pairing link that opened the app (the computer's QR code through the system camera, or the mailbox's page):
    // given out once, then the launch intent is the plain one, so a restore or the recent apps screen does not pair again.
    Function("takePairLink") {
      val activity = appContext.currentActivity ?: return@Function null
      val link = readPairLink(activity.intent) ?: return@Function null
      if (LaunchState.restored || (activity.intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return@Function null
      activity.intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
      link
    }

    // A share or a pairing link while the app is already open (launchMode singleTask). The referrer is this share's
    // only while onNewIntent runs (Android puts the old one back afterwards), so it is read here, not later.
    OnNewIntent { intent ->
      readPairLink(intent)?.let {
        sendEvent("onPairLink", mapOf("link" to it))
        return@OnNewIntent
      }
      val shared = readShare(appContext.currentActivity, intent) ?: return@OnNewIntent
      sendEvent("onShared", shared)
    }

    OnActivityEntersForeground {
      val view = appContext.currentActivity?.window?.decorView ?: return@OnActivityEntersForeground
      view.post { watchInsets(view) }
    }
  }

  /** SHA-256 over what makes a launch share this one: the words, the subject, the type and who sent it. */
  private fun fingerprint(intent: Intent, referrer: String): String {
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: ""
    val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString() ?: ""
    val whole = listOf(intent.action ?: "", intent.type ?: "", referrer, subject, text).joinToString("\u0000")
    return MessageDigest.getInstance("SHA-256").digest(whole.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
  }

  /** The link of an ACTION_VIEW intent for /pair (https) or ludyn://pair; JavaScript reads and checks the ticket. */
  private fun readPairLink(intent: Intent?): String? {
    if (intent?.action != Intent.ACTION_VIEW) return null
    val data = intent.data ?: return null
    val ok = (data.scheme == "https" && (data.path == "/pair" || data.path == "/pair/")) || (data.scheme == "ludyn" && data.host == "pair")
    return if (ok) data.toString() else null
  }

  private fun readShare(activity: Activity?, intent: Intent): Map<String, String>? {
    if (intent.action != Intent.ACTION_SEND) return null
    if (intent.type?.substringBefore(';')?.trim() != "text/plain") return null
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: return null
    val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString() ?: ""
    return mapOf("text" to text, "subject" to subject, "fromApp" to sourceName(activity))
  }

  /** The sending app's name as the phone shows it, or "" when it is not known. */
  private fun sourceName(activity: Activity?): String {
    val referrer = activity?.referrer ?: return ""
    if (referrer.scheme != "android-app") return ""
    val pkg = referrer.host ?: return ""
    if (pkg == activity.packageName) return ""
    return try {
      val pm = activity.packageManager
      val label = pm.getApplicationLabel(pm.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))).toString().trim()
      if (label == pkg) "" else label
    } catch (e: PackageManager.NameNotFoundException) {
      // Android 11+ hides apps this one may not see (package visibility): then the source is simply unknown.
      ""
    }
  }

  private fun toDp(insets: WindowInsetsCompat, view: View): Map<String, Double> {
    val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val density = view.resources.displayMetrics.density.toDouble()
    return mapOf(
      "top" to bars.top / density,
      "bottom" to bars.bottom / density,
      "left" to bars.left / density,
      "right" to bars.right / density,
    )
  }

  private fun report(insets: WindowInsetsCompat, view: View) {
    val now = toDp(insets, view)
    if (now != lastInsets) {
      lastInsets = now
      sendEvent("onInsets", now)
    }
  }

  private fun watchInsets(view: View) {
    // The decor view's own handling still runs (onApplyWindowInsets), so React Native's views get the insets as before.
    ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
      report(insets, v)
      ViewCompat.onApplyWindowInsets(v, insets)
    }
    ViewCompat.getRootWindowInsets(view)?.let { report(it, view) }
    ViewCompat.requestApplyInsets(view)
  }
}
