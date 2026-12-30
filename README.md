# RoadScope

Turns road video into a pothole survey while the video plays: finds potholes, follows each one so it is counted once, outlines it on its clearest frame,
and gives a person one list to confirm, dismiss, compare and export. Depth and volume appear only when a LiDAR scan (LAS/LAZ) is added.

```bash
./roadscope.sh setup    # first time only, needs internet
./roadscope.sh start    # then open http://127.0.0.1:3000
./roadscope.sh stop
./roadscope.sh test
```

- `roadscope/` Python API, worker, video pipeline, LiDAR. `web/` Next.js website and app. `ml/` training notebook for Kaggle.
- Our trained model comes from Kaggle: `kaggle kernels output musalandouvhada/roadscope-pothole-training -p data/kaggle-full`, before `setup`.
- Settings: copy `.env.example` to `.env`. Google Maps key: `web/.env.local`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, then rebuild.
- `DECISIONS.md` records every decision, licence, source and known limit.

**On Vercel** (`web/`) the app needs no server: the browser plays the video, finds the potholes and keeps the surveys; two small functions run the larger models.
See sections 12 and 14 of `DECISIONS.md`. Deploy with `node scripts/prepare-models.mjs --split` (once), then `vercel deploy --prod`, both in `web/`.
Setting `ROADSCOPE_API_URL` switches the site to the Python engine instead.

Uploaded videos, models, the database and keys are never committed.

## Licence

AGPL-3.0, see `LICENSE`. The app uses YOLO26 networks (AGPL-3.0) and RF-DETR (Apache-2.0). Training data: Zenodo 18789662 (CC BY 4.0). Models and sources are listed in `DECISIONS.md`.
