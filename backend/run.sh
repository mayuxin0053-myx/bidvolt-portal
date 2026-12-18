#!/bin/bash

# =============================================================================
# Copilot Service Manager
#
# Usage:
#   ./run.sh start      [service] [args]  Start service (default: all)
#   ./run.sh stop       [service]         Stop service (default: all)
#   ./run.sh restart    [service]         Restart service (default: all)
#   ./run.sh status                       Show all service status
#   ./run.sh logs       [service]         Tail log (default: app)
#   ./run.sh debug                        Run Flask in debug mode (foreground)
#   ./run.sh init_db                      Initialize database (create tables + seed admin)
#   ./run.sh migrate_db                   Run database migrations (add columns, backfill, etc.)
#   ./run.sh help                         Show this help
#
# Services:
#   app        - Web app (gunicorn)
#   scheduler  - Scraper scheduler
#   all        - All of the above (default)
#
# Environment variables:
#   HOST       Listen address    (default: 127.0.0.1)
#   PORT       Listen port       (default: 8080)
#   WORKERS    gunicorn workers  (default: 4)
#   LOG_LEVEL  Log level         (default: info)
# =============================================================================

set -e

# export LANG=en_US.UTF-8
# export LC_ALL=en_US.UTF-8

# -- Paths -------------------------------------------------------------------
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

# 加载环境变量
if [ -f "$APP_DIR/.env" ]; then
    set -a
    # 兼容性写法：避免 Process Substitution <(...)
    if [ -n "$(command -v sed)" ]; then
        eval "$(sed 's/\r$//' "$APP_DIR/.env")"
    else
        source "$APP_DIR/.env"
    fi
    set +a
fi

PID_DIR="${APP_DIR}/logs"
LOG_DIR="${APP_DIR}/logs"
mkdir -p "$PID_DIR" "$LOG_DIR"

# -- Virtual env -------------------------------------------------------------
VENV_DIR="${APP_DIR}/.venv"
if [ -f "${VENV_DIR}/bin/activate" ]; then
    source "${VENV_DIR}/bin/activate"
fi

# -- Defaults ----------------------------------------------------------------
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8080}"
WORKERS="${WORKERS:-4}"
LOG_LEVEL="${LOG_LEVEL:-info}"

# -- Resource limits / systemd ----------------------------------------------
# 单服务内存硬上限（cgroup MemoryMax）。超出即被内核 OOM 杀掉，
# 由 systemd 在 RestartSec 后自动重启，避免拖死整机。
MEM_MAX="${MEM_MAX:-8G}"
# OOM 优先级调整：>0 让内核 OOM-killer 优先选这个服务，
# 不再波及 sshd / mysql 等关键进程。
OOM_SCORE_ADJ="${OOM_SCORE_ADJ:-500}"
# 探测是否可用 systemd-run 创建 transient unit（PID 1 是 systemd 即可用）
if [ "${USE_SYSTEMD:-auto}" = "auto" ]; then
    if command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
        USE_SYSTEMD=1
    else
        USE_SYSTEMD=0
    fi
fi
# transient unit 名前缀
UNIT_PREFIX="bid-copilot"

# -- Colors ------------------------------------------------------------------
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
NC='\033[0m'

# =============================================================================
# Utility functions
# =============================================================================

_pid_file() {
    echo "${PID_DIR}/${1}.pid"
}

_log_file() {
    echo "${LOG_DIR}/${1}.log"
}

_read_pid() {
    local pf; pf=$(_pid_file "$1")
    [ -f "$pf" ] && cat "$pf" || echo ""
}

_is_running() {
    local pid; pid=$(_read_pid "$1")
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

_wait_stop() {
    local name="$1" timeout="${2:-10}" i=0
    while _is_running "$name" && [ $i -lt $timeout ]; do
        sleep 1
        i=$((i + 1))
    done
    ! _is_running "$name"
}

# -- systemd transient unit helpers ------------------------------------------
# 用 systemd-run --unit=... 创建 transient service，享受 cgroup 内存限制 +
# 自动重启 + 隔离 OOM，但不写永久 unit 文件。

_unit_name() {
    echo "${UNIT_PREFIX}-${1}.service"
}

_unit_active() {
    [ "$USE_SYSTEMD" = "1" ] || return 1
    systemctl is-active --quiet "$(_unit_name "$1")"
}

_unit_main_pid() {
    [ "$USE_SYSTEMD" = "1" ] || { echo ""; return; }
    systemctl show -p MainPID --value "$(_unit_name "$1")" 2>/dev/null
}

# 等 transient unit 进入 inactive/failed 状态
_wait_unit_stop() {
    local unit="$1" timeout="${2:-15}" i=0
    while [ $i -lt $timeout ]; do
        local st
        st=$(systemctl is-active "$unit" 2>/dev/null || true)
        case "$st" in
            inactive|failed|"") return 0 ;;
        esac
        sleep 1
        i=$((i + 1))
    done
    return 1
}

