# src/modules

- `HeartBeatProcessor`: un hueco OBSERVADO (cuadros rechazados uno a uno, sin pausa de cámara, más corto que la vigencia del pulso) descarta la onda partida pero conserva intervalos, último latido y la marca del hueco (ningún intervalo lo cruza). Solo una pausa de cámara o un corte de segmento reinician el ritmo. Antes cada salto de luz borraba el pulso publicado.
