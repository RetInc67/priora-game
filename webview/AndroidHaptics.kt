package com.priora.web

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.webkit.JavascriptInterface
import org.json.JSONArray

/** Register only on the game's own local WebView, under the name AndroidHaptics. */
class AndroidHaptics(context: Context) {
    @Suppress("DEPRECATION")
    private val motor: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        context.getSystemService(VibratorManager::class.java)?.defaultVibrator
    } else {
        context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

    @Suppress("DEPRECATION")
    @JavascriptInterface
    fun vibrate(patternJson: String, amplitude: Int): Boolean {
        val vibrator = motor ?: return false
        if (patternJson.length > 128) return false
        return runCatching {
            val seq = JSONArray(patternJson)
            if (!vibrator.hasVibrator() || seq.length() !in 1..9) return false
            val times = LongArray(seq.length()) { seq.getLong(it).coerceIn(1L, 180L) }
            if (times.sum() > 600L) return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val level = if (vibrator.hasAmplitudeControl()) amplitude.coerceIn(1,255)
                    else VibrationEffect.DEFAULT_AMPLITUDE
                val levels = IntArray(times.size) { if (it % 2 == 0) level else 0 }
                vibrator.vibrate(VibrationEffect.createWaveform(times, levels, -1))
            } else {
                vibrator.vibrate(longArrayOf(0L) + times, -1)
            }
            true
        }.getOrDefault(false)
    }

    @JavascriptInterface
    fun cancel() { runCatching { motor?.cancel() } }
}
