package com.biobeat.tracker

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PpgOpticsTest {
    @Test fun supportsPaddedYuvPlanesAndUsesGreenThroughRedClipping() {
        val optics = PpgOptics()
        val source = Image()
        source.fill(start = 5, end = 20, level = 146, cb = 102, cr = 218)
        source.read(optics)
        assertTrue(optics.tissueFraction in 0.39f..0.49f)
        assertTrue(optics.greenDelta.isNaN())
        source.fill(start = 8, end = 23, level = 145, cb = 102, cr = 218)
        source.read(optics)
        assertTrue(optics.redDelta.isNaN())
        assertTrue(optics.greenDelta in 0.007f..0.020f)
        assertTrue(optics.greenSupport >= 20)
    }

    @Test fun movingTissueWithUnchangedBrightnessCreatesNoStep() {
        val optics = PpgOptics()
        val source = Image()
        source.fill(0, 14, 128, 104, 169)
        source.read(optics)
        source.fill(5, 20, 128, 104, 169)
        source.read(optics)
        assertEquals(0.0f, optics.redDelta, 0.0001f)
        assertEquals(0.0f, optics.greenDelta, 0.0001f)
    }

    @Test fun openLensAndGlobalExposureJumpDoNotFeedTheWaveform() {
        val optics = PpgOptics()
        val source = Image()
        source.fill(0, 0, 130, 110, 170)
        source.read(optics)
        assertEquals(0f, optics.tissueFraction)
        assertTrue(optics.redDelta.isNaN())
        source.fill(0, 35, 120, 104, 169)
        source.read(optics)
        source.fill(0, 35, 142, 104, 169)
        source.read(optics)
        assertTrue(optics.redDelta.isNaN())
        assertTrue(optics.greenDelta.isNaN())
    }

    private class Image {
        private val y = ByteBuffer.allocate(72 * 70 + 3).apply { position(3) }
        private val u = ByteBuffer.allocate(78 * 35 + 2).apply { position(2) }
        private val v = ByteBuffer.allocate(78 * 35 + 1).apply { position(1) }

        fun fill(start: Int, end: Int, level: Int, cb: Int, cr: Int) {
            for (row in 0 until 70) {
                for (col in 0 until 70) {
                    val inside = col / 2 in start until end
                    y.put(3 + row * 72 + col, (if (inside) level else 105).toByte())
                    u.put(2 + row / 2 * 78 + col / 2 * 2, (if (inside) cb else 128).toByte())
                    v.put(1 + row / 2 * 78 + col / 2 * 2, (if (inside) cr else 128).toByte())
                }
            }
        }

        fun read(optics: PpgOptics) {
            optics.read(70, 70, PpgOptics.Plane(y, 72, 1), PpgOptics.Plane(u, 78, 2),
                PpgOptics.Plane(v, 78, 2), 33f)
        }
    }
}
