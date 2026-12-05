package com.biobeat.tracker

import android.os.Process
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.ai.edge.litertlm.Backend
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
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Motor local independiente del bucle de adquisición. */
@CapacitorPlugin(name = "BioMind")
class BioMindPlugin : Plugin() {
    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)
    @Volatile private var engine: Engine? = null

    private val modelName = "qwen3-0.6b-int4.litertlm"
    private val expectedSize = 343490560L
    private val expectedHash = "bf1aba9ce8d963124407353c6aa4cbf72eba78db21ae133de983eac672ce83e0"
    private val modelUrl = "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/8d42ab5f1db14cad987fac57aeb17d070f9e180d/Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm"

    @PluginMethod
    fun status(call: PluginCall) {
        val model = File(context.filesDir, modelName)
        call.resolve(JSObject().put("downloaded", model.isFile && model.length() == expectedSize)
            .put("ready", engine != null).put("busy", busy.get()))
    }

    /** Se invoca únicamente mediante la acción explícita de activar el modelo. */
    @PluginMethod
    fun prepare(call: PluginCall) {
        runExclusive(call) {
            val model = File(context.filesDir, modelName)
            if (!validModel(model)) downloadModel(model)
            if (engine == null) {
                val created = Engine(EngineConfig(modelPath = model.absolutePath,
                    backend = Backend.CPU(threadCount = 1), maxNumTokens = 1024,
                    cacheDir = context.cacheDir.absolutePath))
                try {
                    created.initialize()
                    engine = created
                } catch (failure: Exception) {
                    created.close()
                    throw failure
                }
            }
            JSObject().put("ready", true)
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
        var connection: HttpURLConnection? = null
        try {
            connection = URL(modelUrl).openConnection() as HttpURLConnection
            connection.connectTimeout = 20000
            connection.readTimeout = 30000
            connection.instanceFollowRedirects = true
            connection.connect()
            if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                throw IllegalStateException("La descarga del modelo devolvió HTTP ${connection.responseCode}.")
            }
            connection.inputStream.buffered().use { input ->
                temporary.outputStream().buffered().use { output ->
                    val buffer = ByteArray(65536)
                    var total = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > expectedSize) throw IllegalStateException("La descarga supera el tamaño esperado.")
                        output.write(buffer, 0, count)
                    }
                }
            }
            if (!validModel(temporary)) throw IllegalStateException("No se pudo verificar el archivo del modelo.")
            android.system.Os.rename(temporary.absolutePath, destination.absolutePath)
        } finally {
            connection?.disconnect()
            if (temporary.exists()) temporary.delete()
        }
    }

    override fun handleOnDestroy() {
        executor.execute { engine?.close(); engine = null }
        executor.shutdown()
        super.handleOnDestroy()
    }
}
