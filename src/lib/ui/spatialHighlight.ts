/**
 * Reflejo especular para materiales de vidrio espacial.
 *
 * Un único escuchador de puntero por raíz escribe `--mx`/`--my` (posición
 * del puntero en % del elemento) sobre el `.spatial-glass` más cercano.
 * Sin estado de React, sin re-renders: el brillo del vidrio sigue al dedo
 * o cursor por CSS. Best-effort y reversible vía `detachSpatialHighlight`.
 */

export function attachSpatialHighlight(root: HTMLElement): () => void {
  let current: HTMLElement | null = null;
  const onMove = (e: PointerEvent) => {
    const t = (e.target as HTMLElement | null)?.closest?.(".spatial-glass") as HTMLElement | null;
    if (current && current !== t) {
      current.style.removeProperty("--mx");
      current.style.removeProperty("--my");
      current = null;
    }
    if (!t) return;
    const r = t.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const mx = ((e.clientX - r.left) / r.width) * 100;
    const my = ((e.clientY - r.top) / r.height) * 100;
    t.style.setProperty("--mx", `${mx.toFixed(1)}%`);
    t.style.setProperty("--my", `${my.toFixed(1)}%`);
    current = t;
  };
  const onLeave = () => {
    if (current) {
      current.style.removeProperty("--mx");
      current.style.removeProperty("--my");
      current = null;
    }
  };
  root.addEventListener("pointermove", onMove, { passive: true });
  root.addEventListener("pointerleave", onLeave);
  return () => {
    root.removeEventListener("pointermove", onMove);
    root.removeEventListener("pointerleave", onLeave);
  };
}
