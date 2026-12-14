package io.github.viren070.aiostreams

import android.app.Activity
import android.content.pm.ActivityInfo
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/** The window as the player asks for it: full screen (in landscape on a phone), and awake while playing. */
class PlayerWindow(private val activity: Activity) {
    var fullscreen = false
        private set

    fun setFullscreen(on: Boolean) {
        val window = activity.window
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        if (on) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            bars.show(WindowInsetsCompat.Type.systemBars())
        }
        // A tablet plays whichever way up it is held.
        val phone = activity.resources.configuration.smallestScreenWidthDp < 600
        activity.requestedOrientation =
            if (on && phone) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        fullscreen = on
    }

    private val handler = Handler(Looper.getMainLooper())
    private val release = Runnable {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /**
     * Lets go only once playback has stayed stopped for a while. A live channel
     * reconnecting, a channel change or a switch of engine stops the player for a
     * moment, and dropping the flag then starts the screensaver at once when the
     * remote was last touched longer ago than the screen timeout.
     */
    fun keepAwake(on: Boolean) {
        handler.removeCallbacks(release)
        if (on) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            handler.postDelayed(release, RELEASE_AFTER_MS)
        }
    }

    private companion object {
        const val RELEASE_AFTER_MS = 30_000L
    }
}
