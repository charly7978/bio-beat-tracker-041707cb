/**
 * CAMPO DE COHERENCIA DE PULSO (PCF) — el contacto se PRUEBA, no se adivina.
 *
 * Problema de fondo: la entrada de la app era un escalar (media ponderada de un
 * ROI cuya máscara cambia cada frame) detrendado con una EMA. Cada píxel que
 * entra o sale de la máscara y cada salto de AE/flash/posición se colaba como un
 * escalón en la "señal", y la presencia de dedo se decidía por firmas de color
 * que fallan según la cámara. Un valor bien medido durante un milisegundo se
 * perdía en el siguiente frame.
 *
 * Principio: un dedo vivo sobre la lente produce una oscilación cardiaca que es
 *   (a) ESPACIALMENTE COHERENTE: muchas teselas oscurecen A LA VEZ (mismo signo),
 *   (b) PERIÓDICA en 40–200 lpm,
 *   (c) de amplitud fisiológica en densidad óptica (independiente de la ganancia),
 * mientras que luz ambiente, saltos de AE, temblor y ruido no cumplen las tres:
 *   - el ruido es incoherente entre teselas,
 *   - el temblor desplaza bordes con signos OPUESTOS (el vector propio mezcla signos),
 *   - un salto de AE/flash es un escalón común, no una periodicidad.
 *
 * Cómo se implementa (todo online, sin asignar memoria en el hot path):
 *  1. Rejilla FIJA GRID×GRID: la membresía no parpadea, así que no hay escalones
 *     por píxeles que entran/salen de una máscara.
 *  2. Dominio logarítmico: ln(I) vuelve aditivos los cambios multiplicativos de
 *     ganancia/flash; el pulso queda en unidades de densidad óptica.
 *  3. Integración de diferencias RECORTADAS: y ← λy + clip(Δ). Es un paso alto,
 *     pero un salto de iluminación de cualquier tamaño aporta como mucho STEP_CLIP
 *     (un pulso real nunca lo alcanza). Si la mayoría de teselas saltan juntas se
 *     declara un EVENTO y el Δ de ese frame se descarta por completo: el escalón
 *     desaparece sin reiniciar filtros ni abrir silencios.
 *  4. Covarianza espacial online → vector propio dominante (iteración de potencias
 *     con arranque en caliente). κ = λ₁/N mide la coherencia; el número efectivo de
 *     teselas (1/Σv⁴) mide la EXTENSIÓN; |Σv|/Σ|v| mide la consistencia de signo.
 *  5. Filtro espacial adaptado: la señal emitida es la media de teselas ponderada
 *     por v/σ (SNR por tesela), no la media de una máscara.
 *  6. Periodicidad por autocorrelación normalizada de la señal proyectada.
 *  7. La prueba es la media geométrica de los factores (un solo cero la anula) con
 *     histéresis temporal ABSENT → PROBING → PROVEN.
 *
 * Esto NO mide presión ni estima ningún signo vital: solo decide si hay un pulso
 * real y entrega la señal más limpia que el campo permite. Sin evidencia →
 * `pulse = 0` y `proven = false` (jamás un número inventado).
 */

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const P = VITAL_THRESHOLDS.PULSE_FIELD;
const SCAN_FRACTION = VITAL_THRESHOLDS.FINGER.ROI_SIZE_FRACTION;
const N_TILES = P.GRID * P.GRID;

export type PulseFieldState = 'ABSENT' | 'PROBING' | 'PROVEN';

