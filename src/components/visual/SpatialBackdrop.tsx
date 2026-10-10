import React, { useEffect, useRef } from "react";

/**
 * Fondo volumétrico en vivo para la vista inmersiva.
 *
 * Qué es: un plano a pantalla completa con un sombreado de fragmento
 * procedimental (WebGL1, sin dependencias) que pinta profundidad
 * volumétrica — degradados, lóbulos de luz y viñeta — a baja resolución
 * escalada. Cumple el rol de "material espacial" detrás de la cámara y la
 * interfaz de vidrio.
 *
 * Honestidad de la señal: los uniformes `u_sqi` (calidad real 0..1) y
 * `u_beat` (envolvente visual alimentada SOLO por el marcador de latido
 * real del pipeline) modulan el brillo. Sin señal no hay pulso visual:
 * el fondo degrada a su estado base tenue. Este componente nunca calcula
 * ni exhibe métricas fisiológicas; es pura presentación.
 *
 * Rendimiento: lienzo a ~0.35x (máx. 320 px de ancho), tope de ~30 fps,
 * pausa con pestaña oculta y con `prefers-reduced-motion` (un fotograma
 * estático). Solo toca transform/opacity del lienzo anfitrión.
 */

export type SpatialMode = "finger" | "gym";

export interface SpatialSignal {
  /** Calidad de señal real 0..100 (del pipeline). */
  quality: number;
  /** Marcador de latido real 0 | 1 (del pipeline). */
  beatMarker: number;
  mode: SpatialMode;
}

export interface SpatialUniforms {
  sqi01: number;
  modeMix: number;
}

/** Proyección pura señal → uniformes, con límites de dominio. Testeable. */
export function mapSignalToUniforms(quality: number, mode: SpatialMode): SpatialUniforms {
  const q = Number.isFinite(quality) ? quality : 0;
  const sqi01 = Math.min(1, Math.max(0, q / 100));
  return { sqi01, modeMix: mode === "gym" ? 1 : 0 };
}

