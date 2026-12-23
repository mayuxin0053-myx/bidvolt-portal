"""
定时抓取调度器

使用APScheduler实现每天定时抓取。
可作为独立进程运行，也可集成到Flask应用中。

用法:
    # 独立运行(推荐)
    python -m scraper.scheduler

    # 手动触发一次抓取, 指定起始日期
    python -m scraper.scheduler --once 2026-01-01
"""

import argparse
from contextlib import contextmanager
import logging
import os
import warnings
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from apscheduler.schedulers.blocking import BlockingScheduler

# 禁用SSL警告
warnings.filterwarnings('ignore', message='Unverified HTTPS request')

# 使用统一日志框架
from app.config import LOG_CONFIG, setup_logging
setup_logging('scheduler')
logger = logging.getLogger(__name__)

SCRAPE_JOB_NAME = 'ecp_notice'
FIRST_RUN_LOOKBACK_DAYS = 30
BEIJING_TZ = ZoneInfo('Asia/Shanghai')


def is_scraper_enabled(env=None) -> bool:
    """检查是否允许启动标讯抓取调度器。

    - 若显式设置了 ENABLE_SCRAPER=0/false/no/off，返回 False（防止 Web 容器误启爬虫）；
    - 若显式设置了 ENABLE_SCRAPER=1/true/yes/on，返回 True；
    - 未设置环境变量时，直接运行本模块默认返回 True 以保持手工 CLI 向后兼容。
    """
    env_map = os.environ if env is None else env
    raw = env_map.get('ENABLE_SCRAPER')
    if raw is None or str(raw).strip() == '':
        return True
    return str(raw).strip().lower() in ('1', 'true', 'yes', 'on')


@contextmanager
def acquire_scraper_lock(lock_path: str | None = None):
    """单点标讯采集文件锁，杜绝同宿主机/共享卷内并发启动多个调度器。"""
    target = (
        lock_path
        or os.environ.get('SCRAPER_LOCK_FILE')
        or os.path.join(LOG_CONFIG['dir'], 'ecp_scraper.lock')
    )
    parent = os.path.dirname(os.path.abspath(target))
    if parent:
        os.makedirs(parent, exist_ok=True)

    fh = open(target, 'a+b')
    locked = False
    try:
        if os.name == 'nt':
            import msvcrt
            fh.seek(0)
            try:
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                locked = True
            except OSError as exc:
                raise RuntimeError(f'已有另一个标讯调度器实例持有锁: {target}') from exc
        else:
            import fcntl
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except OSError as exc:
                raise RuntimeError(f'已有另一个标讯调度器实例持有锁: {target}') from exc

        fh.seek(0)
        fh.truncate()
        fh.write(f'{os.getpid()}\n'.encode('ascii'))
        fh.flush()
        yield target
    finally:
        if locked:
            try:
                if os.name == 'nt':
                    import msvcrt
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
        fh.close()


def _get_resume_start(now_utc=None):
    """读取成功抓取检查点；首次运行从当前时间往前 30 天。"""
    from app.models import ScrapeState
    from app.utils.time_helpers import utc_to_cn

    state = ScrapeState.query.filter_by(job_name=SCRAPE_JOB_NAME).first()
    if state:
        start = utc_to_cn(state.last_completed_at).replace(tzinfo=None)
        logger.info("读取抓取检查点: %s", start.strftime('%Y-%m-%d %H:%M:%S'))
        return start

    now_utc = now_utc or datetime.utcnow()
    start = utc_to_cn(now_utc).replace(tzinfo=None) - timedelta(
        days=FIRST_RUN_LOOKBACK_DAYS,
    )
    logger.info(
        "未找到抓取检查点，首次运行回溯 %d 天: %s",
        FIRST_RUN_LOOKBACK_DAYS,
        start.strftime('%Y-%m-%d %H:%M:%S'),
    )
    return start


def _save_scrape_checkpoint(completed_at):
    """保存最近一次成功完成公告抓取的 UTC 时间。"""
    from app import db
    from app.models import ScrapeState

    state = ScrapeState.query.filter_by(job_name=SCRAPE_JOB_NAME).first()
    if state is None:
        state = ScrapeState(
            job_name=SCRAPE_JOB_NAME,
            last_completed_at=completed_at,
        )
        db.session.add(state)
    else:
        state.last_completed_at = completed_at
    db.session.commit()
    logger.info("抓取检查点已更新: %s UTC", completed_at.strftime('%Y-%m-%d %H:%M:%S'))