# =============================================================================
# Start functions
# =============================================================================

start_app_debug() {
    if _is_running app; then
        echo -e "${YELLOW}[app]${NC} gunicorn is running (PID $(_read_pid app)), stop it first"
        return 1
    fi
    echo -e "${CYAN}[app]${NC} Starting Flask debug mode (0.0.0.0:${PORT}) ..."
    echo -e "${YELLOW}Press Ctrl+C to stop${NC}"
    FLASK_APP='app:create_app()' FLASK_DEBUG=1 flask run --host 0.0.0.0 --port "${PORT}"
}

start_app() {
    if _unit_active app || _is_running app; then
        local pid
        if _unit_active app; then
            pid=$(_unit_main_pid app)
            echo -e "${YELLOW}[app]${NC} Already running (unit $(_unit_name app), PID ${pid})"
        else
            echo -e "${YELLOW}[app]${NC} Already running (PID $(_read_pid app))"
        fi
        return 0
    fi
    echo -e "${CYAN}[app]${NC} Starting gunicorn (${HOST}:${PORT}, workers=${WORKERS}) ..."
    if [ "$USE_SYSTEMD" = "1" ]; then
        # transient unit：cgroup MemoryMax 兜底 + 失败自动重启
        # gunicorn 前台模式（不要 --daemon）由 systemd 直接管理 master 进程
        local unit; unit=$(_unit_name app)
        # 先清理可能残留的同名 unit
        systemctl reset-failed "$unit" 2>/dev/null || true
        systemd-run \
            --unit="$unit" \
            --description="Bid Copilot Web App (gunicorn)" \
            --working-directory="${APP_DIR}" \
            --property=MemoryMax="${MEM_MAX}" \
            --property=OOMScoreAdjust="${OOM_SCORE_ADJ}" \
            --property=Restart=on-failure \
            --property=RestartSec=10s \
            --property=KillMode=mixed \
            --property=TimeoutStopSec=20s \
            --property=TasksMax=512 \
            --property=LimitNOFILE=65535 \
            --setenv=HOST="${HOST}" \
            --setenv=PORT="${PORT}" \
            --setenv=WORKERS="${WORKERS}" \
            --setenv=LOG_LEVEL="${LOG_LEVEL}" \
            "${VENV_DIR}/bin/gunicorn" \
                -c "${APP_DIR}/gunicorn.conf.py" \
                --bind "${HOST}:${PORT}" \
                --workers "${WORKERS}" \
                --log-level "${LOG_LEVEL}" \
                --access-logfile "$(_log_file app_access)" \
                --error-logfile "$(_log_file app_error)" \
                "app:create_app()" >/dev/null
        sleep 1
        if _unit_active app; then
            echo -e "${GREEN}[app]${NC} Started (unit $(_unit_name app), PID $(_unit_main_pid app), MemoryMax=${MEM_MAX})"
        else
            echo -e "${RED}[app]${NC} Failed to start, check: journalctl -u $(_unit_name app) -n 50"
            return 1
        fi
    else
        gunicorn \
            -c "${APP_DIR}/gunicorn.conf.py" \
            --bind "${HOST}:${PORT}" \
            --workers "${WORKERS}" \
            --log-level "${LOG_LEVEL}" \
            --access-logfile "$(_log_file app_access)" \
            --error-logfile "$(_log_file app_error)" \
            --pid "$(_pid_file app)" \
            --daemon \
            "app:create_app()"
        sleep 1
        if _is_running app; then
            echo -e "${GREEN}[app]${NC} Started (PID $(_read_pid app))"
        else
            echo -e "${RED}[app]${NC} Failed to start, check log: $(_log_file app_error)"
            return 1
        fi
    fi
}

