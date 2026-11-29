package com.biobeat.tracker

import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.os.SystemClock
import android.util.Size
import androidx.activity.ComponentActivity
import androidx.camera.camera2.interop.Camera2CameraControl
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.Camera2Interop
import androidx.camera.camera2.interop.CaptureRequestOptions
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.TorchState
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.roundToInt

@ExperimentalCamera2Interop
internal class PpgCamera(
    private val activity: ComponentActivity,
    private val onReading: (PpgReading) -> Unit,
    private val onError: (Int, Boolean) -> Unit,
) {
    private val main = ContextCompat.getMainExecutor(activity)
    private val analyzer = Executors.newSingleThreadExecutor()
    private val publication = Any()

    private class Stream {
        val optics = PpgOptics()
        val acquisition = PpgAcquisition()
        val metadata = FrameMetadata()
        @Volatile var torch = false
        @Volatile var lastArrival = 0L
        var camera: Camera? = null
        var useCase: ImageAnalysis? = null
        var priorGain = 0.0
        var priorGains: android.hardware.camera2.params.RggbChannelVector? = null
        var width = 0
        var height = 0
        var fingerSince = -1L
        var clippedSince = -1L
        var lastControl = -1L
        @Volatile var locked = false
        @Volatile var controlPending = false
        var defaultEv = 0
        @Volatile var exposureAttempts = 0
        var lockSupported = false
        var whiteBalanceLockSupported = false
    }

    private data class Exposure(
        val gain: Double,
        val converged: Boolean,
        val whiteBalance: android.hardware.camera2.params.RggbChannelVector?,
    )

    private class FrameMetadata {
        private val frames = LinkedHashMap<Long, Exposure>()
        @Synchronized fun put(timestamp: Long, exposure: Exposure) {
            frames[timestamp] = exposure
            if (frames.size > 24) frames.remove(frames.keys.first())
        }
        @Synchronized fun take(timestamp: Long) = frames.remove(timestamp)
    }

    @Volatile private var stream: Stream? = null
    private var provider: ProcessCameraProvider? = null
    val lastArrival: Long get() = stream?.lastArrival ?: 0L

    fun start() {
        stop()
        val current = Stream()
        stream = current
        val future = ProcessCameraProvider.getInstance(activity)
        future.addListener({
            if (stream !== current) return@addListener
            try {
                val available = future.get()
                provider = available
                val selector = CameraSelector.Builder()
                    .requireLensFacing(CameraSelector.LENS_FACING_BACK)
                    .addCameraFilter { cameras -> cameras.filter { it.hasFlashUnit() }.take(1) }
                    .build()
                if (!available.hasCamera(selector)) {
                    fail(current, R.string.error_no_flash, false)
                    return@addListener
                }
                val builder = ImageAnalysis.Builder()
                    .setResolutionSelector(
                        ResolutionSelector.Builder()
                            .setResolutionStrategy(
                                ResolutionStrategy(Size(320, 240), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)
                            )
                            .build()
                    )
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                Camera2Interop.Extender(builder).setSessionCaptureCallback(object : CameraCaptureSession.CaptureCallback() {
                    override fun onCaptureCompleted(
                        session: CameraCaptureSession,
                        request: CaptureRequest,
                        result: TotalCaptureResult,
                    ) {
                        val time = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
                        val shutter = result.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L
                        val iso = result.get(CaptureResult.SENSOR_SENSITIVITY) ?: 0
                        val state = result.get(CaptureResult.CONTROL_AE_STATE)
                        current.metadata.put(
                            time, Exposure(
                                shutter.toDouble() * iso,
                                state == CaptureResult.CONTROL_AE_STATE_CONVERGED ||
                                    state == CaptureResult.CONTROL_AE_STATE_LOCKED,
                                result.get(CaptureResult.COLOR_CORRECTION_GAINS),
                            )
                        )
                    }
                })
                val useCase = builder.build()
                current.useCase = useCase
                useCase.setAnalyzer(analyzer) { image ->
                    try {
                        if (stream === current && current.torch) analyze(current, image)
                    } finally {
                        image.close()
                    }
                }
                val camera = available.bindToLifecycle(activity, selector, useCase)
                current.camera = camera
                val info = Camera2CameraInfo.from(camera.cameraInfo)
                current.lockSupported = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE) == true
                current.whiteBalanceLockSupported = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE) == true
                current.defaultEv = camera.cameraInfo.exposureState.exposureCompensationIndex
                camera.cameraInfo.torchState.observe(activity) { state ->
                    if (stream === current) current.torch = state == TorchState.ON
                }
                val torch = camera.cameraControl.enableTorch(true)
                torch.addListener({
                    if (stream === current) {
                        try {
                            torch.get()
                            current.torch = camera.cameraInfo.torchState.value == TorchState.ON
                        } catch (_: Exception) {
                            fail(current, R.string.error_torch, true)
                        }
                    }
                }, main)
            } catch (_: Exception) {
                fail(current, R.string.error_camera, true)
            }
        }, main)
    }

    private fun analyze(current: Stream, image: ImageProxy) {
        val clock = image.imageInfo.timestamp
        val time = clock / 1_000_000L
        if (time <= 0L || image.planes.size != 3) return
        val interval = current.acquisition.intervalMs(time)
        if (interval <= 0f) return
        val exposure = current.metadata.take(clock)
        val gain = exposure?.gain ?: 0.0
        val gains = exposure?.whiteBalance
        val exposureJump = gain > 0.0 && current.priorGain > 0.0 && abs(ln(gain / current.priorGain)) > 0.085
        val balanceJump = gains != null && current.priorGains?.let { before ->
            abs(gains.red / before.red - 1f) > 0.055f || abs(gains.blue / before.blue - 1f) > 0.055f
        } == true
        if (gain > 0.0) current.priorGain = gain
        if (gains != null) current.priorGains = gains
        val changed = exposureJump || balanceJump || image.width != current.width || image.height != current.height
        if (changed || interval > 225f) current.optics.invalidate()
        current.width = image.width
        current.height = image.height
        val planes = image.planes
        val optics = current.optics
        try {
            optics.read(image.width, image.height, planes[0].asPpgPlane(), planes[1].asPpgPlane(), planes[2].asPpgPlane(), interval)
        } catch (_: IndexOutOfBoundsException) {
            optics.invalidate()
            return
        }
        val reading = current.acquisition.accept(
            time, optics.tissueFraction, optics.redDelta, optics.greenDelta,
            optics.redSupport, optics.greenSupport, optics.redNoise, optics.greenNoise, changed,
        ) ?: return
        synchronized(publication) {
            if (stream !== current) return
            current.lastArrival = SystemClock.elapsedRealtime()
            onReading(reading)
        }
        recoverExposure(current, reading, optics.clippedFraction, exposure?.converged == true)
    }

    private fun ImageProxy.PlaneProxy.asPpgPlane() = PpgOptics.Plane(buffer, rowStride, pixelStride)

    private fun recoverExposure(current: Stream, reading: PpgReading, clipped: Float, converged: Boolean) {
        val now = reading.timeMs
        if (!current.acquisition.contact) {
            current.fingerSince = -1L
            current.clippedSince = -1L
            if (current.locked || current.exposureAttempts > 0) {
                if (!current.controlPending) requestControl(current, now, lock = false, restoreEv = true)
            }
            return
        }
        if (current.fingerSince < 0) current.fingerSince = now
        if (clipped >= 0.40f && reading.waveform == null) {
            if (current.clippedSince < 0) current.clippedSince = now
        } else current.clippedSince = -1L
        if (current.controlPending || (current.lastControl >= 0 && now - current.lastControl < 1050L)) return
        if (current.clippedSince >= 0 && now - current.clippedSince >= 540L) {
            if (current.exposureAttempts < 4) requestControl(current, now, lock = false, lowerEv = true)
        } else if (!current.locked && reading.waveform != null && converged && now - current.fingerSince >= 650L &&
            (current.lockSupported || current.whiteBalanceLockSupported)
        ) {
            requestControl(current, now, lock = true)
        }
    }

    private fun requestControl(
        current: Stream,
        time: Long,
        lock: Boolean,
        lowerEv: Boolean = false,
        restoreEv: Boolean = false,
    ) {
        current.controlPending = true
        current.lastControl = time
        main.execute {
            val camera = current.camera
            if (stream !== current || camera == null) return@execute
            fun adjustCompensation() {
                val state = camera.cameraInfo.exposureState
                val step = state.exposureCompensationStep.toDouble()
                val index = state.exposureCompensationIndex
                if (!state.isExposureCompensationSupported || step <= 0.0 || (!lowerEv && !restoreEv)) {
                    current.controlPending = false
                    return
                }
                val target = if (restoreEv) current.defaultEv else {
                    (index - (0.5 / step).roundToInt().coerceAtLeast(1)).coerceAtLeast(state.exposureCompensationRange.lower)
                }
                if (target == index) {
                    current.controlPending = false
                    return
                }
                val ev = camera.cameraControl.setExposureCompensationIndex(target)
                ev.addListener({ current.controlPending = false }, main)
            }
            if (lowerEv) current.exposureAttempts++
            if (restoreEv) current.exposureAttempts = 0
            if (lock == current.locked) {
                adjustCompensation()
                return@execute
            }
            val options = CaptureRequestOptions.Builder()
            if (current.lockSupported) options.setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, lock)
            if (current.whiteBalanceLockSupported) options.setCaptureRequestOption(CaptureRequest.CONTROL_AWB_LOCK, lock)
            val change = Camera2CameraControl.from(camera.cameraControl).setCaptureRequestOptions(options.build())
            change.addListener({
                if (stream !== current) return@addListener
                try {
                    change.get()
                    current.locked = lock
                    adjustCompensation()
                } catch (_: Exception) {
                    current.controlPending = false
                }
            }, main)
        }
    }

    private fun fail(current: Stream, reason: Int, retry: Boolean) {
        if (stream !== current) return
        stop()
        onError(reason, retry)
    }

    fun stop() {
        val current = synchronized(publication) {
            val stopped = stream ?: return
            stream = null
            stopped
        }
        current.torch = false
        current.camera?.cameraInfo?.torchState?.removeObservers(activity)
        current.camera?.cameraControl?.enableTorch(false)
        current.useCase?.let {
            it.clearAnalyzer()
            provider?.unbind(it)
        }
    }

    fun close() {
        stop()
        analyzer.shutdown()
    }
}
