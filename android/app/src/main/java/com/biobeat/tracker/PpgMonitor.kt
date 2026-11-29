package com.biobeat.tracker

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.os.SystemClock
import android.view.View
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max

internal object MonitorColors {
    val surface = Color.rgb(10, 18, 23)
    val text = Color.rgb(234, 247, 244)
    val secondary = Color.rgb(167, 192, 192)
    val mint = Color.rgb(140, 235, 209)
    val amber = Color.rgb(244, 197, 134)
}

internal class PpgMonitor(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val points = FloatArray(CAPACITY)
    private val milliseconds = LongArray(CAPACITY)
    private val breaks = BooleanArray(CAPACITY)
    private val grid = Path()
    private val trace = Path()
    private val trail = Path()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private var visibleCount = 0
    private var writeIndex = 0
    private var latestTime = 0L
    private var latestArrival = 0L
    private var latestDraw = 0L
    private var animating = false
    private var newSegment = true
    private var scale = 0.006f
    private var left = 0f
    private var top = 0f
    private var right = 0f
    private var bottom = 0f
    private var horizonX = 0f
    private var horizonY = 0f

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    fun append(reading: PpgReading, plotTime: Long) {
        val value = reading.waveform ?: return
        points[writeIndex] = value
        milliseconds[writeIndex] = plotTime
        breaks[writeIndex] = newSegment || reading.startsSegment
        writeIndex = (writeIndex + 1) % CAPACITY
        visibleCount = (visibleCount + 1).coerceAtMost(CAPACITY)
        latestTime = plotTime
        latestArrival = SystemClock.elapsedRealtime()
        newSegment = false
        postInvalidateOnAnimation()
    }

    fun segment() { newSegment = true }

    fun setActive(active: Boolean) {
        animating = active
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        left = 13f * density
        right = max(left + 1, w - 13f * density)
        top = 6f * density
        bottom = max(top + 1, h - 6f * density)
        horizonX = left + 0.67f * (right - left)
        horizonY = top - 0.45f * (bottom - top)
        grid.reset()
        for (column in 0..16) {
            val x = left + (right - left) * column / 16f
            grid.moveTo(x, bottom)
            grid.lineTo(projectX(x, 0.29f), projectY(top, 0.29f))
        }
        for (row in 0..8) {
            val fraction = row / 8f
            val depth = 0.29f * fraction
            val y = bottom - (bottom - top) * fraction
            grid.moveTo(projectX(left, depth), projectY(y, depth))
            grid.lineTo(projectX(right, depth), projectY(y, depth))
        }
    }

    private fun projectX(x: Float, depth: Float) = horizonX + (x - horizonX) / (1f + depth)
    private fun projectY(y: Float, depth: Float) = horizonY + (y - horizonY) / (1f + depth)

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (width <= 1 || height <= 1) return
        val now = SystemClock.elapsedRealtime()
        val viewTime = latestTime + if (animating) (now - latestArrival).coerceIn(0, WINDOW_MS) else 0L
        paint.style = Paint.Style.STROKE
        paint.color = Color.rgb(35, 58, 64)
        paint.strokeWidth = density
        canvas.drawPath(grid, paint)
        if (visibleCount == 0) return

        val oldest = (writeIndex - visibleCount + CAPACITY) % CAPACITY
        val firstTime = viewTime - WINDOW_MS
        var peakAmplitude = 0.0037f
        for (i in 0 until visibleCount) {
            val index = (oldest + i) % CAPACITY
            if (milliseconds[index] >= firstTime) peakAmplitude = max(peakAmplitude, abs(points[index]))
        }
        val elapsed = (now - latestDraw).coerceIn(1, 100).toFloat()
        latestDraw = now
        val desiredScale = 1.42f * peakAmplitude
        val timeConstant = if (desiredScale > scale) 65f else 1150f
        scale += (1f - exp(-elapsed / timeConstant)) * (desiredScale - scale)
        val center = (top + bottom) / 2
        val amplitude = (bottom - top) * 0.46f / scale
        trace.reset()
        trail.reset()
        var previous = -1L
        canvas.save()
        canvas.clipRect(left, top, right, bottom)
        for (i in 0 until visibleCount) {
            val index = (oldest + i) % CAPACITY
            val time = milliseconds[index]
            if (time < firstTime - 220L) continue
            val x = right - (viewTime - time).toFloat() * (right - left) / WINDOW_MS
            val y = center - points[index] * amplitude
            val backX = projectX(x, 0.024f)
            val backY = projectY(y, 0.024f)
            if (previous < 0 || breaks[index]) {
                trace.moveTo(x, y)
                trail.moveTo(backX, backY)
            } else {
                trace.lineTo(x, y)
                trail.lineTo(backX, backY)
            }
            previous = time
        }
        paint.color = Color.rgb(37, 108, 103)
        paint.strokeWidth = 5f * density
        canvas.drawPath(trail, paint)
        paint.color = Color.rgb(54, 132, 119)
        paint.strokeWidth = 5f * density
        canvas.drawPath(trace, paint)
        paint.color = MonitorColors.mint
        paint.strokeWidth = 2.5f * density
        canvas.drawPath(trace, paint)
        canvas.restore()
        if (animating && now - latestArrival < WINDOW_MS) postInvalidateOnAnimation()
    }

    private companion object {
        const val CAPACITY = 1200
        const val WINDOW_MS = 8_000L
    }
}

