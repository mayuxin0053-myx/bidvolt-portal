"""
Gunicorn 配置文件

生产环境由 run.sh 管理，此文件提供静态默认值。
run.sh 传入的命令行参数（bind/workers/logfiles/pid）会覆盖此处设置。

手动启动示例：
    gunicorn -c gunicorn.conf.py "app:create_app()"
"""

import os

_BASE = os.path.dirname(os.path.abspath(__file__))

# 预加载应用（在主进程里 create_app 一次后 fork 到 worker）
# 避免多个 worker 并发执行 _init_db 导致的 MySQL DDL 冲突
preload_app = True

# Worker 类型：使用 gthread 以支持长连接（如 /parse/<id>/stream SSE）
# - sync worker 的 timeout 是每个请求的处理时长上限，长连接必超时被 kill
# - gthread 的 timeout 仅检测 worker 假死（只要主循环在调度线程就不算假死）
# 单 worker 可并发 `threads` 个请求；总并发 = workers × threads
worker_class = 'gthread'
threads = 8

# Worker 超时（秒）。
# 在 gthread 下：仅检测 worker 长期无心跳（假死），不再用于单请求超时。
# SSE 生成器自身会在 10 分钟后主动 close，让客户端重连（见 parse_tasks.task_stream）。
timeout = 300

# 优雅关闭超时
graceful_timeout = 60

# Worker 退出并重启前的最大请求数（防止内存泄漏）
max_requests = 500
max_requests_jitter = 50

# 进程名（ps 显示）
proc_name = "bid-copilot"

# 控制 socket 路径（放到 logs/ 目录，避免污染项目根目录）
# 注意：标准 gunicorn 通过信号（SIGHUP/SIGTERM）管理，此变量仅作规范声明。
control_socket = os.path.join(_BASE, "logs", "gunicorn.ctl")


def post_fork(server, worker):
    """Fork 后清理 SQLAlchemy 连接池。

    preload_app=True 时 master 进程会创建 SQLAlchemy engine；
    fork 到 worker 后，worker 间共享底层 socket 会出问题
    （表现：pymysql.InternalError: Packet sequence number wrong）。
    每个 worker 启动后 dispose 继承来的连接池，使其自建新连接。

    访问 db.engine 需要 Flask app context —— 直接 db.engine.dispose()
    会抛 "RuntimeError: Working outside of application context" 然后被
    吞掉，实际什么都没做。必须先进入 app_context。
    """
    try:
        from app import db, _flask_app
        if _flask_app is None:
            worker.log.warning('post_fork: _flask_app is None, skip dispose')
            return
        with _flask_app.app_context():
            db.engine.dispose()
        worker.log.info('post_fork: SQLAlchemy pool disposed (pid=%d)', worker.pid)
    except Exception as e:
        try:
            worker.log.warning('post_fork dispose failed: %s', e)
        except Exception:
            pass
