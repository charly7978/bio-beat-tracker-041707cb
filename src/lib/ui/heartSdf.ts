/**
 * HEART SDF RENDERER — corazón profesional por Signed Distance Field en WebGL.
 *
 * Técnica (investigación 2026): en visualización médica/scientífica premium la
 * forma se rasteriza desde un SDF (distancia con signo al borde) y el look se
 * deriva de esa distancia — fill, outline y glow `exp(-k·d)` — con bordes
 * anti-aliased a cualquier resolución (fromscratchlab/GLSL SDF, shaders.com,
 * TechBloat "Void Heart"). Se renderiza a un canvas OFFSCREEN y se compone sobre
 * el pozo 2D con `drawImage` (la señal real se ve por dentro, recortada al path
 * del corazón; el SDF añade el rim, el halo y el especular).
 *
 * Es PRESENTACIÓN pura: no mide ni decide. Late con el pulso REAL (uPulse) y su
 * amplitud escala con la fuerza real (uStrength). Sin WebGL → devuelve null y el
 * llamador cae al corazón 2D (sin regresión).
 */

const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uPulse;    // 0..1 (diástole..sístole) — deformación REAL
uniform float uStrength; // 0..1 (fuerza de señal real)
uniform float uGlow;     // 0..1 (destello del latido)

// Corazón implícito canónico: (x^2+y^2-1)^3 - x^2*y^3 < 0 dentro (lóbulos arriba,
// punta abajo). Aproximamos distancia con signo dividiendo por |grad f|.
float sdHeart(vec2 p) {
  p.y += 0.12;                       // centra (punta abajo)
  float xx = p.x * p.x;
  float yy = p.y * p.y;
  float a = xx + yy - 1.0;
  return a * a * a - xx * p.y * yy;  // (x^2+y^2-1)^3 - x^2*y^3
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - uRes) / uRes.y;
  uv.y = -uv.y;                              // WebGL (y arriba) → pantalla (lóbulos arriba)
  // Escala base (cabe entero en el frame con margen) / latido real (sístole expande).
  float beat = 1.0 + 0.06 * uPulse * (0.4 + 0.6 * uStrength);
  uv *= 1.22 / max(0.0001, beat);

  float f = sdHeart(uv);
  float e = 0.012;
  float fx = sdHeart(uv + vec2(e, 0.0)) - sdHeart(uv - vec2(e, 0.0));
  float fy = sdHeart(uv + vec2(0.0, e)) - sdHeart(uv - vec2(0.0, e));
  float grad = max(1e-4, length(vec2(fx, fy)) / (2.0 * e));
  float d = f / grad;                        // distancia con signo aprox

  float aa = 0.03;
  float inside = 1.0 - smoothstep(-aa, aa, d);
  float rim = exp(-15.0 * abs(d));
  float glow = exp(-9.0 * max(d, 0.0)) * (1.0 - inside);
  float spec = exp(-32.0 * length(uv - vec2(-0.40, 0.42)));

  vec3 deep = vec3(0.22, 0.01, 0.05);
  vec3 rimC = vec3(1.00, 0.42, 0.50);
  vec3 glowC = vec3(0.90, 0.10, 0.28);
  vec3 specC = vec3(1.00, 0.90, 0.93);

  vec3 col = deep * (inside * 0.40);
  col += rimC * rim * (0.55 + 0.45 * uGlow);
  col += glowC * glow * (0.50 + 0.50 * uGlow) * (0.5 + 0.5 * uStrength);
  col += specC * spec * 0.6 * inside;

  float a = inside * 0.30 + rim * 0.9 + glow * 0.7 + spec * 0.5 * inside;
  a = clamp(a, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
}
`;

export class HeartSdfRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private uRes: WebGLUniformLocation | null = null;
  private uPulse: WebGLUniformLocation | null = null;
  private uStrength: WebGLUniformLocation | null = null;
  private uGlow: WebGLUniformLocation | null = null;
  private ready = false;
  readonly size: number;

  constructor(size = 256) {
    this.size = size;
    try {
      this.init();
    } catch {
      this.ready = false;
    }
  }

  private compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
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

  private init(): void {
    const canvas = document.createElement('canvas');
    canvas.width = this.size;
    canvas.height = this.size;
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) return;
    const vs = this.compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = this.compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return;
    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.uRes = gl.getUniformLocation(prog, 'uRes');
    this.uPulse = gl.getUniformLocation(prog, 'uPulse');
    this.uStrength = gl.getUniformLocation(prog, 'uStrength');
    this.uGlow = gl.getUniformLocation(prog, 'uGlow');

    this.canvas = canvas;
    this.gl = gl;
    this.program = prog;
    this.ready = true;
  }

  get available(): boolean {
    return this.ready;
  }

  /**
   * Renderiza el corazón SDF y devuelve el canvas (o null si no hay WebGL).
   * pulse [0..1] deformación real; strength [0..1]; glow [0..1] destello del latido.
   */
  render(pulse: number, strength: number, glow: number): HTMLCanvasElement | null {
    if (!this.ready || !this.gl || !this.canvas) return null;
    const gl = this.gl;
    gl.viewport(0, 0, this.size, this.size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    if (this.uRes) gl.uniform2f(this.uRes, this.size, this.size);
    if (this.uPulse) gl.uniform1f(this.uPulse, Math.max(0, Math.min(1, pulse)));
    if (this.uStrength) gl.uniform1f(this.uStrength, Math.max(0, Math.min(1, strength)));
    if (this.uGlow) gl.uniform1f(this.uGlow, Math.max(0, Math.min(1, glow)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  dispose(): void {
    if (this.gl) {
      const ext = this.gl.getExtension('WEBGL_lose_context');
      ext?.loseContext();
    }
    this.gl = null;
    this.canvas = null;
    this.ready = false;
  }
}