#!/usr/bin/env bash
# RoadScope launcher. Everything listens on 127.0.0.1 only (not reachable from other machines).
#   ./roadscope.sh setup    install Python + web dependencies and model files (first time, needs internet)
#   ./roadscope.sh start    start API, worker and web app; open http://127.0.0.1:3000
#   ./roadscope.sh stop     stop everything
#   ./roadscope.sh status   show what is running
#   ./roadscope.sh test     run the automated tests
#   ./roadscope.sh logs     follow the logs
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"; PY="$ROOT/.venv/bin/python"; RUN="$ROOT/data/run"; LOGS="$ROOT/logs"
mkdir -p "$RUN" "$LOGS"

is_up() { [ -f "$RUN/$1.pid" ] && kill -0 "$(cat "$RUN/$1.pid")" 2>/dev/null; }
launch() { local name=$1; shift; if is_up "$name"; then echo "  $name already running"; return; fi
  setsid nohup "$@" >"$LOGS/$name.log" 2>&1 < /dev/null & echo $! >"$RUN/$name.pid"; echo "  $name started (pid $!)"; }
# each service runs in its own session, so stopping it stops its children too (npx -> next-server)
stop_one() { [ -f "$RUN/$1.pid" ] || return 0; local p; p=$(cat "$RUN/$1.pid")
  if kill -0 "$p" 2>/dev/null; then kill -TERM -- "-$p" 2>/dev/null || kill "$p"; echo "  $1 stopped"; fi; rm -f "$RUN/$1.pid"; }

case "${1:-start}" in
  setup)
    command -v uv >/dev/null || { echo "Install uv first: https://docs.astral.sh/uv/"; exit 1; }
    [ -d .venv ] || uv venv -q --python 3.12 .venv
    uv pip install --python "$PY" -q --extra-index-url https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match -r requirements.txt
    [ -f .env ] || cp .env.example .env
    (cd web && npm ci --no-audit --no-fund --loglevel=error)
    "$PY" scripts/setup_models.py
    (cd web && NEXT_TELEMETRY_DISABLED=1 npx next build)
    echo "Setup done. Run: ./roadscope.sh start" ;;
  start)
    [ -x "$PY" ] || { echo "Run ./roadscope.sh setup first."; exit 1; }
    if ! is_up web && curl -fs -o /dev/null http://127.0.0.1:3000/; then echo "Port 3000 is already in use by another program. Stop it first."; exit 1; fi
    [ -d web/.next ] || (cd web && NEXT_TELEMETRY_DISABLED=1 npx next build)
    echo "Starting RoadScope"
    launch api "$ROOT/.venv/bin/uvicorn" roadscope.api:app --host 127.0.0.1 --port 8000
    launch worker "$PY" -m roadscope.worker
    launch web bash -c "cd '$ROOT/web' && NEXT_TELEMETRY_DISABLED=1 exec npx next start -H 127.0.0.1 -p 3000"
    for _ in $(seq 1 40); do curl -fs -o /dev/null http://127.0.0.1:8000/api/health && curl -fs -o /dev/null http://127.0.0.1:3000/ && break; sleep 1; done
    echo "RoadScope is running: http://127.0.0.1:3000  (stop with ./roadscope.sh stop)" ;;
  stop)
    for n in web worker api; do stop_one "$n"; done ;;
  status)
    for n in api worker web; do if is_up "$n"; then echo "  $n running (pid $(cat "$RUN/$n.pid"))"; else echo "  $n stopped"; fi; done ;;
  test)
    "$PY" -m pytest "${@:2}" ;;
  logs)
    tail -f "$LOGS"/{api,worker,web}.log ;;
  *) echo "Usage: ./roadscope.sh {setup|start|stop|status|test|logs}"; exit 1 ;;
esac
