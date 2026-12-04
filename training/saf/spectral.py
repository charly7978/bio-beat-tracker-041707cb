"""Fit an effective linear RGB operator and invert it on a declared basis."""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import linprog, lsq_linear


PROFILE_FORMAT = "bio-spectral-profile@1"
CALIBRATION_FORMAT = "bio-spectral-calibration@1"
RGB_FORMAT = "bio-spectral-rgb@1"
INVERSION_FORMAT = "bio-spectral-inversion@1"
DEFAULT_MAX_CONDITION = 1_000.0


class InputError(ValueError):
    """An input or optical profile could not support the requested operation."""

    def __init__(self, message, status="INVALID_INPUT", diagnostics=None):
        super().__init__(message)
        self.status = status
        self.diagnostics = diagnostics


def numeric_array(value, shape, field):
    try:
        array = np.asarray(value, dtype=float)
    except (ValueError, TypeError, OverflowError) as exc:
        raise InputError(f"{field} must contain finite numbers") from exc
    if array.shape != shape or not np.all(np.isfinite(array)):
        raise InputError(f"{field} must contain finite numbers with shape {shape}")
    return array


def require_string(value, field):
    if not isinstance(value, str) or not value.strip():
        raise InputError(f"{field} is required")
    return value


def require_format(document, expected):
    if not isinstance(document, dict) or document.get("format") != expected:
        raise InputError(f"Expected JSON format {expected}")


def metadata(document):
    domain = document.get("domain")
    if domain not in ("linear_rgb", "linear_rgb_delta"):
        raise InputError("domain must be linear_rgb or linear_rgb_delta")
    return {
        "calibration_id": require_string(document.get("calibration_id"), "calibration_id"),
        "capture_config": require_string(document.get("capture_config"), "capture_config"),
        "domain": domain,
    }


def component_basis(document):
    components = document.get("components")
    if not isinstance(components, list) or not components:
        raise InputError("components must be a nonempty array")
    clean = []
    names = set()
    for component in components:
        if not isinstance(component, dict):
            raise InputError("Each component must specify its basis and bounds")
        name = require_string(component.get("name"), "components[].name")
        if name in names:
            raise InputError(f"Duplicate component name {name}")
        names.add(name)
        source = require_string(component.get("source"), f"source of {name}")
        kind = component.get("kind", "basis")
        if kind not in ("basis", "chromophore"):
            raise InputError(f"Unsupported basis kind {kind}")
        if "lower" not in component or "upper" not in component:
            raise InputError(f"Explicit lower and upper bounds are required for {name}, using null if unbounded")
        lower = component["lower"]
        upper = component["upper"]
        if any(value is not None and (
            type(value) not in (int, float) or not np.isfinite(value)
        ) for value in (lower, upper)):
            raise InputError(f"Bounds for {name} must be finite numbers or null")
        if lower is not None and upper is not None and lower >= upper:
            raise InputError(f"Lower bound must be below the upper bound for {name}")
        clean.append({"name": name, "source": source, "kind": kind, "lower": lower, "upper": upper})
    return clean


def require_condition_limit(max_condition):
    if not np.isfinite(max_condition) or max_condition < 1:
        raise InputError("max-condition must be finite and at least 1")


def characterize(matrix, max_condition, field):
    values = np.linalg.svd(matrix, compute_uv=False)
    cutoff = np.finfo(float).eps * max(matrix.shape) * values[0]
    rank = int(np.sum(values > cutoff))
    full = rank == matrix.shape[1]
    condition = float(values[0] / values[-1]) if full else None
    diagnostics = {
        "rows": matrix.shape[0],
        "columns": matrix.shape[1],
        "rank": rank,
        "singular_values": values.tolist(),
        "rank_cutoff": float(cutoff),
        "condition": condition,
        "max_condition": max_condition,
    }
    if not full or condition > max_condition:
        raise InputError(f"{field} cannot identify the declared basis at the selected condition limit",
                         "UNIDENTIFIABLE", diagnostics)
    return diagnostics


