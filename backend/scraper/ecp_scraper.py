"""
国家电网ECP电子商务平台公告抓取模块

API基地址: https://ecp.sgcc.com.cn/ecp2.0/ecpwcmcore/
主要接口:
  - POST /index/noteList       公告列表(分页)
  - POST /index/getNoticeBid   招标/采购公告详情
  - POST /index/getChangeBid   变更公告详情
  - POST /index/getNoticeWin   中标/成交公告详情
  - POST /index/getNoticeWaste 废旧物资处置详情
  - POST /index/getDoc         综合公告详情
  - POST /index/getFile        附件列表
  - GET  /index/downLoad       文件下载
"""

import logging
import os
import threading
import time
from datetime import datetime

import requests

logger = logging.getLogger(__name__)

# doctype → 详情API路径(全量映射, 实际启用的类型由配置 allowed_doc_types 控制)
DETAIL_API_MAP = {
    'doci-bid':    '/index/getNoticeBid',
    'doci-change': '/index/getChangeBid',
    'doci-win':    '/index/getNoticeWin',
    'doci-waste':  '/index/getNoticeWaste',
    'doc-com':     '/index/getDoc',
    'doc-spec':    '/index/getDoc',
}


def _parse_datetime(value):
    """解析API返回的日期时间字符串"""
    if not value:
        return None
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d'):
        try:
            return datetime.strptime(value, fmt)
        except (ValueError, TypeError):
            continue
    return None


def _parse_start_datetime(value):
    """解析抓取起点，支持日期、日期时间或 datetime。"""
    if isinstance(value, datetime):
        return value.replace(tzinfo=None)
    if not value:
        return None
    normalized = str(value).strip().replace('/', '-')
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d'):
        try:
            return datetime.strptime(normalized, fmt)
        except ValueError:
            continue
    raise ValueError(f'无效的抓取起始时间: {value}')