start_scheduler() {
    local extra_args="$*"
    # With --once or --analyze the scheduler is a one-shot foreground task,
    # not a long-running daemon — skip PID/unit management.
    if [ -n "$extra_args" ]; then
        echo -e "${CYAN}[scheduler]${NC} Running: python -m scraper.scheduler ${extra_args}"
        python -m scraper.scheduler $extra_args
        return $?
    fi
    if _unit_active scheduler || _is_running scheduler; then
        if _unit_active scheduler; then
            echo -e "${YELLOW}[scheduler]${NC} Already running (unit $(_unit_name scheduler), PID $(_unit_main_pid scheduler))"
        else
            echo -e "${YELLOW}[scheduler]${NC} Already running (PID $(_read_pid scheduler))"
        fi
        return 0
    fi
    echo -e "${CYAN}[scheduler]${NC} Starting scheduler daemon ..."
    if [ "$USE_SYSTEMD" = "1" ]; then
        local unit; unit=$(_unit_name scheduler)
        systemctl reset-failed "$unit" 2>/dev/null || true
        systemd-run \
            --unit="$unit" \
            --description="Bid Copilot Scraper Scheduler" \
            --working-directory="${APP_DIR}" \
            --property=MemoryMax="${MEM_MAX}" \
            --property=OOMScoreAdjust="${OOM_SCORE_ADJ}" \
            --property=Restart=on-failure \
            --property=RestartSec=10s \
            --property=TasksMax=512 \
            --property=LimitNOFILE=65535 \
            "${VENV_DIR}/bin/python" -m scraper.scheduler >/dev/null
        sleep 1
        if _unit_active scheduler; then
            echo -e "${GREEN}[scheduler]${NC} Started (unit $(_unit_name scheduler), PID $(_unit_main_pid scheduler), MemoryMax=${MEM_MAX})"
        else
            echo -e "${RED}[scheduler]${NC} Failed to start, check: journalctl -u $(_unit_name scheduler) -n 50"
            return 1
        fi
    else
        nohup python -m scraper.scheduler > /dev/null 2>&1 &
        local pid=$!
        echo "$pid" > "$(_pid_file scheduler)"
        sleep 1
        if _is_running scheduler; then
            echo -e "${GREEN}[scheduler]${NC} Started (PID ${pid})"
        else
            echo -e "${RED}[scheduler]${NC} Failed to start, check log: $(_log_file scheduler)"
            return 1
        fi
    fi
}

# =============================================================================
# Stop functions
# =============================================================================

stop_service() {
    local name="$1"
    # 优先 stop systemd transient unit
    if [ "$USE_SYSTEMD" = "1" ] && _unit_active "$name"; then
        local unit; unit=$(_unit_name "$name")
        echo -e "${CYAN}[${name}]${NC} Stopping unit ${unit} ..."
        systemctl stop "$unit" 2>/dev/null || true
        if _wait_unit_stop "$unit" 15; then
            echo -e "${GREEN}[${name}]${NC} Stopped"
        else
            echo -e "${YELLOW}[${name}]${NC} Stop timed out, force killing ..."
            systemctl kill -s KILL "$unit" 2>/dev/null || true
            sleep 1
            echo -e "${GREEN}[${name}]${NC} Force killed"
        fi
        # transient unit 在 inactive 后会自动消失，但 failed 状态需要清理
        systemctl reset-failed "$unit" 2>/dev/null || true
        rm -f "$(_pid_file "$name")"
        return 0
    fi

    # 回退到 PID 文件模式（兼容旧版启动的进程）
    if ! _is_running "$name"; then
        echo -e "${YELLOW}[${name}]${NC} Not running"
        rm -f "$(_pid_file "$name")"
        return 0
    fi
    local pid; pid=$(_read_pid "$name")
    echo -e "${CYAN}[${name}]${NC} Stopping (PID ${pid}) ..."
    # Send SIGTERM to the process group (negative PID) so gunicorn master
    # and all its workers are signaled together.
    kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
    if _wait_stop "$name" 10; then
        echo -e "${GREEN}[${name}]${NC} Stopped"
    else
        echo -e "${YELLOW}[${name}]${NC} Graceful stop timed out, force killing ..."
        kill -9 -"$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
        sleep 1
        echo -e "${GREEN}[${name}]${NC} Force killed"
    fi
    rm -f "$(_pid_file "$name")"
}

# =============================================================================
# Status
# =============================================================================

