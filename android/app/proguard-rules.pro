# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ---------------------------------------------------------------------------
# REGLAS PARA R8 (minifyEnabled true)
#
# POR QUÉ SON NECESARIAS. Capacitor descubre los plugins por REFLEXIÓN: lee las
# clases anotadas con @CapacitorPlugin para saber qué métodos exponer al
# JavaScript. R8 no puede ver esa referencia —es una cadena en tiempo de
# ejecución— así que, sin estas reglas, elimina u ofusca las clases de los
# plugins. El síntoma es silencioso y CONFUSO: la app arranca, la cámara
# funciona, y sin embargo la háptica y el audio no hacen nada.
#
# Esto no es hipotético: es exactamente el fallo que reportó el usuario
# (vibración muda en Android). Sin estas reglas, activar minify lo reintroduce.
# ---------------------------------------------------------------------------

# Las anotaciones que el bridge busca por nombre deben sobrevivir.
-keepattributes *Annotation*, InnerClasses, Signature, RuntimeVisible*

# La clase Plugin y la interfaz que implementa cada plugin: el bridge las
# instancia por reflexión y necesita ver sus métodos públicos.
-keep public class com.getcapacitor.Plugin { *; }
-keep public class * implements com.getcapacitor.Plugin { *; }
-keep public class * extends com.getcapacitor.Plugin { *; }

# Los plugins registrados de esta app. Los tres aparecen en
# capacitor.plugins.json y se llaman desde TypeScript: si R8 los renombra, el
# puente no los encuentra. Los paquetes se LEÍERON de capacitor.plugins.json,
# no se supusieron — el de salud es `app.capgo.plugin.health`, no `dev.capgo.*`.
-keep class com.capacitorjs.plugins.** { *; }
-keep class app.capgo.plugin.** { *; }

# JSObject y sus subclases: son el tipo de retorno de casi todos los métodos
# del bridge, y se serializan por reflexión al cruzar la frontera JS <-> Java.
-keep class com.getcapacitor.JSObject { *; }
-keep class * extends com.getcapacitor.JSObject { *; }

# Capacitor resuelve plugins por el nombre de clase declarado en el JSON, y
# `getClass().getName()` debe devolver la cadena original, no una ofuscada.
-keepnames class com.getcapacitor.** { *; }