class EcpScraper:
    """国家电网ECP公告抓取器"""

    def __init__(self, config):
        self.base_url = config['base_url']
        self.page_size = config['page_size']
        self.download_dir = config['download_dir']
        self.initial_start_date = config['initial_start_date']
        self.menu_pages = config['menu_pages']
        self.request_interval = config.get('request_interval', 0.5)
        self.allowed_doc_types = set(config.get('allowed_doc_types', ['doci-bid']))
        self.allowed_purchase_types = set(config.get('allowed_purchase_types', ['物资']))

        self.session = requests.Session()
        self.session.headers.update({
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Referer': 'https://ecp.sgcc.com.cn/ecp2.0/portal/',
            'Origin': 'https://ecp.sgcc.com.cn',
        })
        # 禁用SSL验证(该站点证书偶发问题)
        self.session.verify = False

    def _post(self, path, data):
        """发送POST请求并返回解析后的JSON"""
        url = self.base_url + path
        try:
            resp = self.session.post(url, json=data, timeout=30)
            resp.raise_for_status()
            result = resp.json()
            if not result.get('successful'):
                hint = result.get('resultHint', '未知错误')
                logger.warning("API返回失败: %s -> %s", path, hint)
                return None
            return result.get('resultValue')
        except requests.RequestException as e:
            logger.error("请求异常: %s -> %s", path, e)
            return None

    def _throttle(self):
        """请求限速(可被Ctrl+C中断)"""
        evt = threading.Event()
        evt.wait(timeout=self.request_interval)

    # ----------------------------------------------------------------
    # 列表接口
    # ----------------------------------------------------------------

    def fetch_notice_list(self, page, menu_id, size=None):
        """
        获取公告列表(单页)

        Args:
            page: 页码(从1开始)
            menu_id: 菜单ID(决定招标/采购公告页)
            size: 每页数量

        Returns:
            (noteList, total_count) 或 (None, 0)
        """
        params = {
            'index': page,
            'size': size or self.page_size,
            'firstPageMenuId': menu_id,
        }
        rv = self._post('/index/noteList', params)
        if rv is None:
            return None, 0
        return rv.get('noteList', []), rv.get('count', 0)

    # ----------------------------------------------------------------
    # 详情接口
    # ----------------------------------------------------------------

    def fetch_notice_detail(self, notice_id, doc_type):
        """
        根据doctype获取公告详情

        Args:
            notice_id: 公告ID
            doc_type: 文档类型(doci-bid/doci-change/doci-win等)

        Returns:
            dict: 详情数据, 不同doctype返回结构不同
        """
        api_path = DETAIL_API_MAP.get(doc_type)
        if not api_path:
            logger.warning("未知doctype: %s, notice_id: %s", doc_type, notice_id)
            return None
        return self._post(api_path, notice_id)

    # ----------------------------------------------------------------
    # 文件下载
    # ----------------------------------------------------------------

    def download_bid_file(self, notice_id, save_path, online_bid_notice_id=None):
        """
        通过 downLoadBid 接口下载公告文件(所有公告都有)

        Args:
            notice_id: 公告 PURPRJ_NOTICE_DET_ID（noticeDetId 参数）
            save_path: 保存路径(不含文件名, 文件名从响应头提取)
            online_bid_notice_id: ONLINE_BID_NOTICE_ID（noticeId 参数）；
                                  None 时回退到 notice_id（兼容旧数据）

        Returns:
            str: 实际保存的文件路径, 失败返回None
        """
        nid = online_bid_notice_id or notice_id
        # 子文档（ONLINE_BID_NOTICE_ID != notice_id）需要 noticeDetId=notice_id;
        # 普通公告（两者相同）noticeDetId 留空，否则 ECP 返回空 ZIP
        det_id = notice_id if (online_bid_notice_id and online_bid_notice_id != notice_id) else ''
        url = f"{self.base_url}/index/downLoadBid?noticeId={nid}&noticeDetId={det_id}"
        try:
            resp = self.session.get(url, timeout=120, stream=True)
            resp.raise_for_status()

            # 从Content-Disposition提取文件名
            cd = resp.headers.get('Content-Disposition', '')
            file_name = None
            if 'filename=' in cd:
                import urllib.parse
                raw_name = cd.split('filename=')[-1].strip(' "\'')
                file_name = urllib.parse.unquote(raw_name)
            if not file_name:
                file_name = f'{notice_id}.zip'

            # 清理文件名中的非法字符
            for ch in r'\/:*?"<>|':
                file_name = file_name.replace(ch, '_')

            os.makedirs(save_path, exist_ok=True)
            full_path = os.path.join(save_path, file_name)

            total_written = 0
            with open(full_path, 'wb') as f:
                for chunk in resp.iter_content(chunk_size=8192):
                    if chunk:
                        f.write(chunk)
                        total_written += len(chunk)

            if total_written == 0:
                logger.warning("公告文件为空: noticeId=%s", notice_id)
                os.remove(full_path)
                return None

            logger.info("公告文件下载成功: %s (%d bytes)", full_path, total_written)
            return full_path
        except Exception as e:
            logger.error("公告文件下载失败: noticeId=%s -> %s", notice_id, e)
            return None

    def download_extra_files(self, notice_id, save_dir):
        """
        下载公告的额外附件(通过getFile接口, 部分公告有)

        Returns:
            list: 下载成功的文件路径列表
        """
        rv = self._post('/index/getFile', notice_id)
        if rv is None:
            return []
        files = rv.get('files', [])
        if not files:
            return []

        downloaded = []
        for f in files:
            file_id = f.get('firstPageFileId') or f.get('fileId')
            if not file_id:
                continue
            file_name = f.get('fileName') or f.get('attachName') or f'{file_id}'
            for ch in r'\/:*?"<>|':
                file_name = file_name.replace(ch, '_')
            file_path = os.path.join(save_dir, file_name)
            if os.path.exists(file_path):
                downloaded.append(file_path)
                continue
            url = f"{self.base_url}/index/downLoad?fileId={file_id}&a=b"
            try:
                resp = self.session.get(url, timeout=60, stream=True)
                resp.raise_for_status()
                os.makedirs(save_dir, exist_ok=True)
                total = 0
                with open(file_path, 'wb') as fp:
                    for chunk in resp.iter_content(chunk_size=8192):
                        if chunk:
                            fp.write(chunk)
                            total += len(chunk)
                if total > 0:
                    downloaded.append(file_path)
                else:
                    os.remove(file_path)
            except Exception as e:
                logger.warning("附件下载失败: fileId=%s -> %s", file_id, e)
        return downloaded

    # ----------------------------------------------------------------
    # 数据解析
    # ----------------------------------------------------------------

    def _parse_list_item(self, item):
        """从列表项提取基础字段"""
        return {
            'notice_id': item.get('id'),
            'project_code': item.get('code'),
            'notice_type': item.get('noticeType'),
            'doc_type': item.get('doctype'),
            'publish_org_name': item.get('publishOrgName'),
            'publish_time': _parse_datetime(item.get('noticePublishTime')),
            'org_id': item.get('orgId'),
            'first_page_doc_id': item.get('firstPageDocId'),
            'first_page_menu_id': item.get('firstPageMenuId'),
            'project_name': item.get('title'),
        }

    def _parse_bid_detail(self, detail):
        """解析招标/采购公告详情(getNoticeBid返回)"""
        notice = detail.get('notice') or {}
        return {
            'project_code': notice.get('PURPRJ_CODE'),
            'project_name': notice.get('PURPRJ_NAME'),
            'notice_type_name': notice.get('NOTICE_TYPE_NAME'),
            'project_status': notice.get('PURPRJ_STATUS'),
            'purchase_type': notice.get('PUR_TYPE_NAME'),
            'project_intro': notice.get('PRJ_INTRODUCE'),
            'bid_org': notice.get('BID_ORG'),
            'bid_agent': notice.get('BID_AGT'),
            'bid_agent_addr': notice.get('BID_AGT_ADDR'),
            'publish_time': _parse_datetime(notice.get('PUB_TIME')),
            'bid_doc_sell_start': _parse_datetime(notice.get('BIDBOOK_SELL_BEGIN_TIME')),
            'bid_doc_sell_end': _parse_datetime(notice.get('BIDBOOK_BUY_END_TIME')),
            'open_bid_time': _parse_datetime(notice.get('OPENBID_TIME')),
            'open_bid_addr': notice.get('OPENBID_ADDR'),
            'contact': notice.get('CONTACT'),
            'tel': notice.get('TEL'),
            'email': notice.get('E_MAIL'),
            'impl_mode': notice.get('IMPL_MODE'),
            'pay_mode_name': notice.get('PAY_MODE_NAME'),
            'notice_type': notice.get('NOTICE_TYPE'),
            'publish_org_name': notice.get('PUBLISH_ORG_NAME'),
            'online_bid_notice_id': notice.get('ONLINE_BID_NOTICE_ID'),  # 下载用的父级 noticeId
        }

    def _parse_change_detail(self, detail):
        """解析变更公告详情(getChangeBid返回)"""
        chg = detail.get('chgNotice') or {}
        orig = detail.get('origNotice') or {}
        # 变更公告的基础信息取自chgNotice, 部分字段回退到origNotice
        return {
            'project_code': chg.get('PURPRJ_CODE') or orig.get('PURPRJ_CODE'),
            'project_name': chg.get('PURPRJ_NAME') or orig.get('PURPRJ_NAME'),
            'notice_type_name': chg.get('NOTICE_TYPE_NAME') or orig.get('NOTICE_TYPE_NAME') or '变更公告',
            'project_status': chg.get('PURPRJ_STATUS'),
            'purchase_type': chg.get('PUR_TYPE_NAME') or orig.get('PUR_TYPE_NAME'),
            'bid_org': chg.get('BID_ORG') or orig.get('BID_ORG'),
            'bid_agent': chg.get('BID_AGT') or orig.get('BID_AGT'),
            'bid_agent_addr': chg.get('BID_AGT_ADDR') or orig.get('BID_AGT_ADDR'),
            'publish_org_name': chg.get('PUBLISH_ORG_NAME') or orig.get('PUBLISH_ORG_NAME'),
            'publish_time': _parse_datetime(chg.get('PUB_TIME') or orig.get('PUB_TIME')),
            'bid_doc_sell_start': _parse_datetime(chg.get('BIDBOOK_SELL_BEGIN_TIME') or orig.get('BIDBOOK_SELL_BEGIN_TIME')),
            'bid_doc_sell_end': _parse_datetime(chg.get('BIDBOOK_BUY_END_TIME') or orig.get('BIDBOOK_BUY_END_TIME')),
            'open_bid_time': _parse_datetime(chg.get('OPENBID_TIME') or orig.get('OPENBID_TIME')),
            'open_bid_addr': chg.get('OPENBID_ADDR') or orig.get('OPENBID_ADDR'),
            'change_content': chg.get('CHG_NOTICE_CONT'),
            'contact': chg.get('CONTACT') or orig.get('CONTACT'),
            'tel': chg.get('TEL') or orig.get('TEL'),
            'email': chg.get('E_MAIL') or orig.get('E_MAIL'),
            'impl_mode': chg.get('IMPL_MODE') or orig.get('IMPL_MODE'),
            'pay_mode_name': chg.get('PAY_MODE_NAME') or orig.get('PAY_MODE_NAME'),
            'notice_type': chg.get('NOTICE_TYPE') or orig.get('NOTICE_TYPE'),
        }

    def _parse_win_detail(self, detail):
        """解析中标/成交公告详情(getNoticeWin返回)"""
        notice = detail.get('notice') or {}
        return {
            'project_name': notice.get('TITLE'),
            'win_content': notice.get('CONT'),
            'publish_time': _parse_datetime(notice.get('PUB_TIME')),
            'bid_org': notice.get('bidOrgName'),
            'bid_agent': notice.get('bidagtName'),
            'publish_org_name': notice.get('ORG_NAME'),
            'notice_type_name': '中标公告',
        }

    def parse_detail(self, doc_type, detail):
        """根据doctype分派到对应解析方法"""
        if detail is None:
            return {}
        if doc_type == 'doci-bid':
            return self._parse_bid_detail(detail)
        elif doc_type == 'doci-change':
            return self._parse_change_detail(detail)
        elif doc_type == 'doci-win':
            return self._parse_win_detail(detail)
        else:
            # 通用回退: 尝试从notice或doc中提取
            notice = detail.get('notice', detail.get('doc', {}))
            return {
                'project_name': notice.get('TITLE') or notice.get('title'),
                'publish_time': _parse_datetime(notice.get('PUB_TIME')),
            }

    # ----------------------------------------------------------------
    # 文件处理
    # ----------------------------------------------------------------

    def _build_file_save_dir(self, publish_date, notice_type_name, project_code):
        """
        构建文件保存目录:
        {download_dir}/{publish_date}/{公告类型}/{project_code}/
        """
        date_str = publish_date.strftime('%Y-%m-%d') if publish_date else 'unknown'
        code = project_code or 'unknown'
        # 清理文件名中的非法字符
        for ch in r'\/:*?"<>|':
            code = code.replace(ch, '_')
        type_name = notice_type_name or '公告'
        return os.path.join(self.download_dir, date_str, type_name, code)

    def download_notice_files(self, notice_id, publish_date, notice_type_name, project_code,
                              online_bid_notice_id=None):
        """
        下载公告文件(通过downLoadBid)和额外附件(通过getFile+downLoad)

        Returns:
            str: 文件保存目录路径, 无文件返回None
        """
        save_dir = self._build_file_save_dir(publish_date, notice_type_name, project_code)

        # 1. 下载公告文件(每个公告都有)
        bid_file = self.download_bid_file(notice_id, save_dir, online_bid_notice_id)

        # 2. 下载额外附件(部分公告有)
        self._throttle()
        extra_files = self.download_extra_files(notice_id, save_dir)

        if bid_file or extra_files:
            return save_dir
        return None

    # ----------------------------------------------------------------
    # 抓取主流程
    # ----------------------------------------------------------------

    def scrape_page(self, menu_id, db_session, Notice, stop_date, existing_ids):
        """
        抓取指定菜单页面的所有公告

        遍历公告列表直到 publish_time < stop_date 为止。
        已存在于 existing_ids 中的公告会跳过，不会重复下载。

        Args:
            menu_id: 菜单ID
            db_session: SQLAlchemy数据库会话
            Notice: Notice模型类
            stop_date: 停止日期(publish_time早于此日期则停止)
            existing_ids: 已存在的notice_id集合(跳过不处理)

        Returns:
            int: 新增记录数
        """
        page = 1
        total_saved = 0
        total_skipped = 0
        should_stop = False

        while not should_stop:
            self._throttle()
            note_list, total_count = self.fetch_notice_list(page, menu_id)
            if not note_list:
                logger.info("页面 %s 第%d页无数据，结束", menu_id, page)
                break

            logger.info("页面 %s 第%d页: 获取%d条, 总计%d条",
                        menu_id, page, len(note_list), total_count)

            for item in note_list:
                base_data = self._parse_list_item(item)
                nid = base_data['notice_id']
                pub_time = base_data['publish_time']

                # 停止条件: 发布日期早于起始日期
                if stop_date and pub_time and pub_time < stop_date:
                    logger.info("到达截止日期 %s, 停止抓取", stop_date)
                    should_stop = True
                    break

                # 跳过已存在的记录
                if nid in existing_ids:
                    total_skipped += 1
                    continue

                # 只处理白名单中的doctype
                doc_type = base_data['doc_type']
                if doc_type not in self.allowed_doc_types:
                    total_skipped += 1
                    continue
                self._throttle()
                detail = self.fetch_notice_detail(nid, doc_type)
                detail_data = self.parse_detail(doc_type, detail)

                # 只处理允许的采购类型
                purchase_type = detail_data.get('purchase_type') or ''
                if purchase_type not in self.allowed_purchase_types:
                    total_skipped += 1
                    logger.debug("跳过非物资公告: noticeId=%s, purchase_type=%s", nid, purchase_type)
                    continue

                # 合并数据(详情覆盖列表基础数据)
                record_data = {**base_data, **detail_data}

                # 下载文件
                self._throttle()
                file_dir = self.download_notice_files(
                    nid,
                    record_data.get('publish_time'),
                    record_data.get('notice_type_name'),
                    record_data.get('project_code'),
                    online_bid_notice_id=record_data.get('online_bid_notice_id'),
                )
                if file_dir:
                    record_data['file_path'] = file_dir

                # 保存到数据库
                notice = Notice(**record_data)
                db_session.add(notice)
                existing_ids.add(nid)
                total_saved += 1

                # 每20条提交一次
                if total_saved % 20 == 0:
                    db_session.commit()
                    logger.info("已保存 %d 条, 跳过 %d 条", total_saved, total_skipped)

            page += 1

        # 最终提交
        db_session.commit()
        logger.info("页面 %s 完成: 新增 %d 条, 跳过 %d 条", menu_id, total_saved, total_skipped)
        return total_saved

    def run(self, db_session, Notice, start_date=None):
        """
        执行抓取: 从最新公告开始，直到 publish_time < start_date。
        已存在于数据库中的公告自动跳过。

        Args:
            db_session: SQLAlchemy数据库会话
            Notice: Notice模型类
            start_date: 起始日期/时间或 datetime，为None时使用配置的initial_start_date
        """
        start_value = start_date or self.initial_start_date
        stop_date = _parse_start_datetime(start_value)
        logger.info("抓取范围: %s 至今", stop_date.strftime('%Y-%m-%d %H:%M:%S'))

        # 查询所有已存在的notice_id
        all_existing = db_session.query(Notice.notice_id).all()
        existing_ids = {row[0] for row in all_existing}
        logger.info("数据库已有 %d 条记录, 将自动跳过", len(existing_ids))

        total = 0
        for mp in self.menu_pages:
            menu_id = mp['menu_id']
            name = mp['name']
            logger.info("===== 开始抓取: %s (menuId=%s) =====", name, menu_id)
            count = self.scrape_page(menu_id, db_session, Notice, stop_date, existing_ids)
            logger.info("===== %s 完成: 新增 %d 条 =====", name, count)
            total += count

        return total
