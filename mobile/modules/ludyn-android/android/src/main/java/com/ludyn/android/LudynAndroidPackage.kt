package com.ludyn.android

import android.app.Activity
import android.content.Context
import android.os.Bundle
import expo.modules.core.BasePackage
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// Tells the module whether the main activity was just created afresh or restored by Android (after the system ended
// the app in the background, or with "Don't keep activities"). A restored activity gets its old launch intent again:
// if that was a share already kept, it must not be kept twice. Found by Expo's
// autolinking, which picks up *Package.kt files that import expo.modules.core.BasePackage.
class LudynAndroidPackage : BasePackage() {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
        LaunchState.restored = savedInstanceState != null
      }
    })
}

internal object LaunchState {
  @Volatile var restored = false
}
