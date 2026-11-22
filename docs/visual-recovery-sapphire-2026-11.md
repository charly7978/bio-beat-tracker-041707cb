# Recuperación visual segura — Bio Beat · 21-11-2026

## Estado y separación de responsabilidades
- **Primero se revirtió**, sin force-push, el último par de commits con regresión de ondas/medición: `e7cd5f1` y `9b33153`. El commit de reversión `2cd9ae55` recupera exactamente el árbol de `24c8cbb7`, incluido el visor anatómico, la huella centrada en ROI y la corrección de crestas incompletas de `ddf0957`/`f7e5121`.
- **Después**, en un commit separado, solo se modifican tokens de color/superficies y un cálculo de ancho de controles. No se altera el flujo de captura, el Worker, el detector de latidos, la ganancia, la velocidad de onda ni el trazado.
- Vercel rechazó el despliegue de la reversión por límite de compilaciones del plan. La aprobación de acceso al equipo puede permitir promover un build anterior READY sin nueva compilación. La nueva revisión visual queda en GitHub mientras no se confirme un despliegue.

## Investigación comparada
Se compararon tres estrategias para el requerimiento de alto brillo/vidrio sin penalizar FPS:
1. **Backdrop-filter y brillos animados en toda el área de onda:** rechazado. Una superficie grande obliga a nuevos pasos de composición; riesgo de carga de GPU en móvil; MDN y WebKit documentan el costo de filtros.
2. **Migración a WebGL, nueva escena o modelo 3D:** rechazado: duplicaría el render y no resolvería el solapamiento de controles. Además, aumenta riesgo de romper el botón Iniciar.
3. **Recuperar la paleta original fría del propio repositorio (commit `b105dc1`) y enriquecer superficies estáticas:** elegido. Mantiene Canvas 2D actual, brillo de lectura y transparencia en zonas pequeñas, sin nuevos bucles.

Fuentes externas:
- MDN CSS performance: https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Performance/CSS
- WebKit sobre el costo compositivo de backdrop-filter: https://webkit.org/blog/3632/introducing-backdrop-filters/
- W3C WCAG 2.2, contraste de texto 4.5:1 y elementos gráficos esenciales 3:1: https://www.w3.org/TR/WCAG22/
- MDN prefers-reduced-motion: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion

## Cambios específicos
- `src/index.css`: grafito azul/cian, luminancia fría, paneles translúcidos, borde óptico y sombreado **estático**; sin blur en barra completa de acciones, blur reducido en controles pequeños.
- `src/lib/ui/ppgCanvasRenderer.ts`: **solo constantes de color y paradas de gradientes ya existentes**; conserva trazo real, BPM, filtros y `CARDIAC_WAVE_CONFIG`.
- `src/lib/ui/ppg3dProjection.ts`: colores de piso/horizonte/pareces/glints, **sin geometría, animaciones nuevas ni transformaciones de dedo**.
- `src/lib/ui/monitorLayout.ts`: el ancho vertical de controles pasa de 212 px a `plot.w`. Dos grupos existentes de botones requerían más ancho que 212px y se desbordaban. No cambia el plot ni los valores medidos.
- `src/lib/ui/__tests__/monitorLayout.test.ts`: regresión para 320–390 px, controles visibles en vertical.

## Criterio de aceptación
- El monitor no desaparece tras Iniciar, tanto en reposo como al colocar un dedo.
- La huella conserva el ROI y orientación actuales, sin nuevos contornos cardíacos inventados.
- Ondas y BPM idénticos al commit de medición `24c8cbb7`; los cambios visuales no deben alterar sampleRate, filtros, escala temporal ni el Worker.
- Controles inferiores no se superponen en 320/360/375/390 px.
- Sin filtros blur en todo el Canvas ni animaciones de actividad no basadas en pulsos.
- Toda prueba Android real pendiente debe describirse como pendiente. Vercel READY no es validación fisiológica.