status_service() {
    local name="$1"
    if [ "$USE_SYSTEMD" = "1" ] && _unit_active "$name"; then
        local unit pid mem
        unit=$(_unit_name "$name")
        pid=$(_unit_main_pid "$name")
        mem=$(systemctl show -p MemoryCurrent --value "$unit" 2>/dev/null)
        if [ -n "$mem" ] && [ "$mem" != "[not set]" ] && [ "$mem" -gt 0 ] 2>/dev/null; then
            mem=$(awk -v b="$mem" 'BEGIN{printf "%.1fM", b/1024/1024}')
        else
            mem="?"
        fi
        echo -e "  ${GREEN}*${NC} ${name}\trunning\tPID ${pid}\tmem=${mem}/${MEM_MAX}\tunit=${unit}"
    elif _is_running "$name"; then
        local pid; pid=$(_read_pid "$name")
        echo -e "  ${GREEN}*${NC} ${name}\trunning\tPID ${pid}\t(legacy mode, no mem cap)"
    else
        echo -e "  ${RED}*${NC} ${name}\tstopped"
        rm -f "$(_pid_file "$name")"
    fi
}

show_status() {
    echo -e "${CYAN}Service status:${NC}"
    if [ "$USE_SYSTEMD" = "1" ]; then
        echo -e "  Mode: systemd transient unit (MemoryMax=${MEM_MAX}, OOMScoreAdjust=${OOM_SCORE_ADJ})"
    else
        echo -e "  Mode: legacy (no memory cap; install systemd to enable)"
    fi
    echo "  -----------------------------"
    status_service app
    status_service scheduler
    echo "  -----------------------------"
    echo -e "  Log dir: ${LOG_DIR}"
    echo -e "  PID dir: ${PID_DIR}"
}

# =============================================================================
# Logs
# =============================================================================

show_logs() {
    local name="${1:-app}"
    local logfile
    case "$name" in
        app)       logfile="$(_log_file app_error)" ;;
        scheduler) logfile="$(_log_file scheduler)" ;;
        *)         echo "Unknown service: $name"; exit 1 ;;
    esac
    if [ ! -f "$logfile" ]; then
        echo "Log file not found: $logfile"
        exit 1
    fi
    echo -e "${CYAN}[${name}]${NC} Log: ${logfile}"
    tail -f "$logfile"
}

# =============================================================================
# Service dispatch
# =============================================================================

ALL_SERVICES="app scheduler"

do_start() {
    local target="${1:-all}"
    shift 2>/dev/null || true   # remove target, rest are extra args
    case "$target" in
        all)
            for svc in $ALL_SERVICES; do
                "start_${svc}"
            done
            ;;
        app)
            start_app
            ;;
        scheduler)
            start_scheduler "$@"
            ;;
        *)
            echo -e "${RED}Unknown service: ${target}${NC}"
            echo "Available: app | scheduler | all"
            exit 1
            ;;
    esac
}

# After stop_service, gunicorn daemonize may leave orphan processes
# whose PID differs from the one recorded in the PID file.
# Use proc_name (bid-copilot) as a fallback to clean up stragglers.
_cleanup_app_orphans() {
    # systemd 模式下 unit 停止时 cgroup 内全部进程已被清理，无需 fallback
    if [ "$USE_SYSTEMD" = "1" ] && ! _is_running app; then
        return 0
    fi
    local pids
    # Match gunicorn master+workers for this app (proc_name = bid-copilot)
    pids=$(pgrep -f 'gunicorn.*bid-copilot' 2>/dev/null || true)
    if [ -n "$pids" ]; then
        echo -e "${YELLOW}[app]${NC} Cleaning up orphan gunicorn processes: $pids"
        echo "$pids" | xargs kill 2>/dev/null || true
        sleep 2
        pids=$(pgrep -f 'gunicorn.*bid-copilot' 2>/dev/null || true)
        if [ -n "$pids" ]; then
            echo "$pids" | xargs kill -9 2>/dev/null || true
            sleep 1
        fi
        echo -e "${GREEN}[app]${NC} Orphan cleanup done"
    fi
}

do_stop() {
    local target="${1:-all}"
    case "$target" in
        all)
            for svc in $(echo "$ALL_SERVICES" | tr ' ' '\n' | tac); do
                stop_service "$svc"
            done
            _cleanup_app_orphans
            ;;
        app)
            stop_service "$target"
            _cleanup_app_orphans
            ;;
        scheduler)
            stop_service "$target"
            ;;
        *)
            echo -e "${RED}Unknown service: ${target}${NC}"
            exit 1
            ;;
    esac
}

do_restart() {
    local target="${1:-all}"
    do_stop "$target"
    sleep 1
    do_start "$target"
}

# =============================================================================
# Database commands
# =============================================================================