const VERT_SRC = `
attribute vec2 a_pos;
void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

// Hash determinista en GPU (sin aleatoriedad de CPU): fract(sin(dot())) es
// la función de ruido canónica para el grano fino del sombreado.
const FRAG_SRC = `
precision mediump float;
uniform vec2  u_res;
uniform float u_time;
uniform float u_sqi;
uniform float u_beat;
uniform float u_mode;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
void main(){
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 c = uv - vec2(0.5, 0.42);
  c.x *= u_res.x / u_res.y;
  float r = length(c);
  // Base profunda: azul noche clínico, nunca negro puro (conserva vidrio).
  vec3 deep = vec3(0.012, 0.020, 0.045);
  vec3 top  = vec3(0.030, 0.055, 0.075);
  vec3 col = mix(deep, top, uv.y);
  // Paleta por modo: dedo = esmeralda/cian, gym = ámbar/cálido.
  vec3 tintA = mix(vec3(0.06, 0.45, 0.32), vec3(0.55, 0.34, 0.08), u_mode);
  vec3 tintB = mix(vec3(0.02, 0.35, 0.45), vec3(0.60, 0.20, 0.05), u_mode);
  // Dos lóbulos volumétricos a la deriva lenta + respiración.
  float drift = u_time * 0.07;
  vec2 p1 = vec2(sin(drift) * 0.28, cos(drift * 0.8) * 0.12 - 0.10);
  vec2 p2 = vec2(cos(drift * 0.6 + 1.7) * 0.32, sin(drift * 0.5 + 0.6) * 0.14 + 0.22);
  float d1 = length((c - p1) * vec2(1.0, 1.35));
  float d2 = length((c - p2) * vec2(1.0, 1.20));
  // La intensidad vive de la señal real: sin SQI el fondo casi desaparece.
  float gate = 0.18 + 0.82 * u_sqi;
  float glow = u_beat * u_beat;
  float l1 = exp(-d1 * d1 * 5.5) * (0.55 + 0.45 * glow) * gate;
  float l2 = exp(-d2 * d2 * 7.0) * (0.40 + 0.30 * glow) * gate;
  col += tintA * l1 * 0.55;
  col += tintB * l2 * 0.45;
  // Anillo de latido: se expande y atenúa con la envolvente visual.
  float ring = exp(-pow((r - (0.12 + (1.0 - u_beat) * 0.55)) * 9.0, 2.0)) * glow * gate;
  col += mix(tintA, tintB, u_mode * 0.5) * ring * 0.35;
  // Grano fino determinista + viñeta para asentar el vidrio superior.
  col += (hash(uv * u_res * 0.5 + fract(u_time) * 7.0) - 0.5) * 0.028;
  float vig = smoothstep(1.05, 0.35, r);
  col *= mix(0.55, 1.0, vig);
  gl_FragColor = vec4(col, 1.0);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

interface Props {
  quality: number;
  beatMarker: number;
  mode: SpatialMode;
}

const SpatialBackdrop: React.FC<Props> = ({ quality, beatMarker, mode }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveRef = useRef({ quality, beatMarker, mode });
  liveRef.current = { quality, beatMarker, mode };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let gl: WebGLRenderingContext | null = null;
    try {
      gl =
        (canvas.getContext("webgl", {
          antialias: false,
          depth: false,
          stencil: false,
          alpha: false,
          powerPreference: "low-power",
        }) as WebGLRenderingContext | null) ??
        (canvas.getContext("experimental-webgl") as WebGLRenderingContext | null);
    } catch {
      gl = null;
    }
    // Sin WebGL: el div de respaldo (CSS) queda visible; se oculta el lienzo.
    if (!gl) {
      canvas.style.display = "none";
      return;
    }
    const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      canvas.style.display = "none";
      return;
    }
    const prog = gl.createProgram();
    if (!prog) {
      canvas.style.display = "none";
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      canvas.style.display = "none";
      return;
    }
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "u_res");
    const uTime = gl.getUniformLocation(prog, "u_time");
    const uSqi = gl.getUniformLocation(prog, "u_sqi");
    const uBeat = gl.getUniformLocation(prog, "u_beat");
    const uMode = gl.getUniformLocation(prog, "u_mode");

    const resize = () => {
      const w = Math.max(2, Math.min(320, Math.round((canvas.clientWidth || 160) * 0.35)));
      const h = Math.max(2, Math.round(w * ((canvas.clientHeight || 320) / Math.max(1, canvas.clientWidth || 160))));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl!.viewport(0, 0, w, h);
      }
    };
    resize();
    window.addEventListener("resize", resize);

    let raf = 0;
    let lastFrame = 0;
    let lastBeatSeen = 0;
    // Envolvente visual del latido: decaimiento exponencial con tau ~0.45 s,
    // rearmada SOLO por el marcador de latido real. Etiquetada visual: no es
    // una métrica, solo la amplitud del resplandor.
    let visualBeat = 0;
    let lastTick = performance.now();
    const t0 = lastTick;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) {
        lastTick = now;
        return;
      }
      // Tope ~30 fps: el fondo no necesita cadencia de pantalla.
      if (now - lastFrame < 33 && !reduceMotion) return;
      lastFrame = now;
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTick) / 1000));
      lastTick = now;
      const live = liveRef.current;
      const u = mapSignalToUniforms(live.quality, live.mode);
      if (live.beatMarker === 1 && lastBeatSeen !== 1) visualBeat = 1;
      lastBeatSeen = live.beatMarker;
      visualBeat *= Math.exp(-dt / 0.45);
      if (visualBeat < 0.004) visualBeat = 0;
      gl!.uniform2f(uRes, canvas.width, canvas.height);
      gl!.uniform1f(uTime, reduceMotion ? 0 : (now - t0) / 1000);
      gl!.uniform1f(uSqi, u.sqi01);
      gl!.uniform1f(uBeat, visualBeat);
      gl!.uniform1f(uMode, u.modeMix);
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);
      // Con movimiento reducido: un solo fotograma y parar.
      if (reduceMotion) cancelAnimationFrame(raf);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      try {
        gl!.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
        /* liberación best-effort */
      }
    };
  }, []);

  const u0 = mapSignalToUniforms(quality, mode);
  return (
    <>
      {/* Respaldo CSS si WebGL no está disponible (el lienzo se oculta solo). */}
      <div
        aria-hidden="true"
        className="spatial-backdrop-fallback"
        style={{
          opacity: 0.35 + 0.65 * u0.sqi01,
          background:
            mode === "gym"
              ? "radial-gradient(120% 90% at 50% 30%, rgba(245,158,11,0.20), transparent 60%), radial-gradient(100% 80% at 50% 75%, rgba(220,80,30,0.16), transparent 65%), linear-gradient(#0a1420, #04070f)"
              : "radial-gradient(120% 90% at 50% 30%, rgba(16,185,129,0.22), transparent 60%), radial-gradient(100% 80% at 50% 75%, rgba(6,182,212,0.16), transparent 65%), linear-gradient(#06121a, #030710)",
        }}
      />
      <canvas ref={canvasRef} aria-hidden="true" className="spatial-backdrop-canvas" />
    </>
  );
};

export default SpatialBackdrop;
