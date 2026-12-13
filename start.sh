#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
[ -x .venv/bin/python ] || python3 -m venv .venv
if [ ! -f .venv/installed-v1 ]; then
    .venv/bin/python -m pip install -r requirements.txt
    .venv/bin/python -c "from app.server import api"
    touch .venv/installed-v1
fi
exec .venv/bin/python run.py "$@"
