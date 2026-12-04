import copy
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path

import numpy as np

from training.saf.spectral import InputError, calibrate, main, unmix


META = {"calibration_id": "test-profile", "capture_config": "test-setup", "domain": "linear_rgb"}
MATRIX = [[1.0, 0.1], [0.2, 1.0], [0.4, 0.5]]
COMPONENTS = [
    {"name": "first", "source": "test only", "kind": "chromophore", "lower": 0, "upper": 1},
    {"name": "second", "source": "test only", "lower": 0, "upper": 1},
]


def profile():
    return {
        "format": "bio-spectral-profile@1", **META, "matrix": copy.deepcopy(MATRIX),
        "components": copy.deepcopy(COMPONENTS), "projection_source": "test only",
    }


def measurements(rgb, tolerance=(0.01, 0.01, 0.01)):
    return {"format": "bio-spectral-rgb@1", **META, "rgb_tolerance": tolerance, "samples": [{"rgb": rgb}]}


def calibration():
    points = [([1, 0], "fit"), ([0, 1], "fit"), ([0.3, 0.5], "fit"), ([0.2, 0.7], "holdout")]
    return {
        "format": "bio-spectral-calibration@1", **META, "components": copy.deepcopy(COMPONENTS),
        "projection_source": "test only", "samples": [
            {"coordinates": coordinates, "rgb": (np.array(MATRIX) @ coordinates).tolist(), "split": split}
            for coordinates, split in points
        ],
    }


class SpectralTests(unittest.TestCase):
    def test_identifiable_inversion_and_ambiguity(self):
        truth = [0.2, 0.6]
        rgb = np.array(MATRIX) @ truth
        result = unmix(profile(), measurements(rgb.tolist()))
        sample = result["samples"][0]
        self.assertEqual(sample["status"], "MODEL_CONDITIONAL_INFERENCE")
        np.testing.assert_allclose(sample["coefficients"], truth)
        self.assertFalse(result["spectral_bands_observed"])
        self.assertEqual(result["components"][0]["provenance"], "INFERRED_CHROMOPHORE")
        for value, (lower, upper) in zip(truth, sample["component_ranges"]):
            self.assertLess(lower, value)
            self.assertGreater(upper, value)
        broader = unmix(profile(), measurements(rgb.tolist(), (0.1, 0.1, 0.1)))["samples"][0]
        self.assertLess(broader["component_ranges"][0][0], sample["component_ranges"][0][0])

    def test_inconsistent_color_has_no_coefficients(self):
        result = unmix(profile(), measurements([0.2, 0.1, 1.0]))["samples"][0]
        self.assertEqual(result["status"], "INCONSISTENT_RGB")
        self.assertNotIn("coefficients", result)
        self.assertNotIn("component_ranges", result)

    def test_refuses_rank_deficiency_excess_components_and_bad_condition(self):
        deficient = profile()
        deficient["matrix"] = [[1, 2], [2, 4], [3, 6]]
        bounded = profile()
        bounded["matrix"] = [[1, 1], [1, 1.000001], [0, 0]]
        excessive = profile()
        excessive["components"] += [
            {"name": "third", "source": "test", "lower": 0, "upper": 1},
            {"name": "fourth", "source": "test", "lower": 0, "upper": 1},
        ]
        excessive["matrix"] = [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 1, 1]]
        for case in (deficient, bounded, excessive):
            with self.subTest(case=case["matrix"]):
                with self.assertRaises(InputError) as caught:
                    unmix(case, measurements([0, 0, 0]))
                self.assertEqual(caught.exception.status, "UNIDENTIFIABLE")
                self.assertIsNotNone(caught.exception.diagnostics)

    def test_checks_domain_configuration_and_bounds(self):
        readings = measurements([0.1, 0.25, 0.25])
        readings["capture_config"] = "another setup"
        with self.assertRaises(InputError) as caught:
            unmix(profile(), readings)
        self.assertEqual(caught.exception.status, "PROFILE_MISMATCH")
        with self.assertRaises(InputError):
            unmix(profile(), measurements([-0.1, 0.2, 0.2]))
        with self.assertRaises(InputError):
            unmix(profile(), measurements([0.1, 0.2, 0.2], (0.0, 0.01, 0.01)))
        signed_profile = profile()
        signed_profile["domain"] = "linear_rgb_delta"
        signed_profile["components"][0]["lower"] = None
        signed_readings = measurements((np.array(MATRIX) @ [-0.2, 0.1]).tolist())
        signed_readings["domain"] = "linear_rgb_delta"
        result = unmix(signed_profile, signed_readings)
        np.testing.assert_allclose(result["samples"][0]["coefficients"], [-0.2, 0.1])

    def test_calibration_preserves_holdout_error_and_refuses_bad_design(self):
        source = calibration()
        source["samples"][-1]["rgb"][2] += 0.05
        result = calibrate(source)
        np.testing.assert_allclose(result["matrix"], MATRIX)
        self.assertEqual(result["calibration"]["holdout"]["count"], 1)
        self.assertAlmostEqual(result["calibration"]["holdout"]["rmse_rgb"][2], 0.05)
        for item in source["samples"][:-1]:
            item["coordinates"] = [0.5, 0.5]
        with self.assertRaises(InputError) as caught:
            calibrate(source)
        self.assertEqual(caught.exception.status, "UNIDENTIFIABLE")

    def test_runs_both_cli_commands_and_reports_nonidentifiability(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "calibration.json"
            profile_path = root / "profile.json"
            readings = root / "readings.json"
            result = root / "result.json"
            source.write_text(json.dumps(calibration()), encoding="utf-8")
            readings.write_text(json.dumps(measurements([0.3, 0.4, 0.27])), encoding="utf-8")
            self.assertEqual(main(["calibrate", str(source), "--output", str(profile_path)]), 0)
            self.assertEqual(main(["unmix", str(profile_path), str(readings), "--output", str(result)]), 0)
            self.assertEqual(json.loads(result.read_text(encoding="utf-8"))["format"], "bio-spectral-inversion@1")
            bad = profile()
            bad["matrix"] = [[1, 1], [1, 1], [1, 1]]
            profile_path.write_text(json.dumps(bad), encoding="utf-8")
            stderr = io.StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(main(["unmix", str(profile_path), str(readings)]), 2)
            self.assertEqual(json.loads(stderr.getvalue())["status"], "UNIDENTIFIABLE")


if __name__ == "__main__":
    unittest.main()
