package com.biobeat.tracker

import android.app.ActivityManager
import android.content.Context
import android.os.Process
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.io.encoding.ExperimentalEncodingApi
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Motor local independiente del bucle de adquisición. */
@CapacitorPlugin(name = "BioMind")
class BioMindPlugin : Plugin() {
    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)
    @Volatile private var engine: Engine? = null
    /** `true` cuando el engine se inicializó con el ejecutor de visión (GPU). */
    @Volatile private var visionCapable = false

    private val modelName = "gemma-4-E2B-it-gpu.litertlm"
    private val expectedSize = 2340870772L
    private val expectedHash = "d3cfec6ae2e027a994e51366d44dbf522ec7531a4a35fbbfcd3e9cc9b927afc1"
    // Espejos del mismo archivo: el CDN xet de HF pausa largamente en archivos
    // de 2+ GB; hf-mirror sirve el mismo contenido y permite conmutar sin
    // perder los bytes ya descargados (la verificación SHA-256 es la garantía).
    private val modelUrls = listOf(
        "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it-gpu.litertlm",
        "https://hf-mirror.com/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it-gpu.litertlm",
    )

    @PluginMethod
    fun status(call: PluginCall) {
        val model = File(context.filesDir, modelName)
        val partial = File(context.filesDir, "$modelName.download")
        call.resolve(JSObject()
            .put("downloaded", model.isFile && model.length() == expectedSize)
            .put("ready", engine != null)
            .put("busy", busy.get())
            .put("vision", visionCapable)
            .put("downloadBytes", if (partial.isFile) partial.length() else 0L)
            .put("downloadTotal", expectedSize))
    }

    /** Se invoca únicamente mediante la acción explícita de activar el modelo. */
    @PluginMethod
    fun prepare(call: PluginCall) {
        runExclusive(call) {
            val model = File(context.filesDir, modelName)
            if (!modelReady(model)) {
                notifyProgress("verify", null, "Verificando el modelo…")
                if (!validModel(model)) downloadModel(model)
                else modelMarker().writeText("ok")
            }
            // El modelo anterior (Qwen3-0.6B, ~343 MB) queda inservible: libera el espacio.
            File(context.filesDir, "qwen3-0.6b-int4.litertlm").delete()
            File(context.filesDir, "qwen3-0.6b-int4.litertlm.download").delete()
            if (engine == null) {
                notifyProgress("engine", null, "Cargando el modelo en memoria; la primera vez puede tardar varios minutos.")
                ensureMemoryForEngine()
                engine = createEngine(model)
                notifyProgress("ready", 100, null)
            }
            JSObject().put("ready", true).put("vision", visionCapable)
        }
    }

    /**
     * Arranca con GPU + visión (requerido por el encoder visual del modelo);
     * si el dispositivo no expone GPU utilizable, cae a CPU sin visión para
     * que el asistente de texto siga funcionando.
     */
    private fun createEngine(model: File): Engine {
        return try {
            val gpu = Engine(EngineConfig(
                modelPath = model.absolutePath,
                backend = Backend.GPU(),
                visionBackend = Backend.GPU(),
                maxNumImages = 2,
                maxNumTokens = 2048,
                cacheDir = context.cacheDir.absolutePath))
            try {
                gpu.initialize()
                visionCapable = true
                gpu
            } catch (failure: Exception) {
                gpu.close()
                throw failure
            }
        } catch (gpuFailure: Exception) {
            visionCapable = false
            val cpu = Engine(EngineConfig(
                modelPath = model.absolutePath,
                backend = Backend.CPU(threadCount = 2),
                maxNumTokens = 2048,
                cacheDir = context.cacheDir.absolutePath))
            try {
                cpu.initialize()
                cpu
            } catch (cpuFailure: Exception) {
                cpu.close()
                throw IllegalStateException(
                    "GPU: ${gpuFailure.message}. CPU: ${cpuFailure.message}", cpuFailure)
            }
        }
    }

    @PluginMethod
    fun analyze(call: PluginCall) {
        val evidence = call.getString("evidence")
        if (evidence.isNullOrBlank() || evidence.length > 5000) {
            call.reject("El estado óptico no está disponible o supera el límite de tamaño.")
            return
        }
        runExclusive(call) {
            val activeEngine = engine ?: throw IllegalStateException("Primero activá BioMind en este teléfono.")
            val instruction = """
                Sos BioMind, asistente de la cámara de Bio Beat. Analizá solamente los datos ópticos
                observados que recibís. Compará el estado de contacto, señal y cámara. Describí una
                hipótesis breve y una comprobación útil. Si faltan datos, expresalo. No inventes valores,
                diagnósticos, herramientas ni resultados. Escribí en español claro, máximo tres frases.
            """.trimIndent()
            val config = ConversationConfig(systemInstruction = Contents.of(instruction),
                samplerConfig = SamplerConfig(topK = 1, topP = 1.0, temperature = 0.0),
                maxOutputToken = 160, thinkingConfig = ThinkingConfig(enableThinking = false))
            val answer = activeEngine.createConversation(config).use { conversation ->
                conversation.sendMessage(evidence, maxOutputToken = 160,
                    thinkingConfig = ThinkingConfig(enableThinking = false)).toString().trim()
            }
            if (answer.isBlank()) throw IllegalStateException("El modelo no devolvió una respuesta.")
            JSObject().put("text", answer)
        }
    }

    /**
     * Director de adquisición con visión: recibe un frame PNG (base64) del
     * preview y el estado óptico estructurado, y devuelve una directiva JSON
     * que la app valida antes de aplicarla. Nunca toca los gates de medición.
     */
    @OptIn(ExperimentalEncodingApi::class)
    @PluginMethod
    fun analyzeFrame(call: PluginCall) {
        val imageBase64 = call.getString("image")
        val evidence = call.getString("evidence")
        if (imageBase64.isNullOrBlank() || evidence.isNullOrBlank() || evidence.length > 5000) {
            call.reject("La captura o el estado óptico no están disponibles.")
            return
        }
        if (!visionCapable) {
            call.reject("Este teléfono ejecuta BioMind sin visión; usá el análisis de estado.")
            return
        }
        runExclusive(call) {
            val activeEngine = engine ?: throw IllegalStateException("Primero activá BioMind en este teléfono.")
            val png = try {
                Base64.decode(imageBase64, Base64.DEFAULT)
            } catch (failure: IllegalArgumentException) {
                throw IllegalArgumentException("La imagen no es un PNG válido.")
            }
            if (png.size > 4 * 1024 * 1024) {
                throw IllegalArgumentException("La imagen supera el límite de tamaño.")
            }
            val instruction = """
                Sos BioMind, director de adquisición de Bio Beat: asistís a apoyar la yema del dedo
                sobre la cámara trasera con flash para medir pulso por fotopletismografía (PPG).
                Recibís UNA imagen del preview (dedo sobre el lente, fundido rojo) y un JSON con el
                estado óptico medido (contacto, sellado por cuadrante, centroide, etapa de guía,
                calidad de señal y resultados recientes de sondas).
                Evaluá la escena completa y devolvé SOLO un objeto JSON, sin texto extra, con esta forma:
                {"action":"guidance|pressure|wait","instruction":"<qué decirle al usuario, español, máx 140 caracteres>","region":<0-3 o null>,"rationale":"<causa breve>","confidence":<0.0-1.0>}
                Reglas: action=guidance si hay que mover/corregir el dedo; pressure si el problema es
                fuerza de apoyo; wait si conviene esperar. region solo si sugerís mover el dedo hacia
                ese cuadrante (0=arriba-izquierda,1=arriba-derecha,2=abajo-izquierda,3=abajo-derecha).
                Si la señal está verificada o la evidencia no indica una corrección clara, action=wait.
                La sugerencia de región es solo una candidata: el DSP la volverá a validar con datos
                actuales y puede descartarla. No afirmes que una acción se aplicó ni que la medición
                es clínicamente válida. No inventes mediciones: razoná solo con la imagen y los datos recibidos.
            """.trimIndent()
            val prompt = "ESTADO ÓPTICO: $evidence"
            val contents = Contents.of(listOf(
                Content.ImageBytes(png),
                Content.Text("$instruction\n\n$prompt"),
            ))
            val config = ConversationConfig(systemInstruction = Contents.of(
                "Respondés únicamente con el JSON pedido, sin markdown ni explicaciones."),
                samplerConfig = SamplerConfig(topK = 1, topP = 1.0, temperature = 0.0),
                maxOutputToken = 220, thinkingConfig = ThinkingConfig(enableThinking = false))
            val answer = activeEngine.createConversation(config).use { conversation ->
                conversation.sendMessage(contents, maxOutputToken = 220,
                    thinkingConfig = ThinkingConfig(enableThinking = false)).toString().trim()
            }
            if (answer.isBlank()) throw IllegalStateException("El modelo no devolvió una respuesta.")
            JSObject().put("text", answer)
        }
    }

    private fun runExclusive(call: PluginCall, action: () -> JSObject) {
        if (!busy.compareAndSet(false, true)) {
            call.reject("BioMind está procesando otra solicitud.")
            return
        }
        try {
            executor.execute {
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
                try { call.resolve(action()) }
                catch (failure: Exception) { call.reject(failure.message ?: "No se pudo ejecutar BioMind.", failure) }
                finally { busy.set(false) }
            }
        } catch (failure: RuntimeException) {
            busy.set(false)
            call.reject("BioMind no está disponible.", failure)
        }
    }

    private fun modelMarker() = File(context.filesDir, "$modelName.ok")

    /** El archivo ya superó la verificación SHA-256 en una preparación anterior. */
    private fun modelReady(file: File): Boolean =
        file.isFile && file.length() == expectedSize && modelMarker().isFile

    private fun notifyProgress(phase: String, percent: Int?, detail: String?) {
        val data = JSObject().put("phase", phase)
        if (percent != null) data.put("percent", percent)
        if (detail != null) data.put("detail", detail)
        notifyListeners("progress", data)
    }

    /**
     * El engine necesita los pesos (~2.3 GB) + KV cache + runtime. Por debajo
     * de este margen el sistema mata el proceso (OOM) en lugar de fallar limpio.
     */
    private fun ensureMemoryForEngine() {
        val activity = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val info = ActivityManager.MemoryInfo()
        activity.getMemoryInfo(info)
        val required = (expectedSize * 1.2).toLong()
        if (info.availMem < required) {
            throw IllegalStateException(
                "Memoria insuficiente para BioMind: hay %.1f GB disponibles y se necesitan ~%.1f GB. " +
                "Cerrá otras aplicaciones y reintentá.".format(info.availMem / 1e9, required / 1e9))
        }
    }

    private fun validModel(file: File): Boolean {
        if (!file.isFile || file.length() != expectedSize) return false
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { stream ->
            val buffer = ByteArray(65536)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) } == expectedHash
    }

    private fun downloadModel(destination: File) {
        val temporary = File(context.filesDir, "$modelName.download")
        var lastFailure: Exception? = null
        // Hasta 6 intentos alternando espejo: cada reintento reanuda los bytes escritos.
        repeat(6) { attempt ->
            try {
                downloadAttempt(temporary, modelUrls[attempt % modelUrls.size])
                notifyProgress("verify", null, "Verificando el modelo descargado…")
                if (!validModel(temporary)) throw IllegalStateException("No se pudo verificar el archivo del modelo.")
                android.system.Os.rename(temporary.absolutePath, destination.absolutePath)
                modelMarker().writeText("ok")
                return
            } catch (failure: Exception) {
                lastFailure = failure
                if (temporary.exists() && temporary.length() >= expectedSize) temporary.delete()
                if (attempt < 5) {
                    val percent = if (temporary.isFile) (temporary.length() * 100 / expectedSize).toInt() else 0
                    notifyProgress("download", percent.coerceIn(0, 99), "Conexión interrumpida; reanudando descarga…")
                    try { Thread.sleep(1500L * (attempt + 1)) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
                }
            }
        }
        if (temporary.exists()) temporary.delete()
        throw lastFailure ?: IllegalStateException("No se pudo descargar el modelo.")
    }

    private fun downloadAttempt(temporary: File, modelUrl: String) {
        var connection: HttpURLConnection? = null
        try {
            // Reanuda una descarga parcial previa en lugar de empezar de cero.
            // Un parcial corrupto o sobredimensionado se descarta y se reinicia.
            val resumed = if (temporary.isFile && temporary.length() < expectedSize) {
                temporary.length()
            } else {
                if (temporary.exists()) temporary.delete()
                0L
            }
            connection = URL(modelUrl).openConnection() as HttpURLConnection
            connection.connectTimeout = 30000
            connection.readTimeout = 60000
            connection.instanceFollowRedirects = true
            if (resumed > 0) connection.setRequestProperty("Range", "bytes=$resumed-")
            connection.connect()
            val code = connection.responseCode
            val append = when {
                code == HttpURLConnection.HTTP_OK -> {
                    if (temporary.exists()) temporary.delete()
                    false
                }
                code == HttpURLConnection.HTTP_PARTIAL && resumed > 0 -> true
                else -> throw IllegalStateException("La descarga del modelo devolvió HTTP $code.")
            }
            connection.inputStream.buffered().use { input ->
                java.io.FileOutputStream(temporary, append).buffered().use { output ->
                    val buffer = ByteArray(65536)
                    var total = if (append) resumed else 0L
                    var lastPercent = -1
                    var lastTickAt = System.currentTimeMillis()
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > expectedSize) throw IllegalStateException("La descarga supera el tamaño esperado.")
                        output.write(buffer, 0, count)
                        val percent = (total * 100 / expectedSize).toInt()
                        if (percent != lastPercent) {
                            // Si cada 1% tarda más de 90 s la conexión está
                            // estrangulada: abortar para reintentar con otra ruta CDN.
                            val now = System.currentTimeMillis()
                            if (lastPercent >= 0 && now - lastTickAt > 90_000) {
                                throw java.io.IOException("La descarga avanza demasiado lento.")
                            }
                            lastTickAt = now
                            lastPercent = percent
                            notifyProgress("download", percent, null)
                        }
                    }
                }
            }
        } finally {
            connection?.disconnect()
        }
    }

    override fun handleOnDestroy() {
        executor.execute { engine?.close(); engine = null }
        executor.shutdown()
        super.handleOnDestroy()
    }
}
