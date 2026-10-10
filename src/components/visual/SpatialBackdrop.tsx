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

export type SpatialDensity = "idle" | "search" | "focus";

/** Calm UI: en foco la señal manda y el fondo retrocede; en búsqueda respira. */
export function mapDensityToDim(density: SpatialDensity): number {
  if (density === "focus") return 0.55;
  if (density === "search") return 0.85;
  return 1;
}

const WGSL_SRC = `
struct U { res : vec2f, time : f32, sqi : f32, beat : f32, mode : f32, dim : f32 };
@group(0) @binding(0) var<uniform> u : U;
@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0,-1.0), vec2f(3.0,-1.0), vec2f(-1.0,3.0));
  return vec4f(p[i], 0.0, 1.0);
}
fn hash(p : vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1,311.7))) * 43758.5453123); }
@fragment fn fs(@builtin(position) pos : vec4f) -> @location(0) vec4f {
  let uv = pos.xy / u.res;
  var c = uv - vec2f(0.5, 0.42);
  c.x *= u.res.x / u.res.y;
  let r = length(c);
  var col = mix(vec3f(0.012,0.020,0.045), vec3f(0.030,0.055,0.075), uv.y);
  let tintA = mix(vec3f(0.06,0.45,0.32), vec3f(0.55,0.34,0.08), u.mode);
  let tintB = mix(vec3f(0.02,0.35,0.45), vec3f(0.60,0.20,0.05), u.mode);
  let drift = u.time * 0.07;
  let p1 = vec2f(sin(drift) * 0.28, cos(drift * 0.8) * 0.12 - 0.10);
  let p2 = vec2f(cos(drift * 0.6 + 1.7) * 0.32, sin(drift * 0.5 + 0.6) * 0.14 + 0.22);
  let d1 = length((c - p1) * vec2f(1.0, 1.35));
  let d2 = length((c - p2) * vec2f(1.0, 1.20));
  let gate = (0.18 + 0.82 * u.sqi) * u.dim;
  let glow = u.beat * u.beat;
  let l1 = exp(-d1 * d1 * 5.5) * (0.55 + 0.45 * glow) * gate;
  let l2 = exp(-d2 * d2 * 7.0) * (0.40 + 0.30 * glow) * gate;
  col += tintA * l1 * 0.55;
  col += tintB * l2 * 0.45;
  let ring = exp(-pow((r - (0.12 + (1.0 - u.beat) * 0.55)) * 9.0, 2.0)) * glow * gate;
  col += mix(tintA, tintB, u.mode * 0.5) * ring * 0.35;
  col += (hash(uv * u.res * 0.5 + fract(u.time) * 7.0) - 0.5) * 0.028;
  let vig = smoothstep(1.05, 0.35, r);
  col *= mix(0.55, 1.0, vig);
  return vec4f(col, 1.0);
}
`;

interface Props {
  quality: number;
  beatMarker: number;
  mode: SpatialMode;
  /** Densidad adaptativa (UI cognitiva local): focus atenúa el fondo. */
  density?: SpatialDensity;
}

const SpatialBackdrop: React.FC<Props> = ({ quality, beatMarker, mode, density = "idle" }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveRef = useRef({ quality, beatMarker, mode, density });
  liveRef.current = { quality, beatMarker, mode, density };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cancelled = false;
    let cleanupWebGL: (() => void) | null = null;

    // Vía 1 (vanguardia): WebGPU nativo con WGSL — compute-style render a
    // baja resolución, mismo lenguaje visual que el fallback WebGL. Si no hay
    // adaptador, se cae a la vía WebGL sin prometer lo que no existe.
    const tryWebGPU = async (): Promise<boolean> => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const nav = navigator as any;
        if (!nav?.gpu?.requestAdapter) return false;
        const adapter = await nav.gpu.requestAdapter();
        if (!adapter || cancelled) return false;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const device = await (adapter as any).requestDevice();
        if (cancelled) return false;
        const ctx = (canvas.getContext("webgpu") as unknown as {
          configure: (c: unknown) => void;
          getCurrentTexture: () => { createView: () => unknown };
        } | null);
        if (!ctx) return false;
        ctx.configure({ device, format: "bgra8unorm", alphaMode: "opaque" });
        const module = device.createShaderModule({ code: WGSL_SRC });
        const pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: { module, entryPoint: "vs" },
          fragment: { module, entryPoint: "fs", targets: [{ format: "bgra8unorm" }] },
          primitive: { topology: "triangle-list" },
        });
        const uniformBuf = device.createBuffer({ size: 32, usage: 0x40 | 0x08 });
        const bind = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
        });
        const resize = () => {
          const w = Math.max(2, Math.min(320, Math.round((canvas.clientWidth || 160) * 0.35)));
          const h = Math.max(2, Math.round(w * ((canvas.clientHeight || 320) / Math.max(1, canvas.clientWidth || 160))));
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
        };
        resize();
        window.addEventListener("resize", resize);
        let raf = 0;
        let lastFrame = 0;
        let visualBeat = 0;
        let lastBeatSeen = 0;
        let lastTick = performance.now();
        const t0 = lastTick;
        const data = new DataView(new ArrayBuffer(32));
        const frame = (now: number) => {
          if (cancelled) return;
          raf = requestAnimationFrame(frame);
          if (document.hidden) { lastTick = now; return; }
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
          resize();
          data.setFloat32(0, canvas.width, true);
          data.setFloat32(4, canvas.height, true);
          data.setFloat32(8, reduceMotion ? 0 : (now - t0) / 1000, true);
          data.setFloat32(12, u.sqi01, true);
          data.setFloat32(16, visualBeat, true);
          data.setFloat32(20, u.modeMix, true);
          data.setFloat32(24, mapDensityToDim(live.density), true);
          device.queue.writeBuffer(uniformBuf, 0, data.buffer);
          const enc = device.createCommandEncoder();
          const pass = enc.beginRenderPass({
            colorAttachments: [{
              view: ctx.getCurrentTexture().createView(),
              loadOp: "clear",
              storeOp: "store",
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            }],
          });
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bind);
          pass.draw(3);
          pass.end();
          device.queue.submit([enc.finish()]);
          if (reduceMotion) cancelAnimationFrame(raf);
        };
        raf = requestAnimationFrame(frame);
        cleanupWebGL = () => {
          cancelAnimationFrame(raf);
          window.removeEventListener("resize", resize);
          try { device.destroy(); } catch { /* best-effort */ }
        };
        return true;
      } catch {
        return false;
      }
    };

    // Vía 2 (estable): WebGL1 procedimental existente.
    const startWebGL = (): (() => void) => {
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
      return () => undefined;
    }
    const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      canvas.style.display = "none";
      return () => undefined;
    }
    const prog = gl.createProgram();
    if (!prog) {
      canvas.style.display = "none";
      return () => undefined;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      canvas.style.display = "none";
      return () => undefined;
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
    };

    // Orquestación: WebGPU primero (vanguardia), WebGL como fallback estable,
    // CSS como último respaldo. Sin WebGPU el lienzo sigue vivo en WebGL.
    let cleanup: (() => void) | null = null;
    let alive = true;
    void tryWebGPU().then((ok) => {
      if (!alive) return;
      if (ok) {
        cleanup = cleanupWebGL;
        return;
      }
      // WebGPU no disponible o falló: reclutar WebGL sobre el MISMO canvas.
      // (getContext('webgpu') devuelve null sin bloquear el contexto webgl.)
      cleanup = startWebGL();
    });
    return () => {
      alive = false;
      cancelled = true;
      if (cleanup) cleanup();
      else if (cleanupWebGL) cleanupWebGL();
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
