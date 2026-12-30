"""Re-cut a fixed-size YOLO26 ONNX export to another input size (multiples of 32). Weights are untouched; only the
constants that spell out the input size change.  fit_yolo.py in.onnx out.onnx WIDTH HEIGHT"""
import sys

import numpy as np
import onnx
from onnx import numpy_helper as nh


def fit(src: str, dst: str, w: int, h: int) -> None:
    assert w % 32 == 0 and h % 32 == 0
    m = onnx.load(src)
    g = m.graph
    size = [d.dim_value for d in g.input[0].type.tensor_type.shape.dim][2:]
    old_n = sum((size[0] // s) * (size[1] // s) for s in (8, 16, 32))
    oh, ow = size[0] // 32, size[1] // 32
    pts, strides = [], []
    for s in (8, 16, 32):
        gx, gy = np.meshgrid(np.arange(w // s) + 0.5, np.arange(h // s) + 0.5)
        pts.append(np.stack([gx.ravel(), gy.ravel()]))
        strides.append(np.full(gx.size, s))
    pts, strides = np.concatenate(pts, 1).astype(np.float32), np.concatenate(strides).astype(np.float32)
    cells = {(size[0] // s) * (size[1] // s): (w // s) * (h // s) for s in (8, 16, 32)}
    seen = 0

    def swap(a: np.ndarray):
        if a.dtype.kind == "f" and a.shape == (1, 2, old_n):
            return pts[None]
        if a.dtype.kind == "f" and a.shape == (1, old_n):
            return strides[None]
        if a.dtype == np.int64 and a.shape == (4,) and a[0] in (1, -1):
            if a[3] == oh * ow:
                return np.array([*a[:3], (w // 32) * (h // 32)], np.int64)
            if tuple(a[2:]) == (oh, ow):
                return np.array([*a[:2], h // 32, w // 32], np.int64)
        if a.dtype == np.int64 and a.shape == (3,) and a[2] in cells:
            return np.array([a[0], a[1], cells[a[2]]], np.int64)
        return None

    for i in g.initializer:
        new = swap(nh.to_array(i))
        if new is not None:
            i.CopyFrom(nh.from_array(new, i.name)); seen += 1
    for n in g.node:
        if n.op_type == "Constant" and n.attribute[0].name == "value":
            new = swap(nh.to_array(n.attribute[0].t))
            if new is not None:
                n.attribute[0].t.CopyFrom(nh.from_array(new)); seen += 1
    if seen < 4:
        raise ValueError(f"Not the expected YOLO26 export: only {seen} size constants found.")
    dims = g.input[0].type.tensor_type.shape.dim
    dims[2].dim_value, dims[3].dim_value = h, w
    for o in g.output:
        for d in o.type.tensor_type.shape.dim:
            if d.dim_value == old_n:
                d.dim_value = pts.shape[1]
    del g.value_info[:]
    onnx.checker.check_model(m)
    onnx.save(m, dst)


if __name__ == "__main__":
    fit(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]))