def linear_rgb(value, domain, field):
    rgb = numeric_array(value, (3,), field)
    if domain == "linear_rgb" and np.any(rgb < 0):
        raise InputError(f"{field} must be nonnegative in linear_rgb")
    return rgb


def closure(residuals, observed):
    norms = np.linalg.norm(observed, axis=1)
    nonzero = norms > 0
    relative = np.linalg.norm(residuals[nonzero], axis=1) / norms[nonzero]
    return {
        "count": observed.shape[0],
        "rmse_rgb": np.sqrt(np.mean(residuals * residuals, axis=0)).tolist(),
        "median_relative_l2": float(np.median(relative)) if relative.size else None,
    }


def calibrate(document, max_condition=DEFAULT_MAX_CONDITION):
    require_format(document, CALIBRATION_FORMAT)
    require_condition_limit(max_condition)
    meta = metadata(document)
    components = component_basis(document)
    source = require_string(document.get("projection_source"), "projection_source")
    samples = document.get("samples")
    if not isinstance(samples, list):
        raise InputError("samples must be an array")
    partitions = {"fit": [], "holdout": []}
    for index, sample in enumerate(samples):
        if not isinstance(sample, dict) or sample.get("split") not in ("fit", "holdout"):
            raise InputError(f"samples[{index}] must specify split fit or holdout")
        coordinates = numeric_array(sample.get("coordinates"), (len(components),), f"samples[{index}].coordinates")
        rgb = linear_rgb(sample.get("rgb"), meta["domain"], f"samples[{index}].rgb")
        partitions[sample["split"]].append((coordinates, rgb))
    if not partitions["fit"] or not partitions["holdout"]:
        raise InputError("At least one fit row and one independent holdout row are required")

    fit_coordinates, fit_rgb = (np.stack(rows) for rows in zip(*partitions["fit"]))
    holdout_coordinates, holdout_rgb = (np.stack(rows) for rows in zip(*partitions["holdout"]))
    design = characterize(fit_coordinates, max_condition, "Calibration design")
    matrix = np.linalg.lstsq(fit_coordinates, fit_rgb, rcond=None)[0].T
    response = characterize(matrix, max_condition, "Fitted RGB operator")
    return {
        "format": PROFILE_FORMAT,
        **meta,
        "components": components,
        "projection_source": source,
        "matrix": matrix.tolist(),
        "calibration": {
            "design": design,
            "operator": response,
            "fit": closure(fit_coordinates @ matrix.T - fit_rgb, fit_rgb),
            "holdout": closure(holdout_coordinates @ matrix.T - holdout_rgb, holdout_rgb),
        },
    }


def solve_observation(matrix, limits, component_ranges, observed, tolerance):
    weighted = matrix / tolerance[:, np.newaxis]
    target = observed / tolerance
    fit = lsq_linear(weighted, target, bounds=limits)
    if not fit.success:
        return {"status": "NUMERICAL_FAILURE"}
    predicted = matrix @ fit.x
    residual = predicted - observed
    closure_values = {"predicted_rgb": predicted.tolist(), "residual_rgb": residual.tolist()}
    inequality = np.vstack((weighted, -weighted))
    ceiling = np.concatenate((target + 1, 1 - target))
    ranges = []
    for index in range(matrix.shape[1]):
        objective = np.zeros(matrix.shape[1])
        objective[index] = 1
        lower = linprog(objective, A_ub=inequality, b_ub=ceiling, bounds=component_ranges, method="highs")
        upper = linprog(-objective, A_ub=inequality, b_ub=ceiling, bounds=component_ranges, method="highs")
        if lower.status == 2 or upper.status == 2:
            return {"status": "INCONSISTENT_RGB", **closure_values}
        if not lower.success or not upper.success:
            return {"status": "NUMERICAL_FAILURE", **closure_values}
        ranges.append([float(lower.fun), float(-upper.fun)])
    if np.max(np.abs(residual / tolerance)) > 1 + 1e-7:
        # The box is feasible, but the unconstrained residual minimum can miss a
        # per-channel tolerance. Omit the point instead of reporting it as feasible.
        return {"status": "BOUNDED_ONLY", **closure_values, "component_ranges": ranges}
    return {
        "status": "MODEL_CONDITIONAL_INFERENCE",
        **closure_values,
        "coefficients": fit.x.tolist(),
        "component_ranges": ranges,
    }


