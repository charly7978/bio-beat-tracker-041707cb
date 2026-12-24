# Bio Beat Tracker para Android Studio

Descomprime el ZIP y abre la carpeta que contiene `settings.gradle` con **File → Open**. Evita rutas muy largas. No abras solo `app`.

1. Usa Android Studio Narwhal 3 Feature Drop (2025.1.3) o una versión posterior compatible con Android Gradle Plugin 8.13.0. En **Settings → Build Tools → Gradle** elige el wrapper del proyecto y JDK 21.
2. Instala Android SDK Platform 36, Build Tools 35.0.0 y 36.0.0 y Platform Tools desde SDK Manager. La primera sincronización descarga Gradle y dependencias de Maven. Mantén desactivado el modo sin conexión.
3. Espera a que termine **Sync Project with Gradle Files**. Selecciona **app**, variante **debug**, y pulsa **Run**. Android mínimo 8.0 (API 26). El emulador x86_64 sirve para interfaz y navegación. Para medir usa un teléfono ARM64 con Camera2, flash trasero y permiso de cámara.
4. Android Studio genera una firma de depuración local. Si hay instalada otra versión con firma distinta, respalda tus datos antes de desinstalarla. Desinstalar borra los datos locales.

## Contenido y actualización

El paquete incluye el código Android, los módulos nativos de Capacitor y la interfaz web compilada en `app/src/main/assets/public`. No requiere Node para abrir ni compilar. No edites los archivos web generados ni incluyas claves privadas en el proyecto.

Para modificar React o TypeScript usa el repositorio completo. Con Node 22.12 o superior y Git, ejecuta `npm ci` y luego `npm run android:studio` desde la raíz. Abre la nueva carpeta indicada dentro de `dist-android`. Cada exportación es independiente. Conserva tus cambios nativos en el repositorio original.

La variante release incluye ARM64 y requiere una firma de distribución propia. Las pruebas de interfaz en emulador no validan señales biométricas.