def run_scrape_job(start_date=None, use_checkpoint=False):
    """执行一次抓取任务"""
    from datetime import datetime as _dt
    from app import create_app, db
    from app.models import Notice
    from app.config import SCRAPER_CONFIG, WECOM_CONFIG
    from app.notifier import WeCom
    from scraper.ecp_scraper import EcpScraper

    logger.info("========== 开始抓取任务 ==========")
    app = create_app()
    scraper = EcpScraper(SCRAPER_CONFIG)
    wecom = WeCom(WECOM_CONFIG)
    job_start = _dt.utcnow()

    try:
        with app.app_context():
            effective_start = _get_resume_start() if use_checkpoint else start_date
            total = scraper.run(db.session, Notice, start_date=effective_start)
            logger.info("========== 抓取完成: 共处理 %d 条 ==========", total)
            _save_scrape_checkpoint(_dt.utcnow())

            # 企业微信：新公告通知
            if total > 0:
                new_notices = (
                    Notice.query
                    .filter(Notice.created_at >= job_start)
                    .order_by(Notice.id.desc())
                    .all()
                )
                wecom.notify_scrape_done(new_notices)

            # 自动扫描（程序化提取分标/分包，不调LLM）
            from app.analyzer import scan_all_pending
            scanned, scan_total = scan_all_pending()
            if scan_total:
                logger.info("========== 自动扫描完成: %d/%d 条 ==========", scanned, scan_total)
                wecom.notify_scan_done(scanned, scan_total)

            # 自动分析未分析的公告（调LLM）
            from app.routes.analysis import auto_analyze_pending_notices
            analyze_start = _dt.utcnow()
            analyzed = auto_analyze_pending_notices()
            if analyzed:
                logger.info("========== 自动分析完成: %d 条 ==========", analyzed)
                wecom.notify_analyze_done(analyzed)

                # 精确匹配通知：可配置公告类型 + 采购类型 + 代理商关键词
                from app.models import BidRequirement, Notice
                from sqlalchemy import or_
                bidder_kws = wecom.agent_match_bidder_keywords
                if bidder_kws:
                    kw_filter = or_(*[
                        BidRequirement.bidder_type.like(f'%{kw}%')
                        for kw in bidder_kws
                    ])
                    agent_reqs = (
                        BidRequirement.query
                        .filter(
                            BidRequirement.created_at >= analyze_start,
                            kw_filter,
                        )
                        .all()
                    )
                else:
                    # 无关键词限制，取本次全部分析结果
                    agent_reqs = (
                        BidRequirement.query
                        .filter(BidRequirement.created_at >= analyze_start)
                        .all()
                    )
                if agent_reqs:
                    notice_lot_counts: dict = {}
                    for req in agent_reqs:
                        notice_lot_counts[req.notice_id] = notice_lot_counts.get(req.notice_id, 0) + 1
                    matches = []
                    for nid, lot_count in notice_lot_counts.items():
                        n = Notice.query.get(nid)
                        if not n:
                            continue
                        # 只包含本次任务新抓取的公告
                        if n.created_at < job_start:
                            continue
                        # 公告类型过滤（包含匹配）
                        ntypes = wecom.agent_match_notice_types
                        if ntypes and not any(t in (n.notice_type_name or '') for t in ntypes):
                            continue
                        # 采购类型过滤（精确匹配）
                        ptypes = wecom.agent_match_purchase_types
                        if ptypes and n.purchase_type not in ptypes:
                            continue
                        matches.append({'notice': n, 'lot_count': lot_count})
                    if matches:
                        logger.info("精确匹配: 找到 %d 条可投标公告", len(matches))
                        wecom.notify_agent_match_done(matches)
    except KeyboardInterrupt:
        logger.info("抓取任务被用户中断")
        raise
    except Exception as e:
        logger.error("抓取任务异常: %s", e, exc_info=True)


