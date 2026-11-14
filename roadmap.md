# Unified vital display smoothing
- [x] Remove presentation EMAs from vital and heartbeat processors; preserve estimator and gate logic.
- [x] Apply one ref-owned display filter in the router, never in React updater functions; keep raw save data separate.
- [x] Remove the monitor's extra numeric filter without changing its design.
- [x] Test A/B settling latency, precision, resets, clinical boundaries and router wiring.
- [x] Verify available preview signals and commit changes; physical camera validation requires a real device.

# Repository cleanup and final security
- [ ] Replace the obsolete privileged proxy with authenticated, RLS-scoped access without shared response caches.
- [ ] Reject malformed AI analysis input and remove fabricated calibration results.
- [ ] Deduplicate encrypted local saves and repeated history fetching; preserve existing stored data.
- [ ] Run regression tests, repository guardrails and available preview/security checks.
- [ ] Deep security results: waiting for the background scan notification.
