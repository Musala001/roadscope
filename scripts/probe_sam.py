import sys, time, cv2
sys.path.insert(0, ".")
from roadscope.ml.segmenter import Segmenter
t=time.time(); s=Segmenter(); print("load", round(time.time()-t,1))
cap=cv2.VideoCapture(sys.argv[1]); cap.set(1, int(40*cap.get(5))); ok, f = cap.read()
box=(100*576/576, 593, 71, 97)  # from detector at t=40 (x,y,w,h)
for i in range(2):
    t=time.time(); p=s.outlines(f,[box]); print("outline", round(time.time()-t,1), "s", None if p[0] is None else len(p[0]))
