package com.biobeat.tracker

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

internal enum class ContactState { WAITING, ACQUIRING, MEASURING, RECOVERING }

internal data class PpgReading(
    val timeMs: Long,
    val state: ContactState,
    val waveform: Float? = null,
    val startsSegment: Boolean = false,
    val peakMs: Long? = null,
    val clearsPulse: Boolean = false,
    val bpm: Int? = null,
    val cadenceHz: Int = 0,
)

internal class PpgAcquisition {
    private val peaks = PulsePeaks()
    private var lastFrame = -1L
    private var lastSample = -1L
    private var lastBeat = -1L
    private var cadence = 33f
    private var contactStart = -1L
    private var absentSince = -1L
    private var hasFinger = false
    private var absorbance = 0f
    private var filtered = 0f
    private var redPower = 0f
    private var greenPower = 0f
    private var crossPower = 0f
    private var pairedMs = 0f

    val contact: Boolean get() = hasFinger
    fun intervalMs(timeMs: Long) = if (lastFrame < 0) cadence else (timeMs - lastFrame).toFloat()
    private val maxObservationGap: Long get() = (3.2f * cadence).toLong().coerceIn(115L, 225L)

    fun accept(
        timeMs: Long,
        tissue: Float,
        red: Float,
        green: Float,
        redSupport: Int,
        greenSupport: Int,
        redNoise: Float,
        greenNoise: Float,
        exposureJump: Boolean,
    ): PpgReading? {
        if (timeMs <= lastFrame) return null
        val elapsed = intervalMs(timeMs)
        if (elapsed in 5f..160f) cadence += 0.10f * (elapsed - cadence)
        lastFrame = timeMs

        if (tissue < (if (hasFinger) 0.045f else 0.09f)) {
            contactStart = -1L
            if (absentSince < 0) absentSince = timeMs
            val removalDwell = if (tissue < 0.012f) 70L else 135L
            if (hasFinger && timeMs - absentSince >= removalDwell) {
                hasFinger = false
                resetSignal()
            }
            return PpgReading(timeMs, if (hasFinger) ContactState.RECOVERING else ContactState.WAITING)
        }

        absentSince = -1L
        if (contactStart < 0) contactStart = timeMs
        if (timeMs - contactStart >= 120L) hasFinger = true
        if (!hasFinger) return PpgReading(timeMs, ContactState.ACQUIRING)
        if (exposureJump || elapsed > maxObservationGap) {
            resetSignal()
            return PpgReading(timeMs, ContactState.RECOVERING, clearsPulse = true)
        }

        val delta = fuse(red, green, redSupport, greenSupport, redNoise, greenNoise, elapsed)
        if (!delta.isFinite()) {
            val recovering = lastSample >= 0
            val expired = recovering && timeMs - lastSample > maxObservationGap
            if (expired) resetSignal()
            return PpgReading(
                timeMs,
                if (recovering) ContactState.RECOVERING else ContactState.ACQUIRING,
                clearsPulse = expired,
            )
        }

        val startsSegment = lastSample < 0 || timeMs - lastSample > maxObservationGap
        if (startsSegment && lastSample >= 0) resetSignal()
        val dt = if (startsSegment) cadence else (timeMs - lastSample).toFloat()
        lastSample = timeMs
        absorbance = absorbance * exp(-dt / 490f) + delta
        filtered += (1f - exp(-dt / 29f)) * (absorbance - filtered)

        val peak = peaks.observe(timeMs, filtered)
        if (peak != null) lastBeat = peak
        val freshPulse = lastBeat >= 0 && timeMs - lastBeat <= peaks.freshnessMs
        return PpgReading(
            timeMs,
            if (freshPulse) ContactState.MEASURING else ContactState.ACQUIRING,
            waveform = filtered,
            startsSegment = startsSegment,
            peakMs = peak,
            bpm = if (freshPulse) peaks.bpm else null,
            cadenceHz = (1000f / cadence).roundToInt(),
        )
    }

