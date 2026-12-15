# src/lib/device

- Native camera open order comes only from `orderOpticalAttempts` (`opticalPlanMemory.ts`): at most one multi-camera plan, then bare rear cameras, with the qualifying plan remembered per inventory signature. Why: every failed Camera2 plan is a visible open/close cycle on the phone.
