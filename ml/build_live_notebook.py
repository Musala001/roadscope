"""Writes ml/kaggle-live/roadscope_train_live.ipynb: our own small, fast detector (edit here, not in the notebook).

The data, the split and the scoring functions are the cells of the first notebook (build_notebook.py), taken as they are,
so the locked South African test is the same 1,835 images.   python ml/build_live_notebook.py [--smoke]
"""
import ast
import json
import sys
from pathlib import Path

ML = Path(__file__).parent
SMOKE = "--smoke" in sys.argv
old = ["".join(c["source"]) for c in json.loads((ML / "notebooks" / "roadscope_train_rfdetr.ipynb").read_text())["cells"]]
pick = lambda start: next(s for s in old if s.lstrip().startswith(start))
DATA, PREP, SCORE = pick("ZIP = "), pick("def prep(job)"), pick("def collect(folder, infer)").split("vo, vp = collect")[0]
C = []
md = lambda s: C.append(("markdown", s.strip("\n")))
code = lambda s: C.append(("code", s.strip("\n")))

md('''
# RoadScope live: our own small, fast pothole detector (D-FINE nano, Apache-2.0)

It should replace the AGPL-3.0 network that follows the video now. Same data and same locked South African test as our larger model.

* Starts from `ustc-community/dfine-nano-coco` (Apache-2.0). Data: Zenodo 18789662 (CC BY 4.0).
* Trained on wide, upright and square pictures, because the app cuts the network to the shape of the video.
* The checkpoint and the threshold are chosen on **validation** only. The locked test is scored once, at the end.
* Compared on the same frames with the network it would replace and with our larger model.
''')
code(f'''
SMOKE = {SMOKE}
EPOCHS = 1 if SMOKE else 48
CALM = 0 if SMOKE else 8            # last epochs without the strong changes to the pictures
MAX_TRAIN_HOURS = 0.3 if SMOKE else 7.0   # leaves time to score and export inside Kaggle's 12-hour limit
SEED, BATCH, LR = 42, 32, 2e-4
BASE, REV = "ustc-community/dfine-nano-coco", "066438d3d8f0da137a37b38fdf3368fd4afceced"
SHAPES = [(320, 576), (576, 320), (384, 512), (448, 448)]   # height, width; about the same number of pixels
WORK, OUT = "/tmp/roadscope", "/kaggle/working"
''')
code('''
!pip -q install "transformers==5.27.1" onnx onnxruntime 2>&1 | tail -3
import os, re, json, glob, random, hashlib, time, shutil, subprocess, sys, zipfile, math, copy
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import cv2, numpy as np, torch
os.makedirs(WORK, exist_ok=True); os.makedirs(OUT, exist_ok=True)
print("GPUs:", [torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())]); T0 = time.time()
assert torch.cuda.is_available(), "Turn on a GPU accelerator"
''')
md("## 1. Data and splits (unchanged)")
code(DATA)
code(PREP)
md("## 2. Train")
code(SCORE)
code('''
from torch.utils.data import Dataset, DataLoader
from transformers import DFineForObjectDetection
DEV = "cuda" if torch.cuda.is_available() else "cpu"
cv2.setNumThreads(0)

def augment(im, b, c, shape, rng, strong):
    """A window with the proportions of the network input, mirrored, with other light and some blur. Boxes: x0 y0 x1 y1 pixels."""
    h, w = im.shape[:2]; H, W = shape; fit = min(w / W, h / H)
    s = fit * (rng.uniform(.45, 1) if strong and rng.random() < .6 else 1)
    cw, ch = W * s, H * s
    if strong and len(b) and rng.random() < .7:      # most windows look at a labelled object
        x0, y0, x1, y1 = b[rng.integers(len(b))]; cx, cy = (x0 + x1) / 2 + rng.uniform(-.35, .35) * cw, (y0 + y1) / 2 + rng.uniform(-.35, .35) * ch
    else: cx, cy = rng.uniform(cw / 2, w - cw / 2 + 1e-6), rng.uniform(ch / 2, h - ch / 2 + 1e-6)
    ox, oy = min(max(cx - cw / 2, 0), max(w - cw, 0)), min(max(cy - ch / 2, 0), max(h - ch, 0))
    X, Y = int(ox), int(oy); part = im[Y:int(round(oy + ch)), X:int(round(ox + cw))]; ph, pw = part.shape[:2]
    out = cv2.resize(part, (W, H), interpolation=cv2.INTER_AREA if pw > W else cv2.INTER_LINEAR)
    if len(b):
        q = b.copy(); area = (q[:, 2] - q[:, 0]) * (q[:, 3] - q[:, 1])
        q[:, [0, 2]] = (q[:, [0, 2]] - X).clip(0, pw); q[:, [1, 3]] = (q[:, [1, 3]] - Y).clip(0, ph)
        bw, bh = q[:, 2] - q[:, 0], q[:, 3] - q[:, 1]
        k = (bw * bh >= .4 * area) & (bw * W / pw >= 3) & (bh * H / ph >= 2); q, c = q[k] / np.array([pw, ph, pw, ph]), c[k]
    else: q = b
    if rng.random() < .5: out = out[:, ::-1]; q = q[:, [2, 1, 0, 3]] * np.array([-1, 1, -1, 1]) + np.array([1, 0, 1, 0]) if len(q) else q
    if strong:
        x = out.astype(np.float32)
        if rng.random() < .7: x = (x - 128) * rng.uniform(.65, 1.35) + 128 + rng.uniform(-45, 45)
        if rng.random() < .4: x = x * rng.uniform(.85, 1.15, 3)
        if rng.random() < .15: x = x + rng.normal(0, rng.uniform(3, 12), x.shape)
        out = x.clip(0, 255).astype(np.uint8)
        if rng.random() < .2:
            n = int(rng.integers(3, 8)); k = np.zeros((n, n), np.float32); k[(n // 2, slice(None)) if rng.random() < .5 else (slice(None), n // 2)] = 1 / n; out = cv2.filter2D(out, -1, k)
        if rng.random() < .15: out = cv2.imdecode(cv2.imencode(".jpg", out, [1, int(rng.integers(30, 75))])[1], 1)   # phone and dashcam compression
    return np.ascontiguousarray(out), q, c

class Roads(Dataset):
    def __init__(s, folder):
        d = json.load(open(f"{folder}/_annotations.coco.json")); s.folder, s.im, s.gt = folder, d["images"], defaultdict(list)
        for a in d["annotations"]: x, y, w, h = a["bbox"]; s.gt[a["image_id"]].append([a["category_id"], x, y, x + w, y + h])
    def __len__(s): return len(s.im)
    def __getitem__(s, key):
        i, shape, strong, seed = key; m = s.im[i]; g = np.array(s.gt[m["id"]], float).reshape(-1, 5)
        im, b, c = augment(cv2.imread(f"{s.folder}/{m['file_name']}"), g[:, 1:], g[:, 0].astype(int), shape, np.random.default_rng(seed), strong)
        x = torch.from_numpy(im[:, :, ::-1].copy()).permute(2, 0, 1)
        t = np.stack([(b[:, 0] + b[:, 2]) / 2, (b[:, 1] + b[:, 3]) / 2, b[:, 2] - b[:, 0], b[:, 3] - b[:, 1]], 1) if len(b) else np.zeros((0, 4))
        return x, {"class_labels": torch.as_tensor(c, dtype=torch.long), "boxes": torch.as_tensor(t, dtype=torch.float32)}
class Batches:
    """One shape per batch, so nothing is padded."""
    def __init__(s, n, epoch, strong): s.n, s.e, s.strong = n, epoch, strong
    def __len__(s): return s.n // BATCH
    def __iter__(s):
        r = np.random.default_rng(SEED * 1000 + s.e); p = r.permutation(s.n)
        for j in range(len(s)):
            shape = SHAPES[r.integers(len(SHAPES))]; yield [(int(i), shape, s.strong, int(r.integers(2**31))) for i in p[j * BATCH:(j + 1) * BATCH]]
def stack(b): return torch.stack([x for x, _ in b]).float() / 255, [t for _, t in b]

def shape_for(w, h, longest=576):
    s = longest / max(w, h); return max(128, round(h * s / 32) * 32), max(128, round(w * s / 32) * 32)   # as the app does it
def to_pixels(boxes, w, h): return np.stack([(boxes[:, 0] - boxes[:, 2] / 2) * w, (boxes[:, 1] - boxes[:, 3] / 2) * h, (boxes[:, 0] + boxes[:, 2] / 2) * w, (boxes[:, 1] + boxes[:, 3] / 2) * h], 1)
def torch_infer(net):
    def f(im):
        h, w = im.shape[:2]; H, W = shape_for(w, h); x = cv2.cvtColor(cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        with torch.no_grad(): o = net(pixel_values=torch.from_numpy(x).permute(2, 0, 1)[None].float().to(DEV) / 255)
        return to_pixels(o.pred_boxes[0].float().cpu().numpy(), w, h), o.logits[0].float().sigmoid().cpu().numpy()
    return f

torch.manual_seed(SEED)
names = {i: c for i, c in enumerate(CLASSES)}
net = DFineForObjectDetection.from_pretrained(BASE, revision=REV, id2label=names, label2id={v: k for k, v in names.items()}, num_queries=100, ignore_mismatched_sizes=True).to(DEV)   # 100 candidates instead of 300: faster on a laptop, more than any road picture needs
ema = copy.deepcopy(net).eval().requires_grad_(False)
roads = Roads(f"{WORK}/coco/train"); steps = len(Batches(len(roads), 0, True)); total = steps * EPOCHS; assert steps, "too few pictures for one batch"
back, rest = [p for n, p in net.named_parameters() if "backbone" in n and p.requires_grad], [p for n, p in net.named_parameters() if "backbone" not in n and p.requires_grad]
opt = torch.optim.AdamW([{"params": back, "lr": LR / 2}, {"params": rest, "lr": LR}], weight_decay=1e-4)
warm = min(500, total // 10 + 1)
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: (i + 1) / warm if i < warm else .02 + .98 * .5 * (1 + math.cos(math.pi * (i - warm) / max(1, total - warm))))
best, it, t_train, history = -1.0, 0, time.time(), []
epoch = -1
while (epoch := epoch + 1) < EPOCHS:
    net.train(); run, bad, t = 0.0, 0, time.time()
    for x, y in DataLoader(roads, batch_sampler=Batches(len(roads), epoch, epoch < EPOCHS - CALM), collate_fn=stack, num_workers=min(4, os.cpu_count()), pin_memory=DEV == "cuda"):
        loss = net(pixel_values=x.to(DEV), labels=[{k: v.to(DEV) for k, v in q.items()} for q in y]).loss
        opt.zero_grad(set_to_none=True)
        if torch.isfinite(loss):
            loss.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), .1); opt.step(); run += loss.item()
        else: bad += 1; assert bad < 20, "the loss is not finite"
        sched.step(); it += 1; k = .9995 * (1 - math.exp(-it / 1000))
        with torch.no_grad():
            for a, b in zip(ema.state_dict().values(), net.state_dict().values()):
                if a.dtype.is_floating_point: a.lerp_(b.to(a.dtype), 1 - k)
                else: a.copy_(b)
    took = time.time() - t; v = ap50(match(collect(f"{WORK}/coco/valid", torch_infer(ema))))      # column 0 = pothole
    history.append(dict(epoch=epoch, loss=round(run / max(1, steps - bad), 3), valid_ap50=round(v, 4), seconds=round(took), skipped=bad)); print(history[-1], flush=True)
    if v > best: best = v; ema.save_pretrained(f"{OUT}/roadscope_live")
    json.dump(history, open(f"{OUT}/history.json", "w"), indent=0)
    full = (time.time() - t) / 3600                      # hours for this epoch, scoring included
    if epoch == 0 and full * EPOCHS > MAX_TRAIN_HOURS * .95:   # plan the whole schedule to fit, instead of being cut off in the middle
        EPOCHS = max(1, int(MAX_TRAIN_HOURS * .95 / full)); total = steps * EPOCHS; print("epochs planned to fit the time:", EPOCHS)
    if (time.time() - t_train) / 3600 + full * 1.2 > MAX_TRAIN_HOURS and epoch + 1 < EPOCHS: print("time limit"); break
print("best validation AP50", round(best, 4), "| training", round((time.time() - t_train) / 60), "min")
''')
md("## 3. Export in the shapes the app uses")
code('''
import onnxruntime as ort
final = DFineForObjectDetection.from_pretrained(f"{OUT}/roadscope_live").eval()
class Net(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, images): o = s.m(pixel_values=images); return o.pred_boxes, o.logits.sigmoid()
def export(H, W):
    f = f"{OUT}/live-{W}x{H}.onnx"
    if not os.path.exists(f):
        x = torch.rand(1, 3, H, W)
        with torch.no_grad():
            a = Net(final)(x); torch.onnx.export(Net(final), (x,), f, opset_version=17, dynamo=False, input_names=["images"], output_names=["boxes", "scores"])
        s = ort.InferenceSession(f, providers=["CPUExecutionProvider"]); b = s.run(None, {"images": x.numpy()})
        print(os.path.basename(f), round(os.path.getsize(f) / 1e6, 1), "MB, largest difference from training", max(float(np.abs(p.numpy() - q).max()) for p, q in zip(a, b)))
    return f
for hw in ((320, 576), (576, 320)): export(*hw)
nets = {}
def infer_live(im):
    h, w = im.shape[:2]; H, W = shape_for(w, h)
    if (H, W) not in nets: nets[H, W] = ort.InferenceSession(export(H, W), providers=["CPUExecutionProvider"])
    x = cv2.cvtColor(cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None].astype(np.float32) / 255
    b, s = nets[H, W].run(None, {"images": x}); return to_pixels(b[0], w, h), s[0]
''')
md("## 4. Score on the locked South African test")
code('''
import urllib.request
Y = f"{WORK}/yolo.onnx"; urllib.request.urlretrieve("https://raw.githubusercontent.com/sushant758/Pothole-Detection-Project/54b5b098cf923085e896efa486feddadb84fcdc6/model/pothole_best.onnx", Y)
assert hashlib.sha256(open(Y, "rb").read()).hexdigest() == "2a12a1f887412ca13ebf272c21812895fbd916ab36c4cc8709d8e33dc93129ae"
yolo = ort.InferenceSession(Y, providers=["CPUExecutionProvider"])
def infer_yolo(im):   # the network used now, in its own 640 x 640 with padding
    h, w = im.shape[:2]; s = 640 / max(w, h); p = np.full((640, 640, 3), 114, np.uint8); r = cv2.resize(im, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA); p[:r.shape[0], :r.shape[1]] = r
    o = yolo.run(None, {yolo.get_inputs()[0].name: p[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255})[0][0].T
    b = np.stack([o[:, 0] - o[:, 2] / 2, o[:, 1] - o[:, 3] / 2, o[:, 0] + o[:, 2] / 2, o[:, 1] + o[:, 3] / 2], 1) / s
    k = np.where(o[:, 4] > .05)[0]; k = np.array(cv2.dnn.NMSBoxes([[*q[:2], q[2] - q[0], q[3] - q[1]] for q in b[k].tolist()], o[k, 4].tolist(), .05, .5)).reshape(-1).astype(int) if len(k) else k
    kk = np.where(o[:, 4] > .05)[0][k] if len(k) else k; return b[kk], o[kk, 4:5]
def spread(f):   # the app removes overlapping boxes too
    def g(im):
        b, s = f(im); k = np.where(s[:, 0] > .05)[0]
        if len(k): k = k[np.array(cv2.dnn.NMSBoxes([[*q[:2], q[2] - q[0], q[3] - q[1]] for q in b[k].tolist()], s[k, 0].tolist(), .05, .5)).reshape(-1).astype(int)]
        return b[k], s[k]
    return g
live = spread(infer_live); who = {"live_ours": live, "yolo_in_use_now": infer_yolo}; MEAN, STD = np.array([.485, .456, .406], np.float32), np.array([.229, .224, .225], np.float32)
big = glob.glob("/kaggle/input/**/model.onnx", recursive=True)
if big:
    B = ort.InferenceSession(big[0], providers=["CPUExecutionProvider"])
    def infer_big(im):
        h, w = im.shape[:2]; x = (cv2.cvtColor(cv2.resize(im, (512, 512)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255 - MEAN) / STD
        bx, lg = B.run(None, {B.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[:2]; return to_pixels(bx[0], w, h), 1 / (1 + np.exp(-lg[0][:, 0:1]))
    who["our_larger_model"] = infer_big
print("comparing", list(who)); res, locked = {"smoke": SMOKE, "validation": {}, "south_african_locked_test": {}}, {}
for name, f in who.items():
    v = match(collect(f"{WORK}/coco/valid", f)); t = best_threshold(v); res["validation"][name] = dict(ap50=round(ap50(v), 3), threshold=t, **at(v, t))
    l = locked[name] = match(collect(f"{WORK}/locked_test", f)); res["south_african_locked_test"][name] = dict(ap50=round(ap50(l), 3), ap50_ci95=boot([l], ap50), threshold=t, **at(l, t)); print(name, res["south_african_locked_test"][name], flush=True)
lo, to = locked["live_ours"], res["validation"]["live_ours"]["threshold"]
res["south_african_locked_test"].update(images=len(lo), potholes=sum(k for *_, k in lo), stretches=len({g for g, *_ in lo}), live_minus_yolo_ap50_ci95=boot([lo, locked["yolo_in_use_now"]], lambda a, b: ap50(a) - ap50(b)))
res["clearly_better_than_yolo"] = bool(res["south_african_locked_test"]["live_minus_yolo_ap50_ci95"][0] > 0) and not SMOKE
json.dump(res, open(f"{OUT}/evaluation.json", "w"), indent=1); print(json.dumps(res, indent=1)); print(round((time.time() - T0) / 3600, 2), "h", sorted(os.listdir(OUT)))
''')
nb = {"cells": [{"cell_type": k, "id": f"c{i}", "metadata": {}, "source": s, **({"execution_count": None, "outputs": []} if k == "code" else {})} for i, (k, s) in enumerate(C)],
      "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"}, "language_info": {"name": "python"}}, "nbformat": 4, "nbformat_minor": 5}
for k, s in C:
    if k == "code": ast.parse("\n".join(x for x in s.splitlines() if not x.startswith("!")))
out = ML / "kaggle-live"
out.mkdir(exist_ok=True)
(out / "roadscope_train_live.ipynb").write_text(json.dumps(nb, indent=1, ensure_ascii=False))
name = "roadscope-live-training" + ("-smoke" if SMOKE else "")
(out / "kernel-metadata.json").write_text(json.dumps({"id": f"musalandouvhada/{name}", "title": name, "code_file": "roadscope_train_live.ipynb", "language": "python", "kernel_type": "notebook",
    "is_private": True, "enable_gpu": True, "enable_internet": True, "machine_shape": "NvidiaTeslaT4", "dataset_sources": [], "competition_sources": [], "kernel_sources": ["musalandouvhada/roadscope-pothole-training"]}, indent=1))
print("notebook written,", len(C), "cells, smoke =", SMOKE)