    private fun fuse(
        red: Float,
        green: Float,
        redSupport: Int,
        greenSupport: Int,
        redNoise: Float,
        greenNoise: Float,
        elapsed: Float,
    ): Float {
        val paired = red.isFinite() && green.isFinite()
        if (paired) {
            val alpha = (elapsed / 1400f).coerceIn(0.005f, 0.16f)
            redPower += alpha * (red * red - redPower)
            greenPower += alpha * (green * green - greenPower)
            crossPower += alpha * (red * green - crossPower)
            pairedMs = (pairedMs + elapsed).coerceAtMost(1500f)
        } else {
            pairedMs = (pairedMs - elapsed * 0.35f).coerceAtLeast(0f)
        }
        val power = sqrt(redPower * greenPower)
        val scale = if (power > 1e-9f && pairedMs >= 360f && crossPower / power >= 0.35f) {
            sqrt(redPower / greenPower).coerceIn(0.35f, 3.0f)
        } else null
        if (!red.isFinite()) return green * (scale ?: 1f)
        if (!paired || scale == null) return red

        // Favor the cleaner, better-supported observation. A channel with a
        // different polarity or no comparable history cannot pull the red trace.
        val rWeight = redSupport / (0.0014f + redNoise)
        val gWeight = greenSupport / (0.0014f + greenNoise)
        return (red * rWeight + green * scale * gWeight) / (rWeight + gWeight)
    }

    private fun resetSignal() {
        lastSample = -1L
        lastBeat = -1L
        absorbance = 0f
        filtered = 0f
        redPower = 0f
        greenPower = 0f
        crossPower = 0f
        pairedMs = 0f
        peaks.reset()
    }
}

/** Peak timing and reported pulse use the same filtered samples as the trace. */
private class PulsePeaks {
    private val intervals = LongArray(5)
    private val sorted = LongArray(5)
    private var count = 0
    private var head = 0
    private var middleTime = -1L
    private var leftTime = -1L
    private var lastPeak = -1L
    private var firstSample = -1L
    private var left = 0f
    private var middle = 0f
    private var valley = 0f
    private var envelope = 0f
    private var roughness = 0f
    private var rr = 0L
    private var skippedInterval = false
    var bpm: Int? = null
        private set
    val freshnessMs: Long get() = (rr * 17 / 10).coerceIn(1600L, 2900L)

    fun observe(time: Long, value: Float): Long? {
        if (firstSample < 0) {
            firstSample = time
            middleTime = time
            leftTime = time
            middle = value
            left = value
            valley = value
            return null
        }
        val elapsed = time - middleTime
        val decay = exp(-elapsed / 2300f)
        envelope = max(envelope * decay, abs(value))
        val slopeChange = abs(value - middle - (middle - left))
        roughness += (1f - exp(-elapsed / 320f)) * (slopeChange - roughness)
        val threshold = maxOf(0.00065f, 0.38f * envelope, 2.6f * roughness)
        val candidate = if (middleTime - firstSample >= 180L && middle > left && middle >= value &&
            middle >= 0.48f * envelope && middle - valley >= threshold
        ) interpolatePeak(time, value) else null
        val peak = candidate?.takeIf { lastPeak < 0 || it - lastPeak >= MIN_RR_MS }
        if (peak != null) {
            updateIntervals(peak)
            valley = middle
            lastPeak = peak
        }
        valley = minOf(valley, value)
        left = middle
        leftTime = middleTime
        middle = value
        middleTime = time
        return peak
    }

    private fun interpolatePeak(time: Long, value: Float): Long {
        val before = (middleTime - leftTime).toFloat()
        val after = (time - middleTime).toFloat()
        if (before <= 0f || after <= 0f) return middleTime
        val rising = (middle - left) / before
        val falling = (value - middle) / after
        val curvature = (falling - rising) / (before + after)
        val offset = -(rising + curvature * before) / (2f * curvature)
        return middleTime + offset.coerceIn(-0.5f * before, 0.5f * after).roundToInt()
    }

    private fun updateIntervals(peak: Long) {
        val spacing = peak - lastPeak
        // Allow one possible missed peak in otherwise continuous optical data.
        // No inferred interval is added to the history.
        if (!skippedInterval && count >= 2 && spacing > rr * 17 / 10 && spacing <= rr * 25 / 10) {
            skippedInterval = true
            return
        }
        skippedInterval = false
        if (lastPeak < 0 || spacing !in MIN_RR_MS..MAX_RR_MS) {
            count = 0
            head = 0
            rr = 0
            bpm = null
            return
        }
        intervals[head] = spacing
        head = (head + 1) % intervals.size
        count = (count + 1).coerceAtMost(intervals.size)
        intervals.copyInto(sorted, endIndex = count)
        java.util.Arrays.sort(sorted, 0, count)
        rr = (sorted[(count - 1) / 2] + sorted[count / 2]) / 2L
        if (count >= 2) bpm = (60_000.0 / rr).roundToInt()
    }

    fun reset() {
        count = 0
        head = 0
        middleTime = -1L
        leftTime = -1L
        lastPeak = -1L
        firstSample = -1L
        envelope = 0f
        roughness = 0f
        rr = 0
        skippedInterval = false
        bpm = null
    }

    private companion object {
        const val MIN_RR_MS = 273L
        const val MAX_RR_MS = 2000L
    }
}
