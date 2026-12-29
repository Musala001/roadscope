import sys, time, cv2, numpy as np, openvino as ov
video=sys.argv[1]; models=sys.argv[2:]
MEAN=np.array([0.485,0.456,0.406],np.float32); STD=np.array([0.229,0.224,0.225],np.float32)
def run(cm,img,n):
    x=((cv2.cvtColor(cv2.resize(img,(n,n)),cv2.COLOR_BGR2RGB).astype(np.float32)/255-MEAN)/STD).transpose(2,0,1)[None].copy()
    r=cm([x]); l=r[cm.outputs[1]][0]; p=1/(1+np.exp(-l)); return float(p[:,3].max()), int((p[:,3]>=0.25).sum()), float(p[:,2].max())
cap=cv2.VideoCapture(video); N=int(cap.get(7)); fps=cap.get(5)
frames=[]
for t in [36,40,50,56,70,85,96,105]:
    cap.set(1,int(t*fps)); ok,f=cap.read(); frames.append((t,f))
for mp in models:
    cm=ov.Core().compile_model(mp,"CPU",{"PERFORMANCE_HINT":"LATENCY","INFERENCE_NUM_THREADS":2}); n=cm.inputs[0].shape[2]
    print("==",mp)
    for t,f in frames:
        h,w=f.shape[:2]
        pad=np.full((h,h,3),114,np.uint8); pad[:, (h-w)//2:(h-w)//2+w]=f
        crop=f[int(h*0.3):int(h*0.3)+w]
        t0=time.time(); a=run(cm,f,n); b=run(cm,pad,n); c=run(cm,crop,n)
        print(f"t={t}: squash max/n/alli {a[0]:.2f}/{a[1]}/{a[2]:.2f}  pad {b[0]:.2f}/{b[1]}/{b[2]:.2f}  crop {c[0]:.2f}/{c[1]}/{c[2]:.2f}  ({(time.time()-t0)/3:.1f}s/inf)")