export interface PulseFieldReading {
  state: PulseFieldState;
  /** `true` solo con pulso cardiaco coherente demostrado de forma sostenida. */
  proven: boolean;
  /** Prueba continua [0..1] (media geométrica de coherencia×extensión×signo×periodicidad×amplitud). */
  proof: number;
  /**
   * Pulso proyectado en densidad óptica (>0 = más oscuro), compensado por la
   * ganancia de los filtros del campo a la frecuencia detectada (misma amplitud
   * que la absorbancia real). 0 si no hay evidencia.
   */
  pulse: number;
  /** Pulso en las unidades de las demás fuentes del procesador (pulse × OUTPUT_GAIN). */
  pulseScaled: number;
  /** κ = λ₁/N de la matriz de correlación espacial [0..1]. */
  coherence: number;
  /** Número efectivo de teselas que participan del pulso (1/Σv⁴). */
  extent: number;
  /** Consistencia de signo del vector propio [0..1] (1 = todas oscurecen a la vez). */
  signConsistency: number;
  /** Autocorrelación normalizada en el rango cardiaco [0..1]. */
  periodicity: number;
  /** Frecuencia dominante en Hz (0 si no hay periodicidad). Informativa, no es un vital. */
  rateHz: number;
  /** RMS del pulso proyectado (densidad óptica) en la ventana. */
  amplitude: number;
  /** Teselas con señal utilizable en este frame. */
  activeTiles: number;
  /** `true` mientras se silencia tras un salto global de iluminación/posición. */
  settling: boolean;
  /** Pesos espaciales normalizados (suma 1) de cada tesela, fila a fila. */
  tileWeights: Float32Array;
}