def _run_redownload(notice_id):
    """强制重新下载指定公告文件并重新扫描。"""
    import shutil
    from app import create_app, db
    from app.models import Notice
    from app.config import SCRAPER_CONFIG
    from scraper.ecp_scraper import EcpScraper
    from app.analyzer.scanner import scan_notice

    app = create_app()
    scraper = EcpScraper(SCRAPER_CONFIG)

    with app.app_context():
        notice = Notice.query.filter_by(notice_id=notice_id).first()
        if not notice:
            logger.error('notice_id=%s 不存在', notice_id)
            return

        logger.info('重新下载: notice_id=%s project_code=%s', notice_id, notice.project_code)

        # 先下载（download_notice_files 写入自己的目标目录），再检查内容，最后才删除旧目录
        old_path = notice.file_path

        try:
            file_dir = scraper.download_notice_files(
                notice_id,
                notice.publish_time,
                notice.notice_type_name,
                notice.project_code,
                online_bid_notice_id=notice.online_bid_notice_id,
            )
        except Exception as e:
            logger.error('下载异常: %s', e)
            return

        if not file_dir:
            logger.error('下载失败或无文件: notice_id=%s，旧文件已保留', notice_id)
            return

        # 下载成功：检查是否真实有内容（非空 ZIP）
        has_real_file = False
        for fname in os.listdir(file_dir):
            fpath = os.path.join(file_dir, fname)
            if os.path.getsize(fpath) > 100:  # >100 bytes 才算有效
                has_real_file = True
                break
        if not has_real_file:
            logger.error('下载的文件全部为空（可能已过截止日），旧文件已保留: %s', old_path)
            # 删除新下载的空目录（如果不同于旧目录）
            if file_dir != old_path:
                shutil.rmtree(file_dir, ignore_errors=True)
            return

        # 替换旧目录
        if old_path and os.path.isdir(old_path) and old_path != file_dir:
            logger.info('清空旧目录: %s', old_path)
            shutil.rmtree(old_path)

        # 更新 file_path
        if notice.file_path != file_dir:
            notice.file_path = file_dir
            db.session.commit()
            logger.info('file_path 已更新: %s', file_dir)

        # 列出下载文件
        for fname in os.listdir(file_dir):
            fsize = os.path.getsize(os.path.join(file_dir, fname))
            logger.info('  下载文件: %s  (%d bytes)', fname, fsize)

        # 重新扫描
        logger.info('开始重新扫描...')
        try:
            cache = scan_notice(notice)
            logger.info('扫描完成: lot_count=%s status=%s', cache.lot_count, cache.scan_status)
        except Exception as e:
            logger.error('扫描失败: %s', e, exc_info=True)


def main():
    parser = argparse.ArgumentParser(description='ECP公告抓取调度器')
    parser.add_argument('--once', metavar='YYYY-MM-DD', nargs='?', const='',
                        help='执行一次抓取后退出, 可指定起始日期(默认用配置值, 支持 YYYY-MM-DD 或 YYYY/MM/DD 格式)')
    parser.add_argument('--scan', action='store_true',
                        help='程序化扫描所有未扫描的公告（提取分标/分包，不调LLM）')
    parser.add_argument('--analyze', action='store_true',
                        help='AI 批量分析所有未分析的公告')
    parser.add_argument('--redownload', metavar='NOTICE_ID', type=int,
                        help='强制重新下载指定 notice_id 的文件并重新扫描')
    args = parser.parse_args()

    if args.redownload:
        _run_redownload(args.redownload)
        return

    if args.scan:
        from app import create_app
        from app.analyzer import scan_all_pending
        app = create_app()
        logger.info("========== 开始批量扫描 ==========")
        with app.app_context():
            scanned, total = scan_all_pending()
        logger.info("========== 扫描完成: %d/%d 条 ==========", scanned, total)
        return

    if args.analyze:
        from app import create_app
        from app.routes.analysis import auto_analyze_pending_notices
        app = create_app()
        logger.info("========== 开始批量 AI 分析 ==========")
        with app.app_context():
            count = auto_analyze_pending_notices()
        logger.info("========== 分析完成: %d 条 ==========", count)
        return

    if args.once is not None:
        if not is_scraper_enabled():
            logger.info("ENABLE_SCRAPER 已关闭，跳过单次抓取")
            return
        start_date = args.once if args.once else None
        logger.info("手动触发单次抓取, 起始日期: %s", start_date or '配置默认')
        with acquire_scraper_lock():
            run_scrape_job(start_date=start_date)
        return

    if not is_scraper_enabled():
        logger.info("ENABLE_SCRAPER 已关闭，标讯定时调度器不启动（请仅在 portal-scraper 单实例中启用）")
        return

    with acquire_scraper_lock():
        # 定时调度：北京时间每天 07:10、12:10、20:10 执行
        scheduler = BlockingScheduler(timezone=BEIJING_TZ)

        def incremental_job():
            """从上次成功抓取检查点继续执行。"""
            run_scrape_job(use_checkpoint=True)

        scheduler.add_job(
            incremental_job,
            trigger='cron',
            hour='7,12,20',
            minute=10,
            timezone=BEIJING_TZ,
            id='ecp_scrape',
            name='ECP公告定时增量抓取',
            misfire_grace_time=3600,
            coalesce=True,
        )

        # 启动时立即从上次成功抓取检查点执行；首次启动回溯 30 天
        logger.info("调度器启动（单实例锁已获取，时区 Asia/Shanghai），立即从上次成功抓取检查点执行...")
        try:
            run_scrape_job(use_checkpoint=True)
        except KeyboardInterrupt:
            logger.info("用户中断，退出")
            return

        logger.info("定时任务已注册: 北京时间每天 07:10、12:10、20:10 执行")
        try:
            scheduler.start()
        except (KeyboardInterrupt, SystemExit):
            logger.info("调度器已停止")


if __name__ == '__main__':
    main()
