#!/usr/bin/env bash
# 핫뉴스 운영툴 실행 스크립트
#
# 사용법:
#   ./run.sh          크롤링 GUI 운영툴을 백그라운드로 실행 (기본, 콘솔 프롬프트 유지)
#   ./run.sh gui      크롤링 GUI 운영툴을 백그라운드로 실행
#   ./run.sh gui --fg 크롤링 GUI 운영툴을 포그라운드로 실행
#   ./run.sh cli      크롤링 CLI 1회 실행 (fetch.py)
#   ./run.sh web      Next.js 홈페이지 서버 실행 (127.0.0.1:8000)
#   ./run.sh help     도움말
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

usage() {
  cat <<'EOF'
사용법:
  ./run.sh          크롤링 GUI 운영툴 백그라운드 실행 (기본, 콘솔 프롬프트 유지)
  ./run.sh gui      크롤링 GUI 운영툴 백그라운드 실행
  ./run.sh gui --fg 크롤링 GUI 운영툴 포그라운드 실행
  ./run.sh cli      크롤링 CLI 1회 실행 (fetch.py)
  ./run.sh web      Next.js 홈페이지 서버 실행 (127.0.0.1:8000)
  ./run.sh help     이 도움말
EOF
}

ensure_venv() {
  if [ -x "$ROOT/.venv/bin/python" ] && "$ROOT/.venv/bin/python" -c "import tkinter" >/dev/null 2>&1; then
    return 0
  fi

  echo "Python 가상환경(.venv)을 준비합니다..."
  local base_py=""
  for cand in "/opt/homebrew/bin/python3" "$(command -v python3 || true)"; do
    [ -n "$cand" ] && [ -x "$cand" ] || continue
    if "$cand" -c "import tkinter" >/dev/null 2>&1; then
      base_py="$cand"
      break
    fi
  done

  if [ -z "$base_py" ]; then
    echo "오류: tkinter가 포함된 python3를 찾지 못했습니다." >&2
    echo "Homebrew 사용 시: brew install python-tk" >&2
    exit 1
  fi

  if [ ! -x "$ROOT/.venv/bin/python" ]; then
    "$base_py" -m venv "$ROOT/.venv"
  fi

  if ! "$ROOT/.venv/bin/python" -c "import tkinter" >/dev/null 2>&1; then
    echo "오류: .venv에 tkinter가 없습니다. .venv를 삭제 후 다시 실행해 주세요." >&2
    exit 1
  fi
}

MODE="${1:-gui}"
case "$MODE" in
  gui)
    shift || true
    ensure_venv
    if [ "${1:-}" = "--fg" ] || [ "${1:-}" = "--foreground" ]; then
      shift || true
      exec "$ROOT/.venv/bin/python" "$ROOT/ops_tool.py" "$@"
    fi
    LOG_FILE="$ROOT/ops-tool.log"
    nohup "$ROOT/.venv/bin/python" "$ROOT/ops_tool.py" "$@" >>"$LOG_FILE" 2>&1 &
    GUI_PID=$!
    disown "$GUI_PID" 2>/dev/null || true
    echo "핫뉴스 운영툴을 백그라운드로 실행했습니다. (PID $GUI_PID)"
    echo "콘솔 프롬프트가 유지됩니다. 로그: $LOG_FILE"
    echo "종료하려면: kill $GUI_PID"
    ;;
  cli)
    shift || true
    ensure_venv
    exec "$ROOT/.venv/bin/python" "$ROOT/fetch.py" "$@"
    ;;
  web)
    if [ ! -d "$ROOT/.next" ]; then
      echo "Next.js 빌드가 없어 빌드합니다..."
      npm run build
    fi
    exec npm run start -- -H 127.0.0.1 -p 8000
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    echo "알 수 없는 모드: $MODE" >&2
    usage
    exit 1
    ;;
esac