do_init_db() {
    echo -e "${CYAN}[init_db]${NC} Initializing database (create tables + seed admin) ..."
    python -c "
from app import create_app, db
from app.models import User, Enterprise, ROLE_SUPER_ADMIN, STATUS_ACTIVE
from app.config import DEFAULT_ADMIN

app = create_app()
with app.app_context():
    db.create_all()
    # 创建默认企业（仅当系统中没有任何企业时）
    if Enterprise.query.count() == 0:
        ent = Enterprise(
            credit_code='DEFAULT_ENTERPRISE',
            name='默认企业',
            short_name='默认',
            status=STATUS_ACTIVE,
            remark='系统初始化时创建的占位企业，请由系统管理员更新为真实企业信息',
        )
        db.session.add(ent)
        db.session.commit()
        print('  Created default enterprise')
    # 创建默认 admin 账号
    if not User.query.filter_by(username='admin').first():
        admin = User(
            username=DEFAULT_ADMIN.get('username', 'admin'),
            name=DEFAULT_ADMIN.get('name', '系统管理员'),
            email=DEFAULT_ADMIN.get('email', 'admin@localhost'),
            role=ROLE_SUPER_ADMIN,
            status=STATUS_ACTIVE,
            enterprise_id=None,
        )
        admin.set_password(DEFAULT_ADMIN.get('password', 'admin123'))
        db.session.add(admin)
        db.session.commit()
        print('  Created default admin user')
    print('  Done.')
"
    echo -e "${GREEN}[init_db]${NC} Complete"
}

do_migrate_db() {
    echo -e "${CYAN}[migrate_db]${NC} Running database migrations ..."
    if [ ! -f "${APP_DIR}/scripts/migrate_db.py" ]; then
        echo -e "${RED}[migrate_db]${NC} Script not found: ${APP_DIR}/scripts/migrate_db.py"
        exit 1
    fi
    python "${APP_DIR}/scripts/migrate_db.py"
    echo -e "${GREEN}[migrate_db]${NC} Complete"
}

# =============================================================================
# Main
# =============================================================================

usage() {
    echo "Usage: $0 <command> [service] [args...]"
    echo ""
    echo "Commands:"
    echo "  start       [service] [args]  Start service (default: all)"
    echo "  stop        [service]         Stop service (default: all)"
    echo "  restart     [service]         Restart service (default: all)"
    echo "  status                        Show all service status"
    echo "  logs        [service]         Tail log (default: app)"
    echo "  debug                         Run Flask in debug mode (foreground)"
    echo "  init_db                       Initialize database (create tables + seed admin)"
    echo "  migrate_db                    Run database migrations"
    echo "  help                          Show this help"
    echo ""
    echo "Services:"
    echo "  app        Web app (gunicorn, ${HOST}:${PORT})"
    echo "  scheduler  Scraper scheduler (daemon mode by default)"
    echo "  all        All of the above"
    echo ""
    echo "Scheduler args (passed through when service=scheduler):"
    echo "  --once [YYYY-MM-DD]  Run one scrape then exit (date optional)"
    echo "  --analyze            Batch AI analysis for pending notices"
    echo ""
    echo "Examples:"
    echo "  $0 start                              # Start all services"
    echo "  $0 start app                           # Start web only"
    echo "  $0 start scheduler                     # Start scheduler daemon"
    echo "  $0 start scheduler --once              # One-shot scrape (foreground)"
    echo "  $0 start scheduler --once 2026-01-01   # Scrape from date"
    echo "  $0 start scheduler --analyze           # Batch AI analysis"
    echo "  $0 restart scheduler                   # Restart scheduler daemon"
    echo "  $0 status                              # Check running status"
    echo "  $0 logs scheduler                      # Tail scheduler log"
    echo "  $0 init_db                             # Initialize database"
    echo "  $0 migrate_db                          # Run database migrations"
    echo "  PORT=8000 $0 start app                 # Start on custom port"
    echo "  $0 debug                               # Flask debug (foreground)"
}

CMD="${1:-}"
shift 2>/dev/null || true
case "$CMD" in
    start)      do_start "${1:-all}" "${@:2}"  ;;
    stop)       do_stop "${1:-all}"             ;;
    restart)    do_restart "${1:-all}"          ;;
    status)     show_status                     ;;
    logs)       show_logs "${1:-app}"           ;;
    debug)      start_app_debug                 ;;
    init_db)    do_init_db                      ;;
    migrate_db) do_migrate_db                   ;;
    help|-h|--help) usage                        ;;
    *)          usage; exit 1                   ;;
esac
