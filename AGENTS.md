# Bio Beat para Android

Bio Beat adquiere PPG de contacto con cámara trasera y flash. La ruta de producción vive en `android/app`. Leé `docs/ARCHITECTURE.md` y la guía de investigación en `.agents/skills/biobeat-investigacion-integral/SKILL.md`. Los comandos y rutas web de los documentos anteriores son históricos.

- Conservá una sola cadena Kotlin. `PpgCamera` posee el ciclo de vida de CameraX y la exposición. `PpgOptics` mide fotometría. `PpgAcquisition` decide los tramos y detecta los picos. `PpgMonitor` representa los eventos. La presentación no avanza filtros ni estima BPM.
- Conservá los timestamps de sensor para el DSP. Toda interrupción de fuente, cambio fotométrico incompatible y retiro confirmado invalidan los intervalos entre latidos. La guía de huella es ilustrativa y sólo responde a estados y a picos observados.
- Favorecé apoyo de punta o yema inclinada. Probá la estabilidad con micromovimiento normal y recuperación automática sin reiniciar la sesión. No fabriques muestras, lecturas o pulsos cuando falte evidencia.
- Ejecutá `./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug` desde `android/`, con JDK 21 y SDK 36. Verificá firma y SHA-256 del APK. Guardá las claves de firma fuera del repositorio.
- Ante cambios de captación, compará en hardware el arranque, apoyo ligero, retiro y reentrada repetidos, latencia y cortes. Confirmá que se libere el flash al parar y pasar a segundo plano. Reportá si la comparación física está pendiente.
- No edites ni incluyas `.refact/`, `.kilo/` ni `.agent-cache/`. No dispares el workflow manual de GitHub Actions sin autorización.