function ramp(v: number, lo: number, hi: number): number {
  if (!(v > lo)) return 0;
  if (v >= hi) return 1;
  const t = (v - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

export class PulseCoherenceField {
  // Estado por tesela
  private readonly prevX = new Float64Array(N_TILES);
  private readonly hasPrev = new Uint8Array(N_TILES);
  private readonly integ = new Float64Array(N_TILES);
  private readonly lp = new Float64Array(N_TILES);
  private readonly cov = new Float64Array(N_TILES * N_TILES);
  private readonly vec = new Float64Array(N_TILES);
  private readonly tmp = new Float64Array(N_TILES);
  private readonly sigma = new Float64Array(N_TILES);
  private readonly active = new Uint8Array(N_TILES);
  private readonly frameValid = new Uint8Array(N_TILES);
  private readonly weights = new Float32Array(N_TILES);
  private readonly zNow = new Float64Array(N_TILES);
  /** Pendiente típica |Δ| por tesela (EMA): escala del recorte adaptativo. */
  private readonly slew = new Float64Array(N_TILES);

  // Ventana de la señal proyectada
  private readonly ring = new Float32Array(P.WINDOW);
  private ringLen = 0;
  private ringHead = 0;

  private lastTs = 0;
  private dtEma = 1 / 30;
  private blankUntil = 0;
  private covFrames = 0;
  private sinceEigen = 0;
  private haveVec = false;

  // Métricas retenidas entre evaluaciones
  private kappa = 0;
  private neff = 0;
  private signC = 0;
  private periodicity = 0;
  private rateHz = 0;
  private amplitude = 0;
  private cease = 1;
  private proof = 0;
  private enterMs = 0;
  private exitMs = 0;
  private state: PulseFieldState = 'ABSENT';
  private sinceEval = 0;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.prevX.fill(0);
    this.hasPrev.fill(0);
    this.integ.fill(0);
    this.lp.fill(0);
    this.cov.fill(0);
    this.vec.fill(0);
    this.sigma.fill(0);
    this.active.fill(0);
    this.weights.fill(0);
    this.zNow.fill(0);
    this.slew.fill(0);
    this.ring.fill(0);
    this.ringLen = 0;
    this.ringHead = 0;
    this.lastTs = 0;
    this.dtEma = 1 / 30;
    this.blankUntil = 0;
    this.covFrames = 0;
    this.sinceEigen = 0;
    this.haveVec = false;
    this.kappa = 0;
    this.neff = 0;
    this.signC = 0;
    this.periodicity = 0;
    this.rateHz = 0;
    this.amplitude = 0;
    this.cease = 1;
    this.proof = 0;
    this.enterMs = 0;
    this.exitMs = 0;
    this.state = 'ABSENT';
    this.sinceEval = 0;
  }

  /**
   * Procesa un frame. `tsMs` debe ser monótono y de la misma base de tiempo que
   * el resto del buffer (presentationTime). Frames con dt no positivo se ignoran.
   */
  observe(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    tsMs: number,
    stride = 3,
  ): PulseFieldReading {
    if (this.lastTs > 0 && tsMs <= this.lastTs) return this.snapshot(tsMs, 0, false);
    const dt =
      this.lastTs > 0 ? Math.min(0.25, Math.max(0.004, (tsMs - this.lastTs) / 1000)) : this.dtEma;
    this.lastTs = tsMs;
    this.dtEma += 0.05 * (dt - this.dtEma);

    this.sampleTiles(data, width, height, stride);

    // ── Δ por tesela (log-OD) y detección de evento global ────────────────────
    // Umbrales ADAPTATIVOS: un tope fijo por frame recorta pulsos fuertes a fps
    // bajos (5 % a 15 fps cambia ~2.7 %/frame). El recorte escala con el tiempo
    // entre frames y con la pendiente reciente de cada tesela (un pulso senoidal
    // tiene pico de |Δ| = π/2 × su media, así que SLEW_FACTOR × media nunca lo toca).
    const baseClip = P.STEP_CLIP * dt * 30;
    const eventRatio = P.EVENT_STEP / P.STEP_CLIP;
    let valid = 0;
    let jumping = 0;
    for (let k = 0; k < N_TILES; k++) {
      if (this.frameValid[k] === 0) continue;
      valid++;
      const clipK = Math.max(baseClip, P.SLEW_FACTOR * this.slew[k]);
      if (this.hasPrev[k] === 1 && Math.abs(this.zNow[k] - this.prevX[k]) > clipK * eventRatio) jumping++;
    }
    const event = valid >= 4 && jumping / valid >= P.EVENT_FRACTION;
    // Un salto global se ELIMINA (Δ = 0 en ese frame): el escalón no entra al
    // integrador y el estado del pulso no se reinicia, así que no hay ringing ni
    // silencio y la ventana de periodicidad sigue acumulando entre saltos.
    if (event) this.blankUntil = tsMs + P.EVENT_BLANK_MS;

    const lambda = Math.exp(-2 * Math.PI * P.HP_HZ * dt);
    const alphaLp = 1 - Math.exp(-2 * Math.PI * P.LP_HZ * dt);
    const settling = tsMs < this.blankUntil;

    for (let k = 0; k < N_TILES; k++) {
      if (this.frameValid[k] === 0) {
        // Tesela sin datos útiles: mantiene el estado, no aporta ni se inventa.
        this.hasPrev[k] = 0;
        this.active[k] = 0;
        continue;
      }
      const x = this.zNow[k];
      let delta = 0;
      if (this.hasPrev[k] === 1) {
        const clipK = Math.max(baseClip, P.SLEW_FACTOR * this.slew[k]);
        const rawDelta = x - this.prevX[k];
        // La escala aprende del |Δ| acotado: un salto aislado apenas la mueve.
        const bounded = Math.min(Math.abs(rawDelta), clipK * eventRatio);
        this.slew[k] += Math.min(1, dt / P.SLEW_TAU_S) * (bounded - this.slew[k]);
        if (!event) delta = rawDelta > clipK ? clipK : rawDelta < -clipK ? -clipK : rawDelta;
      }
      this.prevX[k] = x;
      this.hasPrev[k] = 1;
      this.integ[k] = this.integ[k] * lambda + delta;
      this.lp[k] += alphaLp * (this.integ[k] - this.lp[k]);
    }

    // z = vector de pulso por tesela de este frame (0 en teselas inválidas).
    // Se reutiliza `zNow` como destino tras haber leído x de cada tesela.
    for (let k = 0; k < N_TILES; k++) {
      this.zNow[k] = this.frameValid[k] === 1 ? this.lp[k] : 0;
    }

    if (!settling) {
      this.updateCovariance(dt);
      this.sinceEigen++;
      if (this.sinceEigen >= 3 && this.covFrames >= 24) {
        this.sinceEigen = 0;
        this.updateEigen();
      }
    }

    // ── Proyección adaptada ───────────────────────────────────────────────────
    // Proyectar siempre que exista vector espacial adaptado (incluso durante
    // micro-eventos, donde zNow conserva el delta acotado a 0 sin escalón).
    let pulse = 0;
    if (this.haveVec) {
      let num = 0;
      let den = 0;
      for (let k = 0; k < N_TILES; k++) {
        const w = this.weights[k];
        if (w > 0 && this.frameValid[k] === 1) {
          num += w * this.zNow[k];
          den += w;
        }
      }
      pulse = den > 0 ? num / den : 0;
    }

    this.ring[this.ringHead] = pulse;
    this.ringHead = (this.ringHead + 1) % P.WINDOW;
    if (this.ringLen < P.WINDOW) this.ringLen++;

    this.sinceEval++;
    if (this.sinceEval >= 4) {
      this.sinceEval = 0;
      this.evaluateWindow();
    }
    this.advanceProof(dt * 1000);

    return this.snapshot(tsMs, pulse, settling);
  }

  // ── Muestreo de teselas ─────────────────────────────────────────────────────
  /**
   * Calcula ln(media G) por tesela en `zNow` y la validez en `frameValid`.
   * Verde: mejor AC/DC bajo absorción de hemoglobina y el último canal en
   * saturar con flash. Se usa -ln(I) para que "más oscuro" sea positivo.
   */
  private sampleTiles(data: Uint8ClampedArray, width: number, height: number, stride: number): void {
    const s = Math.max(1, Math.min(16, Math.round(stride)));
    const side = Math.max(P.GRID * 2, Math.floor(Math.min(width, height) * SCAN_FRACTION));
    const x0 = Math.max(0, Math.floor((width - side) / 2));
    const y0 = Math.max(0, Math.floor((height - side) / 2));
    const tile = side / P.GRID;

    for (let ty = 0; ty < P.GRID; ty++) {
      const ya = y0 + Math.floor(ty * tile);
      const yb = Math.min(height, y0 + Math.floor((ty + 1) * tile));
      for (let tx = 0; tx < P.GRID; tx++) {
        const xa = x0 + Math.floor(tx * tile);
        const xb = Math.min(width, x0 + Math.floor((tx + 1) * tile));
        let sum = 0;
        let n = 0;
        let ok = 0;
        for (let y = ya; y < yb; y += s) {
          let i = (y * width + xa) * 4 + 1;
          for (let x = xa; x < xb; x += s) {
            const g = data[i];
            sum += g;
            n++;
            if (g >= P.TILE_LOW && g <= P.TILE_HIGH) ok++;
            i += 4 * s;
          }
        }
        const k = ty * P.GRID + tx;
        if (n === 0 || ok / n < P.TILE_VALID_FRACTION) {
          this.frameValid[k] = 0;
          this.zNow[k] = 0;
        } else {
          this.frameValid[k] = 1;
          this.zNow[k] = -Math.log((sum / n + 1) / 256);
        }
      }
    }
  }

  // ── Covarianza y vector propio ──────────────────────────────────────────────
  private updateCovariance(dt: number): void {
    this.covFrames++;
    const a = Math.max(dt / P.COV_TAU_S, 1 / this.covFrames);
    const keep = 1 - a;
    for (let i = 0; i < N_TILES; i++) {
      const zi = this.zNow[i];
      const row = i * N_TILES;
      for (let j = 0; j <= i; j++) {
        const v = keep * this.cov[row + j] + a * zi * this.zNow[j];
        this.cov[row + j] = v;
        this.cov[j * N_TILES + i] = v;
      }
    }
  }

  private updateEigen(): void {
    // Teselas activas: varianza sobre el piso. σ_k = sqrt(C_kk).
    let nAct = 0;
    for (let k = 0; k < N_TILES; k++) {
      const sd = Math.sqrt(this.cov[k * N_TILES + k]);
      this.sigma[k] = sd;
      const on = sd >= P.SIGMA_FLOOR ? 1 : 0;
      this.active[k] = on;
      nAct += on;
    }
    if (nAct < 4) {
      this.haveVec = false;
      this.kappa = 0;
      this.neff = 0;
      this.signC = 0;
      this.weights.fill(0);
      return;
    }

    // Iteración de potencias sobre la matriz de CORRELACIÓN (cada tesela pesa
    // igual en coherencia; el SNR se aplica luego en los pesos de proyección).
    if (!this.haveVec) {
      for (let k = 0; k < N_TILES; k++) this.vec[k] = this.active[k] === 1 ? 1 : 0;
    }
    let lambda1 = 0;
    for (let it = 0; it < 6; it++) {
      let norm = 0;
      for (let i = 0; i < N_TILES; i++) {
        if (this.active[i] === 0) {
          this.tmp[i] = 0;
          continue;
        }
        let acc = 0;
        const row = i * N_TILES;
        for (let j = 0; j < N_TILES; j++) {
          if (this.active[j] === 0) continue;
          acc += (this.cov[row + j] / (this.sigma[i] * this.sigma[j])) * this.vec[j];
        }
        this.tmp[i] = acc;
        norm += acc * acc;
      }
      norm = Math.sqrt(norm);
      if (norm < 1e-12) break;
      lambda1 = norm;
      for (let i = 0; i < N_TILES; i++) this.vec[i] = this.tmp[i] / norm;
    }

    // Signo: el pulso oscurece todas las teselas a la vez → Σv ≥ 0.
    let sumV = 0;
    let sumAbs = 0;
    let sum4 = 0;
    for (let i = 0; i < N_TILES; i++) sumV += this.vec[i];
    if (sumV < 0) for (let i = 0; i < N_TILES; i++) this.vec[i] = -this.vec[i];
    sumV = Math.abs(sumV);
    for (let i = 0; i < N_TILES; i++) {
      const v = this.vec[i];
      sumAbs += Math.abs(v);
      sum4 += v * v * v * v;
    }

    this.haveVec = true;
    this.kappa = Math.min(1, lambda1 / nAct);
    this.neff = sum4 > 1e-12 ? 1 / sum4 : 0;
    this.signC = sumAbs > 1e-9 ? Math.min(1, sumV / sumAbs) : 0;

    // Pesos del filtro adaptado: v/σ, solo componentes del signo dominante.
    let wSum = 0;
    for (let i = 0; i < N_TILES; i++) {
      const v = this.vec[i];
      const w = this.active[i] === 1 && v > 0 ? v / Math.max(this.sigma[i], P.SIGMA_FLOOR) : 0;
      this.weights[i] = w;
      wSum += w;
    }
    if (wSum > 0) for (let i = 0; i < N_TILES; i++) this.weights[i] /= wSum;
  }

  // ── Ventana: periodicidad, amplitud y cese ──────────────────────────────────
  private evaluateWindow(): void {
    const n = this.ringLen;
    if (n < P.MIN_WINDOW) {
      this.periodicity = 0;
      this.rateHz = 0;
      this.amplitude = 0;
      this.cease = 1;
      return;
    }
    const start = (this.ringHead - n + P.WINDOW) % P.WINDOW;
    const x = (t: number): number => this.ring[(start + t) % P.WINDOW];

    let mean = 0;
    for (let t = 0; t < n; t++) mean += x(t);
    mean /= n;
    let energy = 0;
    for (let t = 0; t < n; t++) {
      const d = x(t) - mean;
      energy += d * d;
    }
    const rms = Math.sqrt(energy / n);
    this.amplitude = rms;
    if (energy < 1e-18) {
      this.periodicity = 0;
      this.rateHz = 0;
      return;
    }

    // RMS del último segundo frente a la ventana: detecta que el pulso cesó.
    const recentN = Math.min(n, Math.max(8, Math.round(1 / this.dtEma)));
    let recentE = 0;
    for (let t = n - recentN; t < n; t++) {
      const d = x(t) - mean;
      recentE += d * d;
    }
    this.cease = Math.sqrt(recentE / recentN) / Math.max(rms, 1e-12);

    const fs = 1 / this.dtEma;
    const lagMin = Math.max(2, Math.floor(fs / P.RATE_MAX_HZ));
    const lagMax = Math.min(n - 8, Math.ceil(fs / P.RATE_MIN_HZ));
    let best = 0;
    let bestLag = 0;
    let prev = -1;
    let prev2 = -1;
    for (let lag = lagMin - 1; lag <= lagMax + 1; lag++) {
      let acc = 0;
      for (let t = 0; t + lag < n; t++) acc += (x(t) - mean) * (x(t + lag) - mean);
      // Corrige el sesgo por solapamiento decreciente.
      const r = (acc / energy) / Math.max(0.2, 1 - lag / n);
      if (prev >= 0 && prev2 >= 0 && prev > prev2 && prev >= r && lag - 1 >= lagMin && lag - 1 <= lagMax) {
        if (prev > best) {
          best = prev;
          bestLag = lag - 1;
        }
      }
      prev2 = prev;
      prev = r;
    }
    this.periodicity = Math.max(0, Math.min(1, best));
    this.rateHz = bestLag > 0 ? fs / bestLag : 0;
  }

  // ── Prueba e histéresis ─────────────────────────────────────────────────────
  private advanceProof(dtMs: number): void {
    const factorCoh = ramp(this.kappa, P.KAPPA_MIN, P.KAPPA_GOOD);
    const factorExt = ramp(this.neff, P.NEFF_MIN, P.NEFF_GOOD);
    const factorSign = ramp(this.signC, P.SIGN_MIN, P.SIGN_GOOD);
    const factorPer = ramp(this.periodicity, P.PERIODICITY_MIN, P.PERIODICITY_GOOD);
    let factorAmp = ramp(this.amplitude, P.AMPLITUDE_MIN, P.AMPLITUDE_GOOD);
    if (this.amplitude > P.AMPLITUDE_MAX) {
      factorAmp = ramp(2 * P.AMPLITUDE_MAX - this.amplitude, 0, P.AMPLITUDE_MAX);
    }
    const factorAlive = ramp(this.cease, P.CEASE_MIN, P.CEASE_GOOD);

    const product = factorCoh * factorExt * factorSign * factorPer * factorAmp * factorAlive;
    const instant = Math.pow(product, 1 / 6);
    // Subida inmediata, bajada suave: evita parpadeo sin retrasar la prueba.
    this.proof = instant >= this.proof ? instant : this.proof + 0.25 * (instant - this.proof);

    if (this.proof >= P.PROOF_ENTER) {
      this.enterMs += dtMs;
      this.exitMs = 0;
    } else {
      this.enterMs = Math.max(0, this.enterMs - dtMs);
      if (this.proof < P.PROOF_EXIT) this.exitMs += dtMs;
      else this.exitMs = 0;
    }

    if (this.state === 'PROVEN') {
      if (this.exitMs >= P.EXIT_MS) {
        this.state = this.proof >= P.PROOF_PROBE ? 'PROBING' : 'ABSENT';
        this.enterMs = 0;
      }
    } else if (this.enterMs >= P.ENTER_MS) {
      this.state = 'PROVEN';
      this.exitMs = 0;
    } else {
      this.state = this.proof >= P.PROOF_PROBE ? 'PROBING' : 'ABSENT';
    }
  }

  /**
   * Magnitud combinada de los dos filtros de 1 polo (paso alto + paso bajo) a la
   * frecuencia dominante detectada. Sin periodicidad no hay frecuencia que
   * compensar → 1. Acotada para no amplificar ruido si la frecuencia es dudosa.
   */
  private filterGain(): number {
    if (this.rateHz <= 0 || this.periodicity < P.PERIODICITY_MIN) return 1;
    const hp = this.rateHz / P.HP_HZ;
    const lp = this.rateHz / P.LP_HZ;
    const gain = (hp / Math.sqrt(1 + hp * hp)) / Math.sqrt(1 + lp * lp);
    return Math.min(1, Math.max(0.5, gain));
  }

  private snapshot(tsMs: number, pulse: number, settling: boolean): PulseFieldReading {
    let activeTiles = 0;
    for (let k = 0; k < N_TILES; k++) if (this.frameValid[k] === 1) activeTiles++;
    const out = this.state !== 'ABSENT' ? pulse / this.filterGain() : 0;
    return {
      state: this.state,
      proven: this.state === 'PROVEN',
      proof: this.proof,
      pulse: out,
      pulseScaled: out * P.OUTPUT_GAIN,
      coherence: this.kappa,
      extent: this.neff,
      signConsistency: this.signC,
      periodicity: this.periodicity,
      rateHz: this.rateHz,
      amplitude: this.amplitude,
      activeTiles,
      settling: settling || tsMs < this.blankUntil,
      tileWeights: this.weights,
    };
  }
}
