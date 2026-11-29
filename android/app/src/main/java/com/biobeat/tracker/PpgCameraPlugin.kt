package com.biobeat.tracker

import android.Manifest
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.net.Uri
import android.os.SystemClock
import android.util.Size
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
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentSkipListMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@CapacitorPlugin(name = "PpgCamera")
@ExperimentalCamera2Interop
class PpgCameraPlugin : Plugin() {
    private class Session(val id: Int) {
        val demand = AtomicReference<JavaScriptReplyProxy?>()
        val metadata = ConcurrentSkipListMap<Long, CaptureMetadata>()
        val revision = AtomicInteger()
        var sequence = 0
        @Volatile var camera: Camera? = null
        @Volatile var opened = false
        @Volatile var transitionUntilNs = 0L
        var requestedLock = false
        var aeLockSupported = false
        var awbLockSupported = false
        var realtimeClock = false
    }

    private data class CaptureMetadata(val exposureNs: Long, val iso: Int, val aeLocked: Boolean, val awbLocked: Boolean)

    private val executor = Executors.newSingleThreadExecutor()
    @Volatile private var session: Session? = null
    private var provider: ProcessCameraProvider? = null
    private var analysis: ImageAnalysis? = null
    private var startup: PluginCall? = null
    private var bridgeReady = false

