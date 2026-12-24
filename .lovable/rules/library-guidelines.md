# RespuestaMedica — Guidelines

## Components

The design system exports these components — import them from `@ws-vcsctdejgnj0qbhyfxwn/d0b22276-d869-4f85-a933-fb27a8fb010d` and compose them before building anything from scratch:

`AIAnalysisModal`, `AcousticContextSettings`, `AcquisitionBroker`, `AcquisitionLabPanel`, `AcquisitionTraceRecorder`, `ActionButtons`, `AdaptivePixelRoi`, `ArrhythmiaProcessor`, `AuthEmailReturn`, `BandpassFilter`, `BesselFilter`, `BioMindAssistant`, `BioMindDirector`, `BloodPressureProcessor`, `Button`, `CalibrationManager`, `CameraErrorBoundary`, `CardiacModeLockIn`, `CircularBuffer`, `Constants`, `ConstraintLedger`, `DisclaimerModal`, `DisplayHold`, `DoubleEmaTracker`, `EcgModelInfo`, `ElgendiPeakDetector`, `EmailAuthForm`, `FacePulseChannel`, `FacePulseSettings`, `FingerExposureRecovery`, `FingerSilhouetteTracker`, `FrameCadence`, `HealthBridge`, `HealthRiskAnalyzer`, `HeartBeatProcessor`, `IntegritySentinel`, `LensPulseConsensus`, `LiveAlertTracker`, `MeasurementCopilot`, `MeasurementWindowValidator`, `MonitorControls`, `MotionArtifactCanceller`, `NetworkErrorBoundary`, `OpticalStatus`, `PPGFeatureExtractor`, `PPGSignalProcessor`, `PPGSignalSplitter`, `PeakDetectionEnsemble`, `PerfTracker`, `PoincarePlot`, `PpgToEcgEstimator`, `PpgToEcgNetwork`, `PressureCoach`, `PreviewStage`, `PulseFeedbackTracker`, `PulseIndicator`, `PulseSourceRanker`, `ResultsModal`, `RingF32`, `SessionRecorder`, `SessionRecordingSettings`, `SettingsModal`, `SignalProcessingErrorBoundary`, `SignalQualityIndex`, `SignalStabilizationScreen`, `SpO2Calculator`, `TelemedicineModal`, `ToastAction`, `ToastClose`, `ToastDescription`, `ToastProvider`, `ToastTitle`, `ToastViewport`, `Toast`, `TransferQualityModel`, `ValidationDataset`, `VitalAlertCard`, `VitalDisplayFilter`, `VitalSignsErrorBoundary`, `VitalSignsProcessor`, `VitalsSanityChecker`, `WebrtcCallWidget`

Per-component details (import stanzas, props, variants, examples) live in `.lovable/rules/libraries/{slug}/components.md` — on disk, not auto-loaded. Read that file or the component source when the name alone isn't enough.

## Theme Files

The design system's theme is delivered through the following files. The author's original source files carry the full wiring the design system needs — variable declarations, framework-specific directives, provider objects, etc. — and are the canonical import target.

- `@ws-vcsctdejgnj0qbhyfxwn/d0b22276-d869-4f85-a933-fb27a8fb010d/index.css` (source — preferred import)
- `@ws-vcsctdejgnj0qbhyfxwn/d0b22276-d869-4f85-a933-fb27a8fb010d/dist/tokens.css` (auto-generated flat list of CSS custom properties — a raw-values fallback only; does NOT carry framework-specific wiring that the source files above provide)

