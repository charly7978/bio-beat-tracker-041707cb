package com.biobeat.tracker

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import androidx.core.net.toUri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.ArrayDeque

@ExperimentalCamera2Interop
class MainActivity : ComponentActivity() {
    private lateinit var monitor: PpgMonitor
    private lateinit var guide: FingerGuide
    private lateinit var status: TextView
    private lateinit var bpm: TextView
    private lateinit var control: Button
    private lateinit var camera: PpgCamera
    private val handler = Handler(Looper.getMainLooper())
    private val output = ArrayDeque<PpgReading>()
    private var pending = false
    private var requested = false
    private var foreground = false
    private var retryCount = 0
    private var connectAt = 0L
    private var healthySince = 0L
    private var plotTimeOffset: Long? = null
    private var lastState = ContactState.WAITING
    private var lastPulseAt = 0L
    private var lastValidAt = 0L
    private var lastDisplayedBpm: Int? = null
    private var permissionSettings = false

    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) begin()
        else {
            permissionSettings = !shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)
            setStatus(R.string.error_permission)
            control.setText(if (permissionSettings) R.string.settings else R.string.retry)
        }
    }

    private val watchdog = object : Runnable {
        override fun run() {
            if (!foreground || !requested) return
            val now = SystemClock.elapsedRealtime()
            val lastFrame = camera.lastArrival
            if (now - maxOf(connectAt, lastFrame) >= if (lastFrame == 0L) 5_000L else 1_750L) {
                reconnect(R.string.error_timeout, true)
                return
            }
            if (lastFrame > 0 && now - lastFrame >= 420L) {
                updateBpm(null)
                setStatus(R.string.reconnecting)
                guide.update(ContactState.RECOVERING, false, clearPulse = true)
                healthySince = 0L
            }
            handler.postDelayed(this, 180L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requested = savedInstanceState?.getBoolean(MEASURE_KEY) ?: false
        WindowCompat.setDecorFitsSystemWindows(window, false)
        createInterface()
        camera = PpgCamera(this, ::enqueue, ::reconnect)
        immersive()
    }

    private fun createInterface() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(MonitorColors.surface)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.systemBars())
            view.setPadding(safe.left + dp(15), safe.top + dp(8), safe.right + dp(15), safe.bottom + dp(7))
            insets
        }
        val header = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            val heading = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                addView(label(getString(R.string.monitor_title), 19, MonitorColors.text, bold = true))
                addView(label(getString(R.string.monitor_scope), 12, MonitorColors.secondary))
            }
            addView(heading, LinearLayout.LayoutParams(0, -2, 1f))
            bpm = label(getString(R.string.bpm_waiting), 26, MonitorColors.mint, bold = true).apply {
                setPadding(dp(12), 0, 0, 0)
                gravity = Gravity.END
            }
            addView(bpm, LinearLayout.LayoutParams(-2, -2))
        }
        monitor = PpgMonitor(this)
        val footer = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            guide = FingerGuide(this@MainActivity)
            addView(guide, LinearLayout.LayoutParams(dp(50), dp(62)))
            status = label(getString(R.string.intro), 15, MonitorColors.text).apply {
                accessibilityLiveRegion = TextView.ACCESSIBILITY_LIVE_REGION_POLITE
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(9), dp(4), dp(9), dp(4))
            }
            addView(status, LinearLayout.LayoutParams(0, -2, 1f))
            control = Button(this@MainActivity).apply {
                setText(R.string.start)
                isAllCaps = false
                textSize = 15f
                minHeight = dp(48)
                minimumHeight = dp(48)
                setPadding(dp(15), dp(8), dp(15), dp(8))
                setTextColor(MonitorColors.surface)
                background = GradientDrawable().apply {
                    setColor(MonitorColors.mint)
                    cornerRadius = dp(15).toFloat()
                }
                setOnClickListener { toggle() }
            }
            addView(control, LinearLayout.LayoutParams(-2, -2))
        }
        root.addView(header, LinearLayout.LayoutParams(-1, -2))
        root.addView(monitor, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(footer, LinearLayout.LayoutParams(-1, -2))
        setContentView(root)
    }

    private fun label(text: CharSequence, size: Int, color: Int, bold: Boolean = false) = TextView(this).apply {
        this.text = text
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

    private fun immersive() {
        WindowCompat.getInsetsController(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) immersive()
    }

    private fun toggle() {
        if (requested) {
            requested = false
            release()
            setStatus(R.string.paused)
            control.setText(R.string.start)
            return
        }
        when {
            checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> begin()
            permissionSettings -> startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:$packageName".toUri()))
            else -> permission.launch(Manifest.permission.CAMERA)
        }
    }

    private fun begin() {
        requested = true
        permissionSettings = false
        retryCount = 0
        if (foreground) openCamera()
    }

    private fun openCamera() {
        setStatus(R.string.starting)
        control.setText(R.string.stop)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        monitor.setActive(true)
        connectAt = SystemClock.elapsedRealtime()
        camera.start()
        handler.removeCallbacks(watchdog)
        handler.postDelayed(watchdog, 200L)
    }

    private fun enqueue(reading: PpgReading) {
        synchronized(output) {
            if (output.size == 256) output.removeFirst()
            output.addLast(reading)
            if (pending) return
            pending = true
        }
        handler.post(::showReadings)
    }

    private fun showReadings() {
        val readings = synchronized(output) {
            pending = false
            output.toList().also { output.clear() }
        }
        if (!requested || !foreground) return
        var newest: PpgReading? = null
        var pulse = false
        for (reading in readings) {
            if (reading.state == ContactState.WAITING || reading.clearsPulse ||
                (reading.waveform != null && reading.startsSegment)) {
                monitor.segment()
                lastPulseAt = 0L
                pulse = false
            }
            if (reading.waveform != null) {
                val offset = plotTimeOffset ?: (SystemClock.elapsedRealtime() - reading.timeMs).also {
                    plotTimeOffset = it
                }
                monitor.append(reading, reading.timeMs + offset)
                lastValidAt = reading.timeMs
            }
            if (reading.peakMs != null) {
                lastPulseAt = reading.peakMs
                pulse = true
            }
            newest = reading
        }
        val reading = newest ?: return
        // Ignore isolated rejected frames while a recent observed pulse and sample
        // are still current. The trace only receives observations in either case.
        val transient = reading.state == ContactState.RECOVERING && reading.waveform == null &&
            lastState == ContactState.MEASURING && lastPulseAt > 0L && reading.timeMs - lastValidAt in 0L..100L
        if (transient) {
            guide.update(lastState, pulse)
            return
        }
        setStatus(when (reading.state) {
            ContactState.WAITING -> R.string.waiting
            ContactState.ACQUIRING -> R.string.acquiring
            ContactState.MEASURING -> R.string.measuring
            ContactState.RECOVERING -> R.string.recovering
        })
        guide.update(reading.state, pulse, clearPulse = lastPulseAt == 0L)
        updateBpm(reading.bpm)
        lastState = reading.state
        val now = SystemClock.elapsedRealtime()
        if (healthySince == 0L) healthySince = now
        if (now - healthySince >= 3_000L) retryCount = 0
    }

    private fun updateBpm(value: Int?) {
        if (lastDisplayedBpm == value) return
        lastDisplayedBpm = value
        bpm.text = if (value == null) getString(R.string.bpm_waiting) else getString(R.string.bpm_value, value)
    }

    private fun setStatus(resource: Int) {
        val message = getText(resource)
        if (status.text != message) status.text = message
    }

    private fun reconnect(resource: Int, canRetry: Boolean) {
        release()
        if (requested && foreground && canRetry && retryCount < 2) {
            retryCount++
            setStatus(R.string.reconnecting)
            handler.postDelayed({ if (requested && foreground) openCamera() }, 400L)
        } else {
            requested = false
            setStatus(resource)
            control.setText(R.string.retry)
        }
    }

    private fun release() {
        camera.stop()
        handler.removeCallbacksAndMessages(null)
        synchronized(output) {
            output.clear()
            pending = false
        }
        healthySince = 0L
        plotTimeOffset = null
        lastState = ContactState.WAITING
        lastPulseAt = 0L
        lastValidAt = 0L
        updateBpm(null)
        guide.update(ContactState.WAITING, false)
        monitor.segment()
        monitor.setActive(false)
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    override fun onResume() {
        super.onResume()
        foreground = true
        val allowed = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        when {
            allowed && permissionSettings -> begin()
            allowed && requested -> openCamera()
            requested -> {
                requested = false
                setStatus(R.string.error_permission)
                control.setText(R.string.retry)
            }
        }
    }

    override fun onPause() {
        foreground = false
        release()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(MEASURE_KEY, requested)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        camera.close()
        super.onDestroy()
    }

    private companion object { const val MEASURE_KEY = "measurementRequested" }
}
