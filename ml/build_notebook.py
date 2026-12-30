"""Writes ml/notebooks/roadscope_train_rfdetr.ipynb (edit here, not in the notebook)."""
import json
from pathlib import Path
C = []
md = lambda s: C.append(("markdown", s.strip("\n")))
code = lambda s: C.append(("code", s.strip("\n")))

md('''
# RoadScope: train our own pothole detector (RF-DETR Small, Apache-2.0)

**Data:** Road Surface Irregularities (Zenodo 18789662, CC BY 4.0, 18,542 images labelled pothole / manhole / speed bump). It includes
about 5,100 of the South African dashcam frames by Nienaber et al. (Western Cape roads). RDD2022 is not used.

**Rules this notebook enforces**
* South African frames are cut into separate stretches of road (a gap of more than 150 frame numbers). Whole stretches are locked away as the
  **South African test** before training. Other footage is split by whole video.
* The confidence threshold is chosen on **validation** only.
* Our model and the app's current preview model are scored on the **same** locked frames, through the same ONNX route the app uses.
* Every score carries the number of potholes and a 95% interval, resampled by stretch of road, not by single frames.
* The app swaps only if our model is clearly better on the South African test.

**Limit:** the training and test stretches come from the same camera and vehicle, which favours our model. A different phone or car may do worse.
''')
code('''
SMOKE = True      # True: a few hundred images and one epoch, to prove every step works. False: the real run.
EPOCHS = 1 if SMOKE else 24
MAX_TRAIN_HOURS = 0.5 if SMOKE else 8.0   # stop in time to still score and export inside Kaggle's 12-hour limit
RESOLUTION, SEED = 512, 42
WORK, OUT = "/tmp/roadscope", "/kaggle/working"
''')
code('''
!pip -q install "rfdetr[train,onnx,augment]==1.14.2" 2>&1 | tail -3
import os, re, json, glob, random, hashlib, time, shutil, subprocess, sys, zipfile
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import cv2, numpy as np, torch
os.makedirs(WORK, exist_ok=True); os.makedirs(OUT, exist_ok=True)
print("GPUs:", [torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())]); T0 = time.time()
assert torch.cuda.is_available(), "Turn on a GPU accelerator"
print(shutil.disk_usage("/tmp"))
''')
md("## 1. Data and splits")
code('''
ZIP = f"{WORK}/rsi.zip"
if not os.path.exists(ZIP) or os.path.getsize(ZIP) != 13206044544:
    subprocess.run(["wget", "-q", "-c", "--tries=20", "-O", ZIP, "https://zenodo.org/records/18789662/files/Road-surface-irregularities-dataset.zip?download=1"], check=True)
print("downloaded", os.path.getsize(ZIP), "bytes in", round((time.time() - T0) / 60, 1), "min")
z = zipfile.ZipFile(ZIP)
CLASSES = ["pothole", "manhole", "speedbump"]
items = {}
for n in z.namelist():
    if n.endswith(".jpg"):
        name = Path(n).name
        base = re.sub(r"\\.rf\\..*", "", name)                      # the same frame exported twice shares its base name
        m = re.match(r"G(\\d+)_JPG", base)
        items[n] = dict(zip=n, base=base, sa=int(m.group(1)) if m else None)
seen, rows = set(), []
for n in sorted(items):
    r = items[n]
    if r["base"] in seen: continue
    seen.add(r["base"])
    lab = n.replace("/images/", "/labels/")[:-4] + ".txt"
    r["yolo"] = [[float(v) for v in l.split()] for l in z.read(lab).decode().splitlines() if l.strip()]
    rows.append(r)

# South African stretches: a new one starts where frame numbers jump by more than 150
nums, block, prev = sorted({r["sa"] for r in rows if r["sa"] is not None}), {}, None
b = -1
for k in nums:
    if prev is None or k - prev > 150: b += 1
    block[k] = b; prev = k
for r in rows:
    r["group"] = f"sa-{block[r['sa']]:03d}" if r["sa"] is not None else "v-" + re.sub(r"[_-]\\d+(_blurred)?_?(jpg|png)?(\\.jpg)?$", "", r["base"])
pot = lambda r: sum(int(y[0]) == 0 for y in r["yolo"])
order = lambda gs: sorted(gs, key=lambda g: hashlib.sha256(f"{SEED}-{g}".encode()).hexdigest())   # fixed, never re-drawn
weight = defaultdict(int)
for r in rows: weight[r["group"]] += pot(r)
split = {}
sa = order({r["group"] for r in rows if r["sa"] is not None}); total = sum(weight[g] for g in sa); acc = 0
for g in sa:   # about 20% of South African potholes to the locked test, 10% to validation; no single stretch may dominate either
    share = weight[g] / total
    if acc < .20 and share < .12: split[g] = "locked_test"
    elif acc < .30 and share < .12: split[g] = "valid"
    else: split[g] = "train"; continue
    acc += share
other = order({r["group"] for r in rows if r["sa"] is None}); n_other = sum(r["sa"] is None for r in rows); size = defaultdict(int); acc = 0
for r in rows: size[r["group"]] += 1
for g in other:
    if acc < .10 and size[g] / n_other < .08: split[g] = "valid"; acc += size[g] / n_other
    else: split[g] = "train"
for r in rows: r["split"] = split[r["group"]]
summary = defaultdict(lambda: [0, 0, 0])
for r in rows:
    s = summary[(r["split"], "South Africa" if r["sa"] is not None else "other")]; s[0] += 1; s[1] += pot(r); s[2] += (pot(r) > 0)
for k, v in sorted(summary.items()): print(k, "images", v[0], "potholes", v[1], "images with potholes", v[2])
gs = lambda s: {r["group"] for r in rows if r["split"] == s}
assert not gs("locked_test") & (gs("train") | gs("valid")) and not gs("train") & gs("valid")
near = lambda a, bs: bs and min(abs(a - x) for x in bs) <= 150
test_n = [r["sa"] for r in rows if r["split"] == "locked_test"]
assert not any(near(r["sa"], test_n) for r in rows if r["sa"] is not None and r["split"] != "locked_test"), "a training frame is too close to a test frame"
json.dump(split, open(f"{OUT}/split.json", "w"), indent=0)
if SMOKE:
    keep = []
    for s, n in (("train", 300), ("valid", 60), ("locked_test", 60)):
        c = [r for r in rows if r["split"] == s]; random.Random(SEED).shuffle(c); c.sort(key=lambda r: pot(r) == 0); keep += c[:n]
    rows = keep
''')
code('''
def prep(job):
    path, i, folder, yolo = job
    global _z
    try: _z
    except NameError: _z = zipfile.ZipFile(ZIP)
    im = cv2.imdecode(np.frombuffer(_z.read(path), np.uint8), cv2.IMREAD_COLOR)
    s = min(1.0, 1024 / max(im.shape[:2]))
    if s < 1: im = cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    h, w = im.shape[:2]; f = f"{i:06d}.jpg"
    cv2.imwrite(f"{folder}/{f}", im, [cv2.IMWRITE_JPEG_QUALITY, 92])
    boxes = []
    for y in yolo:
        c = y[1:]
        if len(c) == 4: x0, y0, x1, y1 = c[0] - c[2] / 2, c[1] - c[3] / 2, c[0] + c[2] / 2, c[1] + c[3] / 2
        else: x0, y0, x1, y1 = min(c[0::2]), min(c[1::2]), max(c[0::2]), max(c[1::2])   # polygon label
        x0, y0, x1, y1 = max(0, x0) * w, max(0, y0) * h, min(1, x1) * w, min(1, y1) * h
        if x1 - x0 >= 2 and y1 - y0 >= 2: boxes.append([int(y[0]), x0, y0, x1 - x0, y1 - y0])
    return f, w, h, boxes
for s, name in (("train", "coco/train"), ("valid", "coco/valid"), ("locked_test", "locked_test")):
    sub = [r for r in rows if r["split"] == s]; folder = f"{WORK}/{name}"; os.makedirs(folder, exist_ok=True)
    out = {"images": [], "annotations": [], "categories": [{"id": i, "name": c, "supercategory": "road"} for i, c in enumerate(CLASSES)]}
    with ProcessPoolExecutor(os.cpu_count()) as ex:
        for i, (r, (f, w, h, boxes)) in enumerate(zip(sub, ex.map(prep, [(r["zip"], i, folder, r["yolo"]) for i, r in enumerate(sub)], chunksize=32))):
            out["images"].append({"id": i, "file_name": f, "width": w, "height": h, "group": r["group"]})
            for c, x, y, bw, bh in boxes:
                out["annotations"].append({"id": len(out["annotations"]), "image_id": i, "category_id": c, "bbox": [x, y, bw, bh], "area": bw * bh, "iscrowd": 0})
    json.dump(out, open(f"{folder}/_annotations.coco.json", "w")); print(name, len(out["images"]), "images", len(out["annotations"]), "boxes")
if not os.path.exists(f"{WORK}/coco/test"): shutil.copytree(f"{WORK}/coco/valid", f"{WORK}/coco/test")   # the library wants a test folder: validation again, never the locked test
z.close(); os.remove(ZIP); print(round((time.time() - T0) / 60, 1), "min so far")
''')
md("## 2. Train")
code('''
open(f"{WORK}/train.py", "w").write(f"""
import sys
from rfdetr import RFDETRSmall
gpus = int(sys.argv[1])
AUG = {{"HorizontalFlip": {{"p": 0.5}}, "RandomBrightnessContrast": {{"brightness_limit": 0.3, "contrast_limit": 0.3, "p": 0.6}},
       "HueSaturationValue": {{"p": 0.3}}, "Rotate": {{"limit": 7, "p": 0.3}}, "MotionBlur": {{"blur_limit": 7, "p": 0.15}},
       "GaussNoise": {{"std_range": (0.01, 0.05), "p": 0.15}}}}
model = RFDETRSmall(resolution={RESOLUTION})
model.train(dataset_dir="{WORK}/coco", output_dir="{WORK}/out", epochs={EPOCHS}, batch_size=8, grad_accum_steps=2 // gpus, lr=1e-4,
            warmup_epochs={0 if SMOKE else 1}, lr_scheduler="cosine", aug_config=AUG, num_workers=2, checkpoint_interval=5, early_stopping=True,
            early_stopping_patience=7, seed={SEED}, devices=gpus, strategy="ddp" if gpus > 1 else "auto", tensorboard=False, log_per_class_metrics=True)
""")
def train(gpus):
    t = time.time(); p = subprocess.Popen([sys.executable, f"{WORK}/train.py", str(gpus)], stdout=open(f"{OUT}/train.log", "a"), stderr=subprocess.STDOUT, start_new_session=True)
    try: rc = p.wait(timeout=MAX_TRAIN_HOURS * 3600)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, 15); time.sleep(20); rc = "time limit"
    print("training with", gpus, "GPU(s):", rc, round((time.time() - t) / 60, 1), "min"); return rc
def best_ckpt():
    for n in ("checkpoint_best_total.pth", "checkpoint_best_ema.pth", "checkpoint_best_regular.pth"):
        if os.path.exists(f"{WORK}/out/{n}"): return f"{WORK}/out/{n}"
rc = train(torch.cuda.device_count())
if best_ckpt() is None and torch.cuda.device_count() > 1:
    print("falling back to one GPU"); rc = train(1)
print(open(f"{OUT}/train.log").read()[-3000:])
CK = best_ckpt(); assert CK, "training produced no checkpoint"
shutil.copy(CK, f"{OUT}/roadscope_rfdetr_small.pth")
for f in glob.glob(f"{WORK}/out/metrics*") + glob.glob(f"{WORK}/out/*.txt") + glob.glob(f"{WORK}/out/*.json"): shutil.copy(f, OUT)
''')
md("## 3. Export the way the app loads it")
code('''
from rfdetr import RFDETRSmall
m = RFDETRSmall(pretrain_weights=CK, resolution=RESOLUTION, num_classes=len(CLASSES))
p = m.export(output_dir=f"{WORK}/onnx", format="onnx", shape=(RESOLUTION, RESOLUTION), verbose=False)
p = p if p and str(p).endswith(".onnx") else glob.glob(f"{WORK}/onnx/**/*.onnx", recursive=True)[0]
shutil.copy(p, f"{OUT}/model.onnx"); del m; torch.cuda.empty_cache()
import onnxruntime as ort
from huggingface_hub import hf_hub_download
S = lambda f: ort.InferenceSession(f, providers=["CPUExecutionProvider"])
ours = S(f"{OUT}/model.onnx"); prev = S(hf_hub_download("infra-intelligence/pothole-rfdetr-nano", "pothole_rfdetr_nano_v4_r1.onnx"))
print([(o.name, o.shape) for o in ours.get_outputs()])
MEAN, STD = np.array([.485, .456, .406], np.float32), np.array([.229, .224, .225], np.float32)
def infer_ours(im):
    h, w = im.shape[:2]; x = (cv2.cvtColor(cv2.resize(im, (RESOLUTION, RESOLUTION)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255 - MEAN) / STD
    bx, lg = ours.run(None, {ours.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[:2]
    sc = 1 / (1 + np.exp(-lg[0])); c = bx[0]
    return np.stack([(c[:, 0] - c[:, 2] / 2) * w, (c[:, 1] - c[:, 3] / 2) * h, (c[:, 0] + c[:, 2] / 2) * w, (c[:, 1] + c[:, 3] / 2) * h], 1), sc
def infer_prev(im):
    h, w = im.shape[:2]; x = cv2.cvtColor(cv2.resize(im, (384, 384)), cv2.COLOR_BGR2RGB).astype(np.float32)
    d = prev.run(None, {prev.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[0][0]
    return d[:, :4] * np.array([w, h, w, h]), d[:, 4:5]
''')
md("## 4. Score both models on the same frames")
code('''
def collect(folder, infer):
    d = json.load(open(f"{folder}/_annotations.coco.json")); gt = defaultdict(list)
    for a in d["annotations"]:
        if a["category_id"] == 0: x, y, w, h = a["bbox"]; gt[a["image_id"]].append([x, y, x + w, y + h])
    return [(im["group"], *infer(cv2.imread(f"{folder}/{im['file_name']}")), np.array(gt[im["id"]]).reshape(-1, 4)) for im in d["images"]]
def match(data, col=0, floor=.05):
    out = []   # per image: group, [(score, hit)], number of real potholes
    for g, b, s, t in data:
        sc = s[:, col]; k = np.where(sc >= floor)[0]; k = k[np.argsort(-sc[k])]; used = set(); r = []
        for i in k:
            best, bi = .5, None
            for j, q in enumerate(t):
                if j in used: continue
                iw = min(b[i][2], q[2]) - max(b[i][0], q[0]); ih = min(b[i][3], q[3]) - max(b[i][1], q[1])
                if iw <= 0 or ih <= 0: continue
                v = iw * ih / ((b[i][2] - b[i][0]) * (b[i][3] - b[i][1]) + (q[2] - q[0]) * (q[3] - q[1]) - iw * ih)
                if v >= best: best, bi = v, j
            if bi is not None: used.add(bi)
            r.append((float(sc[i]), bi is not None))
        out.append((g, r, len(t)))
    return out
def ap50(m):
    d = sorted((x for _, r, _ in m for x in r), key=lambda x: -x[0]); n = sum(k for *_, k in m)
    if not n or not d: return 0.0
    tp = np.cumsum([h for _, h in d]); rec = tp / n; pre = tp / np.arange(1, len(d) + 1); pre = np.maximum.accumulate(pre[::-1])[::-1]
    return float(np.sum(np.diff(np.concatenate([[0], rec])) * pre))
def at(m, t):
    d = [h for _, r, _ in m for s, h in r if s >= t]; n = sum(k for *_, k in m); tp = sum(d)
    empty = [r for _, r, k in m if k == 0]
    return dict(precision=round(tp / max(1, len(d)), 3), recall=round(tp / max(1, n), 3), false_alarm_images=round(np.mean([any(s >= t for s, _ in r) for r in empty]), 3) if empty else None)
def best_threshold(m):
    f = lambda t: (lambda a: 2 * a["precision"] * a["recall"] / max(1e-9, a["precision"] + a["recall"]))(at(m, t))
    return round(float(max(np.arange(.1, .9, .05), key=f)), 2)
def boot(ms, fn, n=400):
    by = [defaultdict(list) for _ in ms]
    for k, m in enumerate(ms):
        for x in m: by[k][x[0]].append(x)
    gs = sorted(by[0]); rng = np.random.default_rng(SEED); v = []
    for _ in range(n):
        pick = rng.choice(len(gs), len(gs)); v.append(fn(*[[x for i in pick for x in b[gs[i]]] for b in by]))
    return [round(float(q), 3) for q in np.percentile(v, [2.5, 97.5])]
vo, vp = collect(f"{WORK}/coco/valid", infer_ours), collect(f"{WORK}/coco/valid", infer_prev)
cols = [round(ap50(match(vo, c)), 3) for c in range(vo[0][2].shape[1])]; POT = int(np.argmax(cols)); print("AP50 against pothole labels, per output column:", cols, "-> pothole column", POT)
mo, mp = match(vo, POT), match(vp); to, tp_ = best_threshold(mo), best_threshold(mp)
res = {"smoke": SMOKE, "pothole_column": POT, "validation": {"images": len(mo), "potholes": sum(k for *_, k in mo), "ours": dict(ap50=round(ap50(mo), 3), threshold=to, **at(mo, to)),
       "preview": dict(ap50=round(ap50(mp), 3), threshold=tp_, **at(mp, tp_))}}
lo, lp = match(collect(f"{WORK}/locked_test", infer_ours), POT), match(collect(f"{WORK}/locked_test", infer_prev))
diff = boot([lo, lp], lambda a, b: ap50(a) - ap50(b))
res["south_african_locked_test"] = {"images": len(lo), "potholes": sum(k for *_, k in lo), "stretches": len({g for g, *_ in lo}),
    "ours": dict(ap50=round(ap50(lo), 3), ap50_ci95=boot([lo], ap50), threshold=to, **at(lo, to)),
    "preview_at_its_best_validation_threshold": dict(ap50=round(ap50(lp), 3), ap50_ci95=boot([lp], ap50), threshold=tp_, **at(lp, tp_)),
    "preview_at_published_threshold": dict(threshold=.45, **at(lp, .45)), "ap50_difference_ci95": diff}
res["ours_clearly_better"] = bool(diff[0] > 0) and not SMOKE
json.dump(res, open(f"{OUT}/evaluation.json", "w"), indent=1); print(json.dumps(res, indent=1))
''')
code('''
# Pictures from the locked test: green = real pothole, purple = our detection
d = json.load(open(f"{WORK}/locked_test/_annotations.coco.json")); os.makedirs(f"{OUT}/examples", exist_ok=True); gt = defaultdict(list)
for a in d["annotations"]:
    if a["category_id"] == 0: gt[a["image_id"]].append(a["bbox"])
kinds = defaultdict(list)
for im, (_, r, n) in zip(d["images"], lo):
    hit = sum(h for s, h in r if s >= to); fp = sum(not h for s, h in r if s >= to)
    if n and hit == n and not fp: kinds["correct"].append(im)
    if n > hit: kinds["missed"].append(im)
    if fp: kinds["false_alarm"].append(im)
for k, l in kinds.items():
    random.Random(SEED).shuffle(l)
    for im in l[:10]:
        g = cv2.imread(f"{WORK}/locked_test/{im['file_name']}"); b, s = infer_ours(g)
        for x, y, w, h in gt[im["id"]]: cv2.rectangle(g, (int(x), int(y)), (int(x + w), int(y + h)), (80, 220, 80), 2)
        for q, v in zip(b, s[:, POT]):
            if v >= to: cv2.rectangle(g, (int(q[0]), int(q[1])), (int(q[2]), int(q[3])), (255, 120, 180), 2); cv2.putText(g, f"{v:.2f}", (int(q[0]), int(q[1]) - 4), 0, .5, (255, 120, 180), 1)
        cv2.imwrite(f"{OUT}/examples/{k}_{im['id']:05d}.jpg", g)
print({k: len(v) for k, v in kinds.items()}, "| total", round((time.time() - T0) / 3600, 2), "h"); print(sorted(os.listdir(OUT)))
''')
nb = {"cells": [{"cell_type": k, "metadata": {}, "source": s, **({"execution_count": None, "outputs": []} if k == "code" else {})} for k, s in C],
      "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"}, "language_info": {"name": "python"}}, "nbformat": 4, "nbformat_minor": 5}
for i, c in enumerate(nb["cells"]): c["id"] = f"c{i}"
Path(__file__).with_name("notebooks").joinpath("roadscope_train_rfdetr.ipynb").write_text(json.dumps(nb, indent=1, ensure_ascii=False))
import ast
for k, s in C:
    if k == "code": ast.parse("\n".join(l for l in s.splitlines() if not l.startswith("!")))
print("notebook written,", len(C), "cells")
