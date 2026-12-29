import sys, time, cv2, numpy as np, rfdetr, torch
from huggingface_hub import hf_hub_download
from PIL import Image
torch.set_num_threads(2)
w = hf_hub_download("dronefreak/rdd2022-rfdetr-small", "checkpoint_best_total.pth")
m = rfdetr.RFDETRSmall(pretrain_weights=w, num_classes=4)
t=time.time(); p = m.inference(compile=True, compile_backend="torchscript"); print("compile", round(time.time()-t,1))
cap = cv2.VideoCapture(sys.argv[1]); n = int(cap.get(7))
for f in [0.2, 0.4, 0.6, 0.62]:
    cap.set(1, int(n*f)); ok, fr = cap.read()
    img = Image.fromarray(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
    t=time.time(); d = p.predict(img, threshold=0.2); print(f"{f}: {time.time()-t:.2f}s", list(zip(d.class_id.tolist(), np.round(d.confidence,2).tolist())))
