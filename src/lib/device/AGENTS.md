# src/lib/device

- Tras fijar la cámara solo `FingerExposureRecovery.trimLocked` cambia la exposición: imagen oscura (rojo del tejido bajo `darkTissueRed`), lente cubierta y ningún pulso saliendo durante `trimDwellMs`; pasos acotados para no quemar, verificados y con tope por colocación. No agregar otro corrector de exposición con la cámara fijada.
