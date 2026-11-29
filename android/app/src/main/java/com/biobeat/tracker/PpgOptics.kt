package com.biobeat.tracker

import java.nio.ByteBuffer
import java.util.Arrays
import kotlin.math.abs

/** Samples fixed sensor coordinates and compares only mutually visible tissue. */
internal class PpgOptics {
    class Plane(val buffer: ByteBuffer, val stride: Int, val step: Int) {
        private val origin = buffer.position()
        fun sample(x: Int, y: Int): Int = buffer.get(origin + y * stride + x * step).toInt() and 255
    }

    private val red = IntArray(SAMPLES)
    private val green = IntArray(SAMPLES)
    private val covered = BooleanArray(SAMPLES)
    private val regions = Array(2) { FloatArray(TILES * TILES) }
    private val reliability = Array(2) { FloatArray(TILES * TILES) { 0.5f } }
    private val common = Array(2) { IntArray(TILES * TILES) }
    private val ordered = FloatArray(TILES * TILES)
    var tissueFraction = 0f
        private set
    var clippedFraction = 0f
        private set
    var redDelta = Float.NaN
        private set
    var greenDelta = Float.NaN
        private set
    var redNoise = 0f
        private set
    var greenNoise = 0f
        private set
    var redSupport = 0
        private set
    var greenSupport = 0
        private set

    fun invalidate() {
        covered.fill(false)
        reliability.forEach { it.fill(0.5f) }
    }

    fun read(width: Int, height: Int, luma: Plane, u: Plane, v: Plane, intervalMs: Float) {
        // Updating the prior pixel values even on a rejected observation lets a displaced
        // contact recover on its next pair. Each pair still needs tissue in both images.
        common.forEach { it.fill(0) }
        regions.forEach { it.fill(0f) }
        var tissue = 0
        var clipped = 0
        for (row in 0 until GRID) {
            val y = (2 * row + 1) * height / (2 * GRID)
            for (column in 0 until GRID) {
                val x = (2 * column + 1) * width / (2 * GRID)
                val pixel = row * GRID + column
                val tile = row / SITES * TILES + column / SITES
                val yy = (luma.sample(x, y) - 16) * 298
                val cb = u.sample(x / 2, y / 2) - 128
                val cr = v.sample(x / 2, y / 2) - 128
                val r = ((yy + 409 * cr + 128) shr 8).coerceIn(0, 255)
                val g = ((yy - 100 * cb - 208 * cr + 128) shr 8).coerceIn(0, 255)
                val b = ((yy + 516 * cb + 128) shr 8).coerceIn(0, 255)
                val isTissue = r >= 50 && cr >= 8 && r - b >= 14 && r - g >= 10
                if (isTissue) {
                    tissue++
                    if (r >= CLIP && g >= CLIP) clipped++
                    if (covered[pixel]) {
                        collect(0, tile, red[pixel], r)
                        collect(1, tile, green[pixel], g)
                    }
                }
                covered[pixel] = isTissue
                red[pixel] = r
                green[pixel] = g
            }
        }
        tissueFraction = tissue.toFloat() / SAMPLES
        clippedFraction = clipped.toFloat() / tissue.coerceAtLeast(1)
        val adaptation = (intervalMs / 650f).coerceIn(0.01f, 0.25f)
        redDelta = combine(0, adaptation)
        greenDelta = combine(1, adaptation)
    }

    private fun collect(channel: Int, tile: Int, before: Int, after: Int) {
        if (before !in USABLE || after !in USABLE) return
        val delta = 2f * (before - after) / (before + after)
        // Large per-site jumps are usually changes in the edge, pressure or exposure.
        // Preserve their direction in the tile summary so a global jump is still rejected.
        regions[channel][tile] += delta.coerceIn(-0.12f, 0.12f)
        common[channel][tile]++
    }

    private fun combine(channel: Int, adaptation: Float): Float {
        val counts = common[channel]
        val values = regions[channel]
        val weights = reliability[channel]
        var count = 0
        for (tile in values.indices) {
            if (counts[tile] < MIN_MATCHES) continue
            values[tile] /= counts[tile]
            ordered[count++] = values[tile]
        }
        val center = median(count)
        for (index in 0 until count) ordered[index] = abs(ordered[index] - center)
        val disagreement = median(count)
        val radius = (2.8f * disagreement).coerceIn(0.0016f, 0.008f)
        var support = 0
        var sum = 0f
        var total = 0f
        for (tile in values.indices) {
            val observed = counts[tile] >= MIN_MATCHES
            val residual = if (observed) abs(values[tile] - center) else Float.POSITIVE_INFINITY
            val agrees = residual <= radius
            if (agrees) {
                val weight = counts[tile] * (0.2f + 0.8f * weights[tile]) / (1f + residual / radius)
                support += counts[tile]
                sum += weight * values[tile]
                total += weight
            }
            val target = if (agrees) 1f else 0f
            weights[tile] += adaptation * (target - weights[tile])
        }
        if (channel == 0) {
            redNoise = disagreement
            redSupport = support
        } else {
            greenNoise = disagreement
            greenSupport = support
        }
        if (count < 2 || total == 0f || support < 2 * MIN_MATCHES ||
            disagreement > 0.010f || abs(center) > 0.045f) return Float.NaN
        return sum / total
    }

    private fun median(count: Int): Float {
        if (count == 0) return 0f
        Arrays.sort(ordered, 0, count)
        return (ordered[(count - 1) / 2] + ordered[count / 2]) / 2f
    }

    companion object {
        private const val TILES = 5
        private const val SITES = 7
        private const val GRID = TILES * SITES
        private const val SAMPLES = GRID * GRID
        private const val MIN_MATCHES = 13
        private const val CLIP = 249
        private val USABLE = 16..<CLIP
    }
}