def unmix(profile, observations, max_condition=DEFAULT_MAX_CONDITION):
    require_format(profile, PROFILE_FORMAT)
    require_format(observations, RGB_FORMAT)
    require_condition_limit(max_condition)
    meta = metadata(profile)
    if metadata(observations) != meta:
        raise InputError("RGB observations must match the profile calibration_id, capture_config and domain", "PROFILE_MISMATCH")
    components = component_basis(profile)
    source = require_string(profile.get("projection_source"), "projection_source")
    matrix = numeric_array(profile.get("matrix"), (3, len(components)), "matrix")
    tolerance = numeric_array(observations.get("rgb_tolerance"), (3,), "rgb_tolerance")
    if np.any(tolerance <= 0):
        raise InputError("rgb_tolerance must provide three positive channel tolerances")
    weighted = matrix / tolerance[:, np.newaxis]
    if not np.all(np.isfinite(weighted)):
        raise InputError("Operator and tolerance exceed the supported numerical scale")
    diagnostics = characterize(weighted, max_condition, "Tolerance-scaled RGB operator")
    samples = observations.get("samples")
    if not isinstance(samples, list) or not samples:
        raise InputError("samples must be a nonempty array")
    ranges = [(component["lower"], component["upper"]) for component in components]
    limits = tuple(np.array([
        component[side] if component[side] is not None else infinite for component in components
    ]) for side, infinite in (("lower", -np.inf), ("upper", np.inf)))
    rows = []
    for index, sample in enumerate(samples):
        if not isinstance(sample, dict):
            raise InputError(f"samples[{index}] must be an object")
        rgb = linear_rgb(sample.get("rgb"), meta["domain"], f"samples[{index}].rgb")
        if not np.all(np.isfinite(rgb / tolerance)):
            raise InputError(f"samples[{index}].rgb exceeds the supported numerical scale")
        rows.append({"row": index, "observed_rgb": rgb.tolist(), **solve_observation(matrix, limits, ranges, rgb, tolerance)})
    return {
        "format": INVERSION_FORMAT,
        **meta,
        "projection_source": source,
        "input_provenance": "OBSERVED_RGB",
        "spectral_bands_observed": False,
        "components": [{**item, "provenance": "INFERRED_CHROMOPHORE" if item["kind"] == "chromophore"
                        else "INFERRED_BASIS_COEFFICIENT"} for item in components],
        "rgb_tolerance": tolerance.tolist(),
        "ranges_method": "FEASIBLE_BOX_CONDITIONAL_ON_FIXED_OPERATOR",
        "operator": diagnostics,
        "samples": rows,
    }


def load_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise InputError(f"Cannot read {path}: {exc}") from exc


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    calibration = commands.add_parser("calibrate", help="fit and report an effective RGB operator")
    calibration.add_argument("calibration", type=Path)
    inversion = commands.add_parser("unmix", help="invert supplied RGB readings on a declared basis")
    inversion.add_argument("profile", type=Path)
    inversion.add_argument("measurements", type=Path)
    for command in (calibration, inversion):
        command.add_argument("--max-condition", type=float, default=DEFAULT_MAX_CONDITION)
        command.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.operation == "calibrate":
            result = calibrate(load_json(args.calibration), args.max_condition)
        else:
            result = unmix(load_json(args.profile), load_json(args.measurements), args.max_condition)
        payload = json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2)
        if args.output is None:
            print(payload)
        else:
            args.output.write_text(payload + "\n", encoding="utf-8")
    except InputError as exc:
        print(json.dumps({"status": exc.status, "message": str(exc), "operator": exc.diagnostics},
                         ensure_ascii=False), file=sys.stderr)
        return 2
    except (OSError, ValueError, np.linalg.LinAlgError) as exc:
        print(json.dumps({"status": "NUMERICAL_OR_IO_FAILURE", "message": str(exc)},
                         ensure_ascii=False), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
