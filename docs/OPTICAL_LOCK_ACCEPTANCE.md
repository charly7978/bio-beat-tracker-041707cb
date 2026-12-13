# Optical Lock — adquisición y continuidad

## Cambio acotado
- Conservar STABLE_CONTACT cuando la confirmación óptica se repite; la reconciliación de evidencia pulsátil sigue siendo obligatoria.
- La previsualización usa una copia reducida del mismo cuadro PPG, antes de transferir los píxeles al Worker. No repite getImageData, no guarda imágenes de sesión ni afecta estimadores.
- Caducidad visual a 520 ms; borrar copia al cambiar stream o detener captura.
- Mantener ROI adaptativa, fusión RGB, control ISP, cancelación de movimiento y todos los estimadores existentes. No sustituir por módulos duplicados.

## Verificación
Ejecutar npm run check:all. Repetir fixtures de contacto real y movimiento, anti falso positivo y pruebas de silueta. En Android, medir con referencia independiente, mismo dispositivo y condiciones, antes/después:
- Contacto físico p95 <= 300 ms; reconexión óptica p95 <= 500 ms.
- Captura 30–60 fps cuando el hardware lo permita; registrar cadencia real y pérdidas.
- 120 s continuos, objetivo >=99% tiempo válido con dedo quieto; cero latidos sin evidencia.
- Probar objeto rojo, flash abierto, saturación, dedo retirado, micromovimiento, reinicio de cámara y presión variable.
- Confirmar onda 3D, posición centrada, todas las mediciones y ausencia de falsos pulsos.
- No confundir recuperación óptica con confirmación de BPM, que necesita RR reales.

## Pendiente de evidencia
Migración CameraX/Camera2 y comparación MSPTD/qppg requieren pruebas separadas en dispositivo. No alterar umbrales, filtros o modelos clínicos a ciegas. El resultado de CI y la validación física son independientes. Estas metas no constituyen validación clínica.

## Refuerzo de cadencia
- La guía admite cada cuadro de una cámara a 30 fps; se elimina el mínimo de 36 ms que omitía alternadamente cuadros en una cadencia de 33,3 ms.
- Los ticks RAF y watchdog no pueden emitir una observación sin identidad de vídeo verificable. El callback real de cámara puede hacerlo porque acredita la llegada de un cuadro nuevo.
- CI anterior y del primer PR terminaron antes de asignar runner (runner_id=0, steps=[]). No se han ejecutado las pruebas integrales ni la validación física.

## Evidencia visual y continuidad
- Unificar los criterios de mantenimiento del contacto, conservar el estado óptico durante el microdeslizamiento con evidencia de tejido y excluir los cuadros inválidos.
- Contorno procedente de máscara real. Sin borde fiable, se muestra todo el campo óptico; la diana es referencia, no lectura biométrica. El centroide observado sustituye la segunda huella predefinida. No pedir desplazamiento con sello completo.
- La cámara PPG no garantiza resolución ni foco de crestas dactilares; no se afirma identificación biométrica. El registro espacial y correlación de tejido existentes son el soporte óptico.