    override fun load() {
        activity.runOnUiThread {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
                !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return@runOnUiThread
            val local = Uri.parse(bridge.localUrl)
            val origin = "${local.scheme}://${local.encodedAuthority}"
            WebViewCompat.addWebMessageListener(bridge.webView, "BioBeatCameraFrames", setOf(origin)) { _, message, source, mainFrame, reply ->
                if (!mainFrame || "${source.scheme}://${source.encodedAuthority}" != origin ||
                    message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val current = session ?: return@addWebMessageListener
                if (current.opened && message.data == current.id.toString()) current.demand.compareAndSet(null, reply)
            }
            bridgeReady = true
        }
    }

    @PluginMethod
    fun start(call: PluginCall) = activity.runOnUiThread {
        val id = call.getInt("sessionId")
        if (id == null || id < 1 || !bridgeReady) {
            call.reject("El WebView no admite la captura binaria", "UNAVAILABLE")
            return@runOnUiThread
        }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            call.reject("Permiso de cámara denegado", "PERMISSION_DENIED")
            return@runOnUiThread
        }
        stopSession()
        val current = Session(id)
        session = current
        startup = call
        val future = ProcessCameraProvider.getInstance(context)
        val main = ContextCompat.getMainExecutor(context)
        future.addListener({
            if (session !== current) return@addListener
            try {
                val available = future.get()
                provider = available
                val selector = CameraSelector.Builder()
                    .requireLensFacing(CameraSelector.LENS_FACING_BACK)
                    .addCameraFilter { cameras -> cameras.filter { it.hasFlashUnit() }.take(1) }
                    .build()
                val builder = ImageAnalysis.Builder()
                    .setResolutionSelector(ResolutionSelector.Builder()
                        .setResolutionStrategy(ResolutionStrategy(Size(320, 240), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                        .build())
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageRotationEnabled(true)

                Camera2Interop.Extender(builder).setSessionCaptureCallback(object : CameraCaptureSession.CaptureCallback() {
                    override fun onCaptureCompleted(session: CameraCaptureSession, request: CaptureRequest, result: TotalCaptureResult) {
                        val timestamp = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
                        current.metadata[timestamp] = CaptureMetadata(
                            result.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L,
                            result.get(CaptureResult.SENSOR_SENSITIVITY) ?: 0,
                            result.get(CaptureResult.CONTROL_AE_LOCK) == true,
                            result.get(CaptureResult.CONTROL_AWB_LOCK) == true,
                        )
                        while (current.metadata.size > 32) current.metadata.pollFirstEntry()
                    }
                })

                val useCase = builder.build()
                analysis = useCase
                useCase.setAnalyzer(executor) { image ->
                    try { publishFrame(current, image) } finally { image.close() }
                }
                val camera = available.bindToLifecycle(activity, selector, useCase)
                current.camera = camera
                val info = Camera2CameraInfo.from(camera.cameraInfo)
                current.aeLockSupported = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE) == true
                current.awbLockSupported = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE) == true
                current.realtimeClock = info.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE) == CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME
                val torch = camera.cameraControl.enableTorch(true)
                torch.addListener({
                    if (session === current) {
                        try {
                            torch.get()
                            current.opened = true
                            startup = null
                            val exposure = camera.cameraInfo.exposureState
                            val step = exposure.exposureCompensationStep.toDouble()
                            call.resolve(JSObject()
                                .put("ev", exposure.exposureCompensationIndex * step)
                                .put("evMin", exposure.exposureCompensationRange.lower * step)
                                .put("evMax", exposure.exposureCompensationRange.upper * step))
                        } catch (exception: Exception) {
                            failStart(call, exception)
                        }
                    }
                }, main)
            } catch (exception: Exception) {
                failStart(call, exception)
            }
        }, main)
    }

    private fun failStart(call: PluginCall, exception: Exception) {
        startup = null
        stopSession()
        call.reject("CameraX no pudo abrir la cámara trasera con flash", "UNAVAILABLE", exception)
    }

    private fun publishFrame(current: Session, image: ImageProxy) {
        val sequence = ++current.sequence
        val timeNs = image.imageInfo.timestamp
        val metadata = current.metadata.remove(timeNs)
        if (session !== current || !current.opened || current.demand.get() == null) return
        val width = image.width
        val height = image.height
        // Keep the bridge bounded on devices that select a larger analysis stream.
        val step = maxOf(1, (maxOf(width, height) + 479) / 480)
        val outWidth = width / step
        val outHeight = height / step
        if (outWidth <= 0 || outHeight <= 0 || timeNs <= 0) return
        val plane = image.planes.firstOrNull() ?: return
        if (plane.pixelStride != 4 || plane.rowStride < width * 4) return
        val source = plane.buffer.duplicate()
        val start = source.position()
        if (start.toLong() + (height - 1L) * plane.rowStride + width * 4L > source.limit()) return
        val reply = current.demand.getAndSet(null) ?: return
        val bytes = ByteArray(HEADER_BYTES + outWidth * outHeight * 4)
        val nowNs = SystemClock.elapsedRealtimeNanos()
        val ageMs = if (current.realtimeClock && nowNs >= timeNs) (nowNs - timeNs) / 1_000_000.0 else -1.0
        val torchOn = current.camera?.cameraInfo?.torchState?.value == TorchState.ON
        val flags = (if (torchOn) 1 else 0) or
            (if (nowNs < current.transitionUntilNs) 2 else 0) or
            (if (metadata?.aeLocked == true) 4 else 0) or
            (if (metadata?.awbLocked == true) 8 else 0)
        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(MAGIC).putShort(outWidth.toShort()).putShort(outHeight.toShort())
            .putDouble(timeNs / 1_000_000.0).putDouble(ageMs).putInt(sequence).putInt(current.revision.get())
            .putDouble((metadata?.exposureNs ?: 0L).toDouble()).putInt(metadata?.iso ?: 0)
            .putInt(flags).putInt(current.id)

        var dest = HEADER_BYTES
        for (y in 0 until outHeight) {
            val row = start + y * step * plane.rowStride
            if (step == 1) {
                source.position(row)
                source.get(bytes, dest, outWidth * 4)
                dest += outWidth * 4
            } else {
                for (x in 0 until outWidth) {
                    val pixel = row + x * step * 4
                    for (channel in 0..3) bytes[dest++] = source.get(pixel + channel)
                }
            }
        }
        activity.runOnUiThread {
            if (session === current && current.opened) reply.postMessage(bytes)
        }
    }

    @PluginMethod
    fun setLock(call: PluginCall) = activity.runOnUiThread {
        val current = session
        val camera = current?.camera
        val locked = call.getBoolean("locked") == true
        if (current == null || current.id != call.getInt("sessionId") || camera == null) {
            call.reject("Captura cerrada", "CLOSED")
            return@runOnUiThread
        }
        if ((!current.aeLockSupported && !current.awbLockSupported) || current.requestedLock == locked) {
            call.resolve()
            return@runOnUiThread
        }
        val request = CaptureRequestOptions.Builder()
        if (current.aeLockSupported) request.setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, locked)
        if (current.awbLockSupported) request.setCaptureRequestOption(CaptureRequest.CONTROL_AWB_LOCK, locked)
        val previous = current.requestedLock
        current.requestedLock = locked
        applyControl(current, call, Camera2CameraControl.from(camera.cameraControl).setCaptureRequestOptions(request.build())) {
            current.requestedLock = previous
        }
    }

    @PluginMethod
    fun setExposureCompensation(call: PluginCall) = activity.runOnUiThread {
        val current = session
        val camera = current?.camera
        val ev = call.getDouble("ev")
        if (current == null || current.id != call.getInt("sessionId") || camera == null || ev == null || !ev.isFinite()) {
            call.reject("Compensación no disponible", "UNAVAILABLE")
            return@runOnUiThread
        }
        val state = camera.cameraInfo.exposureState
        val step = state.exposureCompensationStep.toDouble()
        if (!state.isExposureCompensationSupported || step <= 0 || current.requestedLock) {
            call.reject("Compensación no disponible durante el bloqueo", "UNAVAILABLE")
            return@runOnUiThread
        }
        val range = state.exposureCompensationRange
        val index = kotlin.math.round(ev / step).toInt().coerceIn(range.lower, range.upper)
        val future = camera.cameraControl.setExposureCompensationIndex(index)
        applyControl(current, call, future, result = { JSObject().put("ev", future.get() * step) })
    }

    private fun applyControl(
        current: Session,
        call: PluginCall,
        future: com.google.common.util.concurrent.ListenableFuture<*>,
        result: () -> JSObject = { JSObject() },
        failed: () -> Unit = {},
    ) {
        current.revision.incrementAndGet()
        current.transitionUntilNs = Long.MAX_VALUE
        future.addListener({
            if (session !== current) {
                call.reject("Captura cerrada", "CLOSED")
            } else {
                current.transitionUntilNs = SystemClock.elapsedRealtimeNanos() + 100_000_000L
                try {
                    future.get()
                    call.resolve(result())
                } catch (exception: Exception) {
                    failed()
                    call.reject("La cámara no confirmó el ajuste", "UNAVAILABLE", exception)
                }
            }
        }, ContextCompat.getMainExecutor(context))
    }

    @PluginMethod
    fun stop(call: PluginCall) = activity.runOnUiThread {
        if (session?.id == call.getInt("sessionId")) stopSession()
        call.resolve()
    }

    private fun stopSession() {
        val old = session
        session = null
        old?.demand?.set(null)
        startup?.reject("Captura cancelada", "CLOSED")
        startup = null
        old?.camera?.cameraControl?.enableTorch(false)
        analysis?.let { useCase ->
            useCase.clearAnalyzer()
            provider?.unbind(useCase)
        }
        analysis = null
    }

    override fun handleOnPause() {
        activity.runOnUiThread { stopSession() }
    }

    override fun handleOnDestroy() {
        activity.runOnUiThread {
            stopSession()
            if (bridgeReady) WebViewCompat.removeWebMessageListener(bridge.webView, "BioBeatCameraFrames")
            executor.shutdown()
        }
    }

    companion object {
        private const val HEADER_BYTES = 52
        private const val MAGIC = 0x42425031
    }
}