internal class FingerGuide(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val silhouette = Path()
    private val ridges = Path()
    private val gradient = LinearGradient(17f, 9f, 73f, 100f,
        intArrayOf(Color.rgb(35, 64, 68), Color.rgb(13, 25, 32)), null, Shader.TileMode.CLAMP)
    private var state = ContactState.WAITING
    private var pulseUntil = 0L

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        silhouette.moveTo(22f, 88f)
        silhouette.cubicTo(17f, 80f, 16f, 72f, 16f, 60f)
        silhouette.lineTo(16f, 38f)
        silhouette.cubicTo(16f, 20f, 29f, 10f, 44f, 10f)
        silhouette.cubicTo(59f, 10f, 72f, 20f, 72f, 38f)
        silhouette.lineTo(72f, 60f)
        silhouette.cubicTo(72f, 72f, 71f, 80f, 66f, 88f)
        silhouette.cubicTo(57f, 101f, 31f, 101f, 22f, 88f)
        silhouette.close()
        for (index in 0..5) {
            val x = 21f + 4f * index
            val y = 59f + 2f * index
            ridges.moveTo(x, y + 3f)
            ridges.cubicTo(x - 3f, 26f + 4 * index, 88f - x + 3f, 26f + 4 * index, 88f - x, y)
            ridges.quadTo(88f - x, y + 11f, 80f - x, y + 15f)
        }
    }

    fun update(next: ContactState, acceptedPeak: Boolean, clearPulse: Boolean = false) {
        if (next == ContactState.WAITING || clearPulse) pulseUntil = 0
        if (acceptedPeak && android.animation.ValueAnimator.areAnimatorsEnabled()) {
            pulseUntil = SystemClock.elapsedRealtime() + 280L
        }
        if (state != next || acceptedPeak || clearPulse) invalidate()
        state = next
    }

    override fun onDraw(canvas: Canvas) {
        val pulse = ((pulseUntil - SystemClock.elapsedRealtime()) / 280f).coerceIn(0f, 1f)
        val scale = minOf(width / 88f, height / 108f)
        canvas.save()
        canvas.translate((width - 88f * scale) * 0.5f, (height - 108f * scale) * 0.5f)
        canvas.scale(scale, scale)
        paint.style = Paint.Style.FILL
        paint.shader = gradient
        canvas.drawPath(silhouette, paint)
        paint.shader = null
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 1.9f
        paint.color = when (state) {
            ContactState.MEASURING -> MonitorColors.mint
            ContactState.RECOVERING -> MonitorColors.amber
            else -> MonitorColors.secondary
        }
        canvas.drawPath(silhouette, paint)
        paint.strokeCap = Paint.Cap.ROUND
        paint.strokeWidth = 1.4f + 0.45f * pulse
        paint.alpha = (100 + pulse * 110).toInt()
        canvas.drawPath(ridges, paint)
        canvas.restore()
        if (pulse > 0) postInvalidateOnAnimation()
    }
}
