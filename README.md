# Bio Beat

Monitor Android de pulso óptico por contacto con la cámara trasera y su flash. Abrí Bio Beat, pulsá **Iniciar** y apoyá suavemente la punta o la yema sobre la lente trasera activa. La captura sigue abierta al levantar el dedo y vuelve a adquirir cuando lo apoyás de nuevo. La onda y las pulsaciones por minuto son referenciales. El APK funciona sin conexión.

Esta etapa del proyecto se concentra en captación, onda PPG y frecuencia de pulso. Los documentos de investigación y los experimentos de etapas anteriores se conservan como historial. El punto de partida de Android antes de la migración es el commit `af15cf4d4716dd0eefaede5c1ef7f7ea095af438`.

## Compilar

Se requiere JDK 21, Android SDK 36 y un teléfono con cámara trasera y flash para evaluar adquisición física. El APK admite Android 8.0 o posterior.

```sh
cd android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

En Windows, usá `gradlew.bat`. El APK de prueba está en `android/app/build/outputs/apk/debug/app-debug.apk`. Su identificador `com.biobeat.tracker.nativepreview` permite instalarlo junto al APK anterior. El identificador de publicación es `com.biobeat.tracker`.

[Arquitectura y verificación](docs/ARCHITECTURE.md)
