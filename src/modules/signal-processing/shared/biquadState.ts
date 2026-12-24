/** Cada etapa necesita memoria independiente para sus dos biquads. */
export function createBiquadState() {
  return [
    { x: [0, 0, 0], y: [0, 0, 0] },
    { x: [0, 0, 0], y: [0, 0, 0] },
  ];
}
