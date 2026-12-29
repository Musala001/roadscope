import sys, rfdetr, torch
from huggingface_hub import hf_hub_download
repo, res, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
cls = {"small": rfdetr.RFDETRSmall, "medium": rfdetr.RFDETRMedium, "nano": rfdetr.RFDETRNano}[repo.split("-")[-1]]
w = hf_hub_download(f"dronefreak/{repo}", "checkpoint_best_total.pth")
m = cls(pretrain_weights=w, num_classes=4)
p = m.export(output_dir=out, format="onnx", shape=(res, res), verbose=False)
print("exported", p)
