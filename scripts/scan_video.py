"""Scan a video at a fixed sample rate with an ONNX RF-DETR model (OpenVINO), log all detections, save annotated frames."""
import sys, json, time, os, cv2, numpy as np, openvino as ov
onnx_path, video, outdir, fps_s = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
NAMES=["longitudinal_crack","transverse_crack","alligator_crack","pothole"]
MEAN=np.array([0.485,0.456,0.406],np.float32); STD=np.array([0.229,0.224,0.225],np.float32)
os.makedirs(outdir, exist_ok=True)
cm=ov.Core().compile_model(onnx_path,"CPU",{"PERFORMANCE_HINT":"LATENCY","INFERENCE_NUM_THREADS":2}); n=cm.inputs[0].shape[2]
cap=cv2.VideoCapture(video); fps=cap.get(5); N=int(cap.get(7)); step=max(1,round(fps/fps_s)); log=[]; t0=time.time()
for fi in range(0,N,step):
    cap.set(1,fi); ok,fr=cap.read()
    if not ok: break
    h,w=fr.shape[:2]
    x=((cv2.cvtColor(cv2.resize(fr,(n,n)),cv2.COLOR_BGR2RGB).astype(np.float32)/255-MEAN)/STD).transpose(2,0,1)[None].copy()
    r=cm([x]); b,l=r[cm.outputs[0]][0],r[cm.outputs[1]][0]; p=1/(1+np.exp(-l))
    dets=[]
    for q in range(p.shape[0]):
        for c in range(4):
            if p[q,c]>=0.15:
                cx,cy,bw,bh=b[q]; dets.append(dict(cls=NAMES[c],score=round(float(p[q,c]),3),box=[int((cx-bw/2)*w),int((cy-bh/2)*h),int(bw*w),int(bh*h)]))
    log.append(dict(frame=fi,t=round(fi/fps,2),dets=dets))
    ph=[d for d in dets if d["cls"]=="pothole" and d["score"]>=0.25]
    if ph:
        a=fr.copy()
        for d in ph:
            x0,y0,bw,bh=d["box"]; cv2.rectangle(a,(x0,y0),(x0+bw,y0+bh),(133,172,255),2); cv2.putText(a,f"pothole {d['score']:.2f}",(x0,max(12,y0-4)),0,0.5,(133,172,255),1)
        cv2.imwrite(f"{outdir}/t{fi/fps:06.1f}s.jpg",a)
    print(f"{fi}/{N} {time.time()-t0:.0f}s pothole={len(ph)}",flush=True)
json.dump(dict(model=onnx_path,video=os.path.basename(video),sample_fps=fps_s,frames=log),open(f"{outdir}/detections.json","w"))
print("done",time.time()-t0)
