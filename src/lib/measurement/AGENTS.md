# src/lib/measurement

- `BeatVerifiedReadiness` (señal lista por latido + tiempo útil) corre EN SOMBRA: solo diagnóstico y grabador. La etapa que decide pantalla sigue siendo `signalStabilization`; no conectar la verificada a UI, estado del pulso ni cierre sin sesiones reales en formato 2 que lo respalden (no debe haber dos máquinas decidiendo).
