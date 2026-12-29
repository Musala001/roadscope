import sys, time, cv2, numpy as np
onnx_path, video = sys.argv[1], sys.argv[2]
MEAN=np.array([0.485,0.456,0.406],np.float32); STD=np.array([0.229,0.224,0.225],np.float32)
def prep(bgr, n):
    rgb=cv2.cvtColor(cv2.resize(bgr,(n,n),interpolation=cv2.INTER_LINEAR),cv2.COLOR_BGR2RGB).astype(np.float32)/255
    return ((rgb-MEAN)/STD).transpose(2,0,1)[None].copy()
def post(boxes, logits, w, h, thr):
    p=1/(1+np.exp(-logits[0])); out=[]
    flat=p.reshape(-1); idx=np.argsort(-flat)[:100]
    for i in idx:
        q,c=divmod(i,p.shape[1]); s=flat[i]
        if s<thr: break
        cx,cy,bw,bh=boxes[0,q]; out.append((int(c),round(float(s),2),[round((cx-bw/2)*w),round((cy-bh/2)*h),round(bw*w),round(bh*h)]))
    return out
import openvino as ov, onnxruntime as ort
core=ov.Core(); cm=core.compile_model(onnx_path,"CPU",{"PERFORMANCE_HINT":"LATENCY","INFERENCE_NUM_THREADS":2})
so=ort.SessionOptions(); so.intra_op_num_threads=2; s=ort.InferenceSession(onnx_path,so,providers=["CPUExecutionProvider"])
n=cm.inputs[0].shape[2]
cap=cv2.VideoCapture(video); N=int(cap.get(7))
for f in [0.4,0.6]:
    cap.set(1,int(N*f)); ok,fr=cap.read(); x=prep(fr,n); h,w=fr.shape[:2]
    t=time.time(); r=cm([x]); t1=time.time()-t
    b,l=r[cm.outputs[0]],r[cm.outputs[1]]
    t=time.time(); b2,l2=s.run(None,{"input":x}); t2=time.time()-t
    print(f"{f}: ov {t1:.2f}s ort {t2:.2f}s  ov:",post(b,l,w,h,0.2)," ort:",post(b2,l2,w,h,0.2))
