package com.biobeat.tracker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class PpgAcquisitionTest {
    private val engine = PpgAcquisition()
    private var time = 1_000L

    private fun step(
        dt: Long = 33,
        tissue: Float = 0.52f,
        amplitude: Float = 0.0015f,
        secondsPerBeat: Double = 0.8,
        usable: Boolean = true,
        exposure: Boolean = false,
        useRed: Boolean = true,
    ): PpgReading {
        time += dt
        val delta = amplitude * sin(2 * PI * time / (secondsPerBeat * 1_000)).toFloat()
        return checkNotNull(engine.accept(
            time, tissue,
            if (usable && useRed) delta else Float.NaN,
            if (usable) 1.6f * delta else Float.NaN,
            420, 430, 0.00035f, 0.00022f, exposure,
        ))
    }

    @Test fun weakPulseContinuesThroughPartialContactChannelHandoffAndDroppedFrame() {
        repeat(160) { step(dt = if (it % 3 == 0) 37 else 31, amplitude = 0.00044f) }
        val before = step(amplitude = 0.00044f)
        assertEquals(ContactState.MEASURING, before.state)
        assertTrue(checkNotNull(before.bpm) in 73..77)
        val after = step(dt = 68, tissue = 0.20f, amplitude = 0.00044f, useRed = false)
        assertFalse(after.startsSegment)
        assertNotNull(after.waveform)
        assertEquals(ContactState.MEASURING, after.state)
        assertTrue(checkNotNull(after.bpm) in 73..77)
    }

    @Test fun rejectedFrameLeavesSessionOpenAndNeverEmitsAnEvent() {
        repeat(160) { step() }
        val rejected = step(usable = false)
        assertEquals(ContactState.RECOVERING, rejected.state)
        assertNull(rejected.waveform)
        assertNull(rejected.peakMs)
        assertTrue(engine.contact)
        val regained = step(tissue = 0.19f)
        assertEquals(ContactState.MEASURING, regained.state)
        assertFalse(regained.startsSegment)
    }

    @Test fun removalAndRepeatedReentryDontInheritPulse() {
        repeat(3) {
            repeat(155) { step() }
            assertTrue(checkNotNull(step().bpm) in 73..77)
            repeat(7) {
                val removed = step(tissue = 0f)
                assertNull(removed.peakMs)
                assertNull(removed.bpm)
                assertNull(removed.waveform)
            }
            assertFalse(engine.contact)
            repeat(8) { assertNull(step(tissue = 0.17f).bpm) }
            assertTrue(engine.contact)
        }
    }

    @Test fun exposureJumpAndLongGapsStartNewSegments() {
        repeat(155) { step() }
        val gap = step(dt = 410)
        assertTrue(gap.clearsPulse)
        assertNull(gap.waveform)
        assertNull(gap.bpm)
        assertTrue(step().startsSegment)
        repeat(155) { step() }
        val changed = step(exposure = true)
        assertTrue(changed.clearsPulse)
        assertNull(changed.peakMs)
        assertNull(changed.waveform)
        assertTrue(step().startsSegment)
        assertNull(step().bpm)
    }

    @Test fun flatTissueAndOpenLensHaveNoPulse() {
        repeat(210) {
            val reading = step(amplitude = 0f)
            assertNull(reading.peakMs)
            assertNull(reading.bpm)
        }
        repeat(210) {
            val reading = step(tissue = 0f)
            assertNull(reading.waveform)
            assertNull(reading.peakMs)
        }
    }
}
