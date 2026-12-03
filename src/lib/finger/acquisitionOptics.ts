export interface AcquisitionQuadrantOptics {
  sampledPixels: number;
  tissuePixels: number;
  tissueRatio: number;
  /** Mean of all sampled 0–255 camera values. */
  meanRed: number;
  meanGreen: number;
  /** Red-channel clipping and underexposure from the existing pixel thresholds. */
  clippedRatio: number;
  underexposedRatio: number;
  /** Tissue centroid in normalized coordinates of the complete camera frame. */
  centroid: { x: number; y: number } | null;
}

export interface AcquisitionOptics {
  /** Quadrants in camera coordinates: top-left, top-right, bottom-left, bottom-right. */
  quadrants: readonly [
    AcquisitionQuadrantOptics,
    AcquisitionQuadrantOptics,
    AcquisitionQuadrantOptics,
    AcquisitionQuadrantOptics,
  ];
}
