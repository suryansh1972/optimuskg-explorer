#!/bin/sh
# Start the OptimusKG explorer on http://127.0.0.1:8765 (builds the index on first run, ~20 s).
cd "$(dirname "$0")"
PY="${PYTHON:-/Users/suryanshshivaprasad/Documents/HDX/semgen/.worktrees/semantic-generalization/.venv/bin/python}"
exec "$PY" server.py "$@"
