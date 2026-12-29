# RoadScope

Turns road video into a pothole survey: finds potholes, follows each one so it is counted once, outlines it on its clearest frame,
and gives a person one list to confirm, dismiss, compare and export. Depth and volume appear only when a LiDAR scan (LAS/LAZ) is added.

```bash
./roadscope.sh setup    # first time only, needs internet
./roadscope.sh start    # then open http://127.0.0.1:3000
./roadscope.sh stop
./roadscope.sh test
```

- `roadscope/` Python API, worker, video pipeline, LiDAR. `web/` Next.js website and app. `ml/` training notebook for Kaggle.
- Settings: copy `.env.example` to `.env`. Google Maps key: `web/.env.local`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, then rebuild.
- `DECISIONS.md` records every decision, licence, source and known limit.

**Vercel hosts only the website** (root directory `web`). The processing engine needs a long-running server. Set `ROADSCOPE_API_URL` to
that server to connect the app; without it, the app pages say the engine isn't connected.

Uploaded videos, models, the database and keys are never committed.
