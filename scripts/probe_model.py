import sys, time, cv2, numpy as np, rfdetr, torch
from huggingface_hub import hf_hub_download
from PIL import Image
torch.set_num_threads(2)
repo = sys.argv[1]; video = sys.argv[2]
cls = {"small": rfdetr.RFDETRSmall, "medium": rfdetr.RFDETRMedium, "nano": rfdetr.RFDETRNano}[repo.split("-")[-1]]
w = hf_hub_download(f"dronefreak/{repo}", "checkpoint_best_total.pth")
t=time.time(); m = cls(pretrain_weights=w, num_classes=4); print("load", round(time.time()-t,1), "s")
try: m.optimize_for_inference()
except Exception as e: print("no optimize:", e)
cap = cv2.VideoCapture(video); n = int(cap.get(7))
for f in [0.2, 0.4, 0.6]:
    cap.set(1, int(n*f)); ok, fr = cap.read()
    img = Image.fromarray(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
    t=time.time(); d = m.predict(img, threshold=0.2); dt=time.time()-t
    print(f"frame {f}: {dt:.2f}s", list(zip(d.class_id.tolist(), np.round(d.confidence,2).tolist())))
