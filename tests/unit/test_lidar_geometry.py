"""Geometry checks with generated shapes of known depth and volume. Test-only data: never reachable from the app."""
import math

import numpy as np
import pytest

from roadscope.lidar.surface import MeasureError, find_depressions, measure, noise_estimate


def road(n_per_m2=2500, size=4.0, crossfall=0.02, camber=0.01, noise_mm=0.0, seed=0):
    rng = np.random.default_rng(seed)
    n = int(n_per_m2 * size * size)
    x = rng.uniform(-size / 2, size / 2, n)
    y = rng.uniform(-size / 2, size / 2, n)
    z = 100.0 + crossfall * x + 0.005 * y - camber * x * x  # tilted, cambered road
    return x, y, z + rng.normal(0, noise_mm / 1000, n)


def with_bowl(x, y, z, depth_mm, radius_m, cx=0.1, cy=-0.05, shape="paraboloid"):
    r = np.hypot(x - cx, y - cy)
    d = depth_mm / 1000
    if shape == "paraboloid":
        drop = np.where(r < radius_m, d * (1 - (r / radius_m) ** 2), 0)
        vol = math.pi * radius_m ** 2 * d / 2
    else:  # flat-bottomed cylinder
        drop = np.where(r < radius_m, d, 0)
        vol = math.pi * radius_m ** 2 * d
    return np.column_stack([x, y, z - drop]), vol * 1000, math.pi * radius_m ** 2


@pytest.mark.parametrize("depth_mm,radius_m,shape", [(20, 0.25, "paraboloid"), (50, 0.35, "paraboloid"), (80, 0.45, "paraboloid"),
                                                     (40, 0.3, "cylinder"), (80, 0.4, "cylinder")])
def test_known_shapes_noiseless(depth_mm, radius_m, shape):
    pts, vol_l, area = with_bowl(*road(), depth_mm, radius_m, shape=shape)
    m = measure(pts, (0.1, -0.05))
    assert m.max_depth_mm == pytest.approx(depth_mm, abs=max(2.0, 0.05 * depth_mm))
    # a paraboloid's last ~2 mm of rim is indistinguishable from the road, so its outline is slightly inside the disc
    edge = (1 - 2 / depth_mm) if shape == "paraboloid" else 1.0
    assert m.area_m2 == pytest.approx(area * edge, rel=0.15)
    assert m.volume_l == pytest.approx(vol_l, rel=0.12)
    assert m.length_m == pytest.approx(2 * radius_m * math.sqrt(edge), rel=0.15)
    assert m.width_m == pytest.approx(2 * radius_m * math.sqrt(edge), rel=0.15)
    deepest = max(p["depth_mm"] for p in m.profile)
    assert deepest == pytest.approx(depth_mm, abs=max(3.0, 0.08 * depth_mm))


@pytest.mark.parametrize("noise_mm", [3.0, 5.0])
def test_noise(noise_mm):
    pts, vol_l, _ = with_bowl(*road(noise_mm=noise_mm, seed=1), 60, 0.35, shape="cylinder")
    m = measure(pts, (0.1, -0.05))
    # the 99th percentile of noisy points sits a little above the true depth: bounded by ~2.5 sigma
    assert 60 - 3 <= m.max_depth_mm <= 60 + 2.6 * noise_mm + 2
    assert m.volume_l == pytest.approx(vol_l, rel=0.15)
    assert m.sigma_mm == pytest.approx(noise_mm, rel=0.35)


def test_shallow_below_threshold_is_refused():
    pts, _, _ = with_bowl(*road(noise_mm=2), 5, 0.3, shape="cylinder")
    with pytest.raises(MeasureError):
        measure(pts, (0.1, -0.05))


def test_sparse_cloud_is_refused():
    pts, _, _ = with_bowl(*road(n_per_m2=8), 60, 0.3)
    with pytest.raises(MeasureError):
        measure(pts, (0.1, -0.05))


def test_find_depressions_locates_both():
    x, y, z = road(n_per_m2=1500, size=6, noise_mm=2, seed=3)
    pts, _, _ = with_bowl(x, y, z, 50, 0.3, cx=-1.5, cy=1.0, shape="cylinder")
    pts, _, _ = with_bowl(pts[:, 0], pts[:, 1], pts[:, 2], 40, 0.25, cx=1.6, cy=-1.2, shape="paraboloid")
    found = find_depressions(pts)
    assert len(found) == 2
    centres = sorted((round(f[0]), round(f[1])) for f in found)
    assert centres == [(-2, 1), (2, -1)] or centres == [(-1, 1), (2, -1)]


def test_noise_estimate():
    x, y, z = road(n_per_m2=800, size=5, noise_mm=4, seed=4)
    assert noise_estimate(np.column_stack([x, y, z])) == pytest.approx(4, rel=0.25)
