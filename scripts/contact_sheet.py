import sys, cv2, numpy as np
video, out = sys.argv[1], sys.argv[2]; ts=[float(x) for x in sys.argv[3].split(",")]
cap=cv2.VideoCapture(video); fps=cap.get(5); tiles=[]
for t in ts:
    cap.set(1,int(t*fps)); ok,f=cap.read()
    if not ok: continue
    s=360/max(f.shape[:2]); f=cv2.resize(f,(int(f.shape[1]*s),int(f.shape[0]*s))); cv2.putText(f,f"{t}s",(8,24),0,0.7,(0,255,255),2); tiles.append(f)
h=max(t.shape[0] for t in tiles); tiles=[cv2.copyMakeBorder(t,0,h-t.shape[0],0,4,cv2.BORDER_CONSTANT) for t in tiles]
cv2.imwrite(out,np.hstack(tiles)); print(cap.get(3),cap.get(4),fps,cap.get(7)/fps)
