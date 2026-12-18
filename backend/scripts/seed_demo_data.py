"""初始化本地联调用示范数据（幂等执行，仅写入既有 bid-copilot 原表原字段）。

用法：
    cd backend
    python scripts/seed_demo_data.py
"""

import json
import os
import sys
from datetime import datetime, timedelta

# 确保可以以脚本方式直接运行
BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app import create_app, db
from app.config import SCRAPER_CONFIG
from app.models import (
    BidRequirement,
    Enterprise,
    Notice,
    NoticeLot,
    NoticeLotPackage,
    NoticeScanCache,
    ROLE_ENTERPRISE_ADMIN,
    ROLE_MEMBER,
    STATUS_ACTIVE,
    User,
)


def _write_demo_attachments(notice_dir, files_dict):
    os.makedirs(notice_dir, exist_ok=True)
    for filename, content in files_dict.items():
        path = os.path.join(notice_dir, filename)
        if not os.path.exists(path):
            with open(path, 'w', encoding='utf-8') as f:
                f.write(content)


def seed_demo_data(app=None):
    app = app or create_app()
    with app.app_context():
        # 1. 示范企业与企业用户（不改动既有 admin 账号与 DEFAULT_ENTERPRISE）
        ent = Enterprise.query.filter_by(credit_code='91320100MA1YUNPING').first()
        if not ent:
            ent = Enterprise(
                credit_code='91320100MA1YUNPING',
                name='云坪电力设备示例有限公司',
                short_name='云坪电力',
                contact='张工',
                phone='13800138000',
                email='demo@yunping-elec.example',
                address='江苏省南京市江宁经济技术开发区智能电网产业园 A2 栋',
                status=STATUS_ACTIVE,
                remark='本地联调示范企业',
            )
            db.session.add(ent)
            db.session.flush()

        demo_users = [
            ('zhanggong', '张工', 'zhanggong@yunping-elec.example', 'Demo@2026', ROLE_ENTERPRISE_ADMIN),
            ('linzhou', '林舟', 'linzhou@yunping-elec.example', 'Demo@2026', ROLE_MEMBER),
        ]
        for username, name, email, pwd, role in demo_users:
            if not User.query.filter_by(username=username).first():
                u = User(
                    username=username,
                    name=name,
                    email=email,
                    role=role,
                    status=STATUS_ACTIVE,
                    enterprise_id=ent.id,
                )
                u.set_password(pwd)
                db.session.add(u)
        db.session.commit()

        # 2. 示范公告（基于未来时间窗口，保证本地联调时始终处于「进行中」可下单状态）
        now = datetime.utcnow()
        download_root = SCRAPER_CONFIG['download_dir']

        demo_notices = [
            {
                'notice_id': 2026482613,
                'project_code': '482613',
                'project_name': '国网信通中心2026年第五次物资公开招标采购招标公告',
                'notice_type': 1,
                'notice_type_name': '招标公告',
                'doc_type': 'doci-bid',
                'purchase_type': '物资',
                'pay_mode_name': '电汇 / 银行电子投标保函',
                'publish_org_name': '国家电网有限公司电子商务平台（ECP 2.0）',
                'bid_org': '国家电网有限公司信息通信中心',
                'bid_agent': '北京华联电力工程咨询有限公司',
                'bid_agent_addr': '北京市东城区安德路 65 号北京华联电力工程咨询大厦 6 层',
                'open_bid_addr': '北京市西城区白广路二条 1 号国网信通评标基地电子开标室',
                'contact': '王工、李工',
                'tel': '010-63415820',
                'email': 'zb482613@example.com',
                'publish_time': now - timedelta(days=2),
                'bid_doc_sell_start': now - timedelta(days=2),
                'bid_doc_sell_end': now + timedelta(days=12),
                'open_bid_time': now + timedelta(days=20),
                'project_intro': (
                    '1. 招标条件：本招标项目为国网信通中心2026年第五次物资公开招标采购（项目编号：482613），'
                    '招标人为国家电网有限公司信息通信中心。\n'
                    '2. 采购范围：涵盖分标 482613-2303 安全软件，含包15（终端敏感数据态势监测组件）及包16（保密检查技术完善提升软件）。\n'
                    '3. 递交方式：按标包独立编制商务、技术、报价文件并通过国网 ECP 2.0 电子签章递交。'
                ),
                'scan': {
                    'announcement_type': '招标',
                    'bid_deadline': (now + timedelta(days=20)).strftime('%Y-%m-%d 09:30'),
                    'general_qual_type': '通用6条（独立法人 + ISO9001/ISO27001 + 无不良记录）',
                    'general_qual_text': '中华人民共和国境内依法注册的独立法人；具备有效 ISO9001 及 ISO27001 认证；近三年无国家电网不良供应商处理记录。',
                    'agent_policy': '接受代理商（须原厂唯一专项授权）',
                    'agent_policy_text': '分标 482613-2303 接受制造商、代理商或集货商投标，代理商须持原厂针对本标包的唯一专项授权书；★ 强制参数负偏离否决投标。',
                },
                'lots': [
                    {
                        'lot_code': '482613-2303',
                        'lot_name': '安全软件',
                        'voltage_levels': '总部信息化软件',
                        'item_count': 26,
                        'material_categories': ['保密审查引擎组件', '数据库保密检查升级模块', '终端敏感数据态势监测组件'],
                        'bidder_type': '制造商 / 代理商 / 集货商',
                        'packages': [
                            {
                                'package_name': '包15',
                                'sub_package_code': '482613-2303-15',
                                'item_count': 10,
                                'project_units': ['省级电网公司'],
                                'delivery_start': '2027-02-01',
                                'delivery_end': '2027-10-30',
                                'req': {
                                    'material_name': '终端敏感数据态势监测组件',
                                    'bidder_type': '制造商 / 代理商',
                                    'performance_requirement': '2023年以来具备至少2项同类终端数据防泄漏或敏感数据监测软件销售业绩',
                                    'license_requirement': '具备计算机软件著作权登记证书，适配国产化服务器操作系统',
                                    'test_report_requirement': '敏感文件识别率≥98.5%、CPU峰值占用≤5%、SM4传输加密第三方检测报告',
                                    'qualification_requirement': 'ISO9001 / ISO27001 体系认证；代理商须附原厂唯一专项授权书',
                                    'other_requirement': '最高限价220万元（超限价否决）；质保36个月',
                                },
                            },
                            {
                                'package_name': '包16',
                                'sub_package_code': '482613-2303-16',
                                'item_count': 16,
                                'project_units': ['国家电网公司总部'],
                                'delivery_start': '2027-02-01',
                                'delivery_end': '2027-12-31',
                                'req': {
                                    'material_name': '保密检查技术完善提升软件',
                                    'bidder_type': '制造商 / 代理商 / 集货商',
                                    'performance_requirement': '2023年以来具备同类保密检查或数据安全防护软件销售业绩（附合同及终验单）',
                                    'license_requirement': '核心软件著作权登记证书、商用密码合规及国产软硬件适配证明',
                                    'test_report_requirement': '满足4项★强制参数（SM2/SM3/SM4全链路、涉密检出率≥99.2%、国产库毫秒级扫描、千万级日志无损汇聚）',
                                    'qualification_requirement': 'ISO9001 / ISO27001 认证；代理商/集货商须附原厂针对包16唯一专项授权书',
                                    'other_requirement': '最高限价350万元（超限价否决）；★条款任一负偏离直接否决',
                                },
                            },
                        ],
                    }
                ],
                'attachments': {
                    '482613_招标公告正文与采购需求一览表.txt': (
                        '国网信通中心2026年第五次物资公开招标采购招标公告\n'
                        '项目编号：482613\n'
                        '分标 482613-2303 安全软件：\n'
                        '  - 包15：终端敏感数据态势监测组件 10套，最高限价220万元\n'
                        '  - 包16：保密检查技术完善提升软件（14套引擎+2套数据库模块），最高限价350万元\n'
                        '注：正式完整招标文件（含技术规范书与工程量清单）请插入国网 UKey 通过下载助手获取。'
                    ),
                    '482613-2303_专用资质业绩要求摘要.txt': (
                        '482613-2303 专用资质与否决条款摘要：\n'
                        '1. 允许制造商、代理商或集货商投标（代理商须持原厂唯一授权）；\n'
                        '2. 4项★强制技术参数须全部满足并提供权威第三方检测报告；\n'
                        '3. 报价不得超过对应标包最高投标限价。'
                    ),
                },
            },
            {
                'notice_id': 2026101001,
                'project_code': 'SGCC-JS-2026-18',
                'project_name': '国网江苏省电力有限公司2026年第二批配网物资协议库存招标采购项目',
                'notice_type': 1,
                'notice_type_name': '招标公告',
                'doc_type': 'doci-bid',
                'purchase_type': '物资',
                'pay_mode_name': '电汇 / 银行电子保函',
                'publish_org_name': '国家电网有限公司电子商务平台（ECP 2.0）',
                'bid_org': '国网江苏省电力有限公司',
                'bid_agent': '国网江苏电力物资招标代理中心',
                'bid_agent_addr': '江苏省南京市建邺区奥体大街 9 号国网江苏物资大厦 12 层',
                'open_bid_addr': '南京市鼓楼区上海路 215 号国网江苏评标基地三楼电子开标室',
                'contact': '周工、陈工',
                'tel': '025-85086218',
                'email': 'sgcc_js_demo@example.com',
                'publish_time': now - timedelta(days=3),
                'bid_doc_sell_start': now - timedelta(days=3),
                'bid_doc_sell_end': now + timedelta(days=9),
                'open_bid_time': now + timedelta(days=18),
                'project_intro': (
                    '本次采购涵盖分标01「配电自动化终端及一二次融合成套设备」，下设包01（配电自动化终端 18 套）、'
                    '包02（通信接入终端 12 台），供货覆盖江苏省内各地市中心库及现场联调。'
                ),
                'scan': {
                    'announcement_type': '招标',
                    'bid_deadline': (now + timedelta(days=18)).strftime('%Y-%m-%d 10:00'),
                    'general_qual_type': '通用5条（独立法人 + ISO三体系）',
                    'general_qual_text': '具备有效期内 ISO9001/14001/45001 体系认证，近三年无电网不良供应商记录。',
                    'agent_policy': '核心终端仅接受制造商',
                    'agent_policy_text': '核心配电自动化终端（DTU/FTU）须由原厂制造商投标；配套 12kV 真空断路器本体可持原厂唯一专项授权书配套。',
                },
                'lots': [
                    {
                        'lot_code': 'SGCC-JS-2026-18-01',
                        'lot_name': '配电自动化终端及一二次融合成套设备',
                        'voltage_levels': '10kV / 12kV',
                        'item_count': 30,
                        'material_categories': ['配电自动化终端(DTU/FTU)', '12kV一二次融合柱上断路器', '配网通信接入终端'],
                        'bidder_type': '制造商',
                        'packages': [
                            {
                                'package_name': '包01',
                                'sub_package_code': 'JS18-01-01',
                                'item_count': 18,
                                'project_units': ['国网南京供电公司', '国网苏州供电公司'],
                                'delivery_start': '2027-01-15',
                                'delivery_end': '2027-04-30',
                                'req': {
                                    'material_name': '配电自动化终端（含一二次融合柱上断路器成套）',
                                    'bidder_type': '制造商',
                                    'performance_requirement': '2023年以来不少于3项10kV/12kV配电自动化终端已验收业绩',
                                    'license_requirement': '内置国网安全加密芯片接口符合配电自动化安全防护准入要求',
                                    'test_report_requirement': '中国电科院或开普实验室出具的DTU/FTU型式试验报告（SOE≤1ms、IP65）',
                                    'qualification_requirement': 'ISO9001/14001/45001 体系认证；项目负责人具备电气高级工程师职称',
                                    'other_requirement': '最高投标限价240万元；省内2小时响应、4小时到场，质保36个月',
                                },
                            },
                            {
                                'package_name': '包02',
                                'sub_package_code': 'JS18-01-02',
                                'item_count': 12,
                                'project_units': ['国网无锡供电公司'],
                                'delivery_start': '2027-01-20',
                                'delivery_end': '2027-04-20',
                                'req': {
                                    'material_name': '通信接入终端（光纤+5G双链路）',
                                    'bidder_type': '制造商',
                                    'performance_requirement': '近三年累计供货不少于200台电力配网通信接入终端',
                                    'license_requirement': '具备电信设备进网许可证（含5G工业模组）',
                                    'test_report_requirement': '双链路热备切换≤50ms、EMC四级抗扰度、宽温试验合格报告',
                                    'qualification_requirement': 'ISO9001 体系认证',
                                    'other_requirement': '最高限价95万元；质保36个月',
                                },
                            },
                        ],
                    }
                ],
                'attachments': {
                    'SGCC-JS-2026-18_招标公告正文.txt': (
                        '国网江苏省电力有限公司2026年第二批配网物资协议库存招标公告\n'
                        '项目编号：SGCC-JS-2026-18\n'
                        '包01：配电自动化终端 18套，最高限价240万元\n'
                        '包02：通信接入终端 12台，最高限价95万元\n'
                    ),
                },
            },
            {
                'notice_id': 2026101002,
                'project_code': 'SGCC-ZJ-2026-09',
                'project_name': '国网浙江省电力有限公司2026年第一次变电站继电保护及自动化装置招标公告',
                'notice_type': 1,
                'notice_type_name': '招标公告',
                'doc_type': 'doci-bid',
                'purchase_type': '物资',
                'pay_mode_name': '电汇 / 电子保函',
                'publish_org_name': '国家电网有限公司电子商务平台（ECP 2.0）',
                'bid_org': '国网浙江省电力有限公司',
                'bid_agent': '浙江电力招标咨询有限公司',
                'bid_agent_addr': '浙江省杭州市西湖区黄龙路 8 号',
                'open_bid_addr': '国网浙江远程电子开标室',
                'contact': '陈工',
                'tel': '0571-51218800',
                'email': 'sgcc_zj_demo@example.com',
                'publish_time': now - timedelta(days=1),
                'bid_doc_sell_start': now - timedelta(days=1),
                'bid_doc_sell_end': now + timedelta(days=15),
                'open_bid_time': now + timedelta(days=24),
                'project_intro': '采购 110kV/220kV 变电站线路保护装置、母线保护装置及测控一体化装置，支持 IEC 61850 规约。',
                'scan': {
                    'announcement_type': '招标',
                    'bid_deadline': (now + timedelta(days=24)).strftime('%Y-%m-%d 09:30'),
                    'general_qual_type': '通用5条',
                    'general_qual_text': '独立法人资格，有效 ISO9001 认证，近三年无不良行为记录。',
                    'agent_policy': '不接受代理商',
                    'agent_policy_text': '继电保护核心二次设备仅接受原厂制造商直接投标，不接受代理商。',
                },
                'lots': [
                    {
                        'lot_code': 'SGCC-ZJ-2026-09-01',
                        'lot_name': '继电保护装置',
                        'voltage_levels': '110kV / 220kV',
                        'item_count': 42,
                        'material_categories': ['线路保护装置', '母线保护装置', '测控一体化装置'],
                        'bidder_type': '制造商',
                        'packages': [
                            {
                                'package_name': '包1',
                                'sub_package_code': 'ZJ09-01-01',
                                'item_count': 42,
                                'project_units': ['国网杭州供电公司', '国网宁波供电公司'],
                                'delivery_start': '2027-03-01',
                                'delivery_end': '2027-08-31',
                                'req': {
                                    'material_name': '110kV/220kV 线路保护及测控装置',
                                    'bidder_type': '制造商',
                                    'performance_requirement': '近三年省级电网公司同类110kV及以上保护装置运行业绩不少于50套',
                                    'license_requirement': '具备国网继电保护入网检测合格证',
                                    'test_report_requirement': '国家继电保护及自动化设备质量检验检测中心型式试验报告',
                                    'qualification_requirement': 'ISO9001/14001/45001',
                                    'other_requirement': '不接受联合体及代理商投标',
                                },
                            },
                        ],
                    }
                ],
                'attachments': {
                    'SGCC-ZJ-2026-09_招标公告正文.txt': '国网浙江省电力有限公司2026年变电站继电保护装置公开招标公告。',
                },
            },
            {
                'notice_id': 2026101003,
                'project_code': 'SGCC-SH-2026-04',
                'project_name': '国网上海市电力公司2026年配网智能化运维服务采购公告',
                'notice_type': 2,
                'notice_type_name': '采购公告',
                'doc_type': 'doci-bid',
                'purchase_type': '服务',
                'pay_mode_name': '银行转账',
                'publish_org_name': '国家电网有限公司电子商务平台（ECP 2.0）',
                'bid_org': '国网上海市电力公司',
                'bid_agent': '上海电力物资有限公司',
                'bid_agent_addr': '上海市浦东新区源深路 1122 号',
                'open_bid_addr': '国网上海电子评审中心',
                'contact': '李工',
                'tel': '021-28926000',
                'email': 'sgcc_sh_demo@example.com',
                'publish_time': now - timedelta(days=5),
                'bid_doc_sell_start': now - timedelta(days=5),
                'bid_doc_sell_end': now + timedelta(days=6),
                'open_bid_time': now + timedelta(days=14),
                'project_intro': '面向上海市区配电网自动化主站及终端开展年度巡检、联调与应急抢修技术支撑服务。',
                'scan': {
                    'announcement_type': '采购',
                    'bid_deadline': (now + timedelta(days=14)).strftime('%Y-%m-%d 09:00'),
                    'general_qual_type': '通用5条',
                    'general_qual_text': '独立法人，具备电力系统信息运维或配电自动化服务经验。',
                    'agent_policy': '见专用资格要求',
                    'agent_policy_text': '服务类项目须由服务承接方直接应答，不允许转包。',
                },
                'lots': [
                    {
                        'lot_code': 'SGCC-SH-2026-04-01',
                        'lot_name': '配网自动化运维技术服务',
                        'voltage_levels': '10kV',
                        'item_count': 6,
                        'material_categories': ['配网自动化运维服务'],
                        'bidder_type': '服务商',
                        'packages': [
                            {
                                'package_name': '包1',
                                'sub_package_code': 'SH04-01-01',
                                'item_count': 6,
                                'project_units': ['国网上海市区供电公司'],
                                'delivery_start': '2027-01-01',
                                'delivery_end': '2027-12-31',
                                'req': {
                                    'material_name': '配网自动化运维技术支撑服务',
                                    'bidder_type': '服务商',
                                    'performance_requirement': '近三年具备至少2项省级电网运维服务合同业绩',
                                    'license_requirement': '具备承装（修、试）电力设施许可证或信息系统运维资质',
                                    'test_report_requirement': '',
                                    'qualification_requirement': 'ISO9001 / ISO20000 认证',
                                    'other_requirement': '服务期12个月，7x24小时响应',
                                },
                            },
                        ],
                    }
                ],
                'attachments': {
                    'SGCC-SH-2026-04_采购公告正文.txt': '国网上海市电力公司2026年配网智能化运维服务采购公告。',
                },
            },
            {
                'notice_id': 2026101004,
                'project_code': 'SGCC-AH-2025-88',
                'project_name': '国网安徽省电力有限公司2025年第四批配网协议库存物资招标公告（已截止示范）',
                'notice_type': 1,
                'notice_type_name': '招标公告',
                'doc_type': 'doci-bid',
                'purchase_type': '物资',
                'pay_mode_name': '电汇',
                'publish_org_name': '国家电网有限公司电子商务平台（ECP 2.0）',
                'bid_org': '国网安徽省电力有限公司',
                'bid_agent': '安徽电力招标有限公司',
                'bid_agent_addr': '安徽省合肥市包河区黄山路 9 号',
                'open_bid_addr': '国网安徽评标基地',
                'contact': '赵工',
                'tel': '0551-63601100',
                'email': 'sgcc_ah_demo@example.com',
                'publish_time': now - timedelta(days=30),
                'bid_doc_sell_start': now - timedelta(days=30),
                'bid_doc_sell_end': now - timedelta(days=10),
                'open_bid_time': now - timedelta(days=3),
                'project_intro': '该公告用于演示「已截止」公告的状态筛选与不可创建下载任务的校验行为。',
                'scan': {
                    'announcement_type': '招标',
                    'bid_deadline': (now - timedelta(days=3)).strftime('%Y-%m-%d 09:30'),
                    'general_qual_type': '通用5条',
                    'general_qual_text': '独立法人资格，有效 ISO9001 认证。',
                    'agent_policy': '不接受代理商',
                    'agent_policy_text': '本公告获取标书时间已截止，仅保留历史归档查阅。',
                },
                'lots': [
                    {
                        'lot_code': 'SGCC-AH-2025-88-01',
                        'lot_name': '10kV柱上变压器',
                        'voltage_levels': '10kV',
                        'item_count': 15,
                        'material_categories': ['10kV非晶合金变压器'],
                        'bidder_type': '制造商',
                        'packages': [
                            {
                                'package_name': '包1',
                                'sub_package_code': 'AH88-01-01',
                                'item_count': 15,
                                'project_units': ['国网合肥供电公司'],
                                'delivery_start': '2026-06-01',
                                'delivery_end': '2026-09-30',
                                'req': {
                                    'material_name': '10kV非晶合金油浸式变压器',
                                    'bidder_type': '制造商',
                                    'performance_requirement': '近三年同类供货业绩',
                                    'license_requirement': '节能认证及能效等级证明',
                                    'test_report_requirement': '突发短路试验报告',
                                    'qualification_requirement': 'ISO9001 认证',
                                    'other_requirement': '已截止归档',
                                },
                            },
                        ],
                    }
                ],
                'attachments': {
                    'SGCC-AH-2025-88_归档公告正文.txt': '该公告已截止获取招标文件，仅供历史查询。',
                },
            },
        ]

        created_notices = 0
        for item in demo_notices:
            existing = Notice.query.filter_by(notice_id=item['notice_id']).first()
            if existing:
                continue

            notice_dir = os.path.join(download_root, 'demo_notices', str(item['notice_id']))
            _write_demo_attachments(notice_dir, item.get('attachments') or {})

            notice = Notice(
                notice_id=item['notice_id'],
                project_code=item['project_code'],
                project_name=item['project_name'],
                notice_type=item['notice_type'],
                notice_type_name=item['notice_type_name'],
                doc_type=item['doc_type'],
                purchase_type=item['purchase_type'],
                pay_mode_name=item['pay_mode_name'],
                publish_org_name=item['publish_org_name'],
                bid_org=item['bid_org'],
                bid_agent=item['bid_agent'],
                bid_agent_addr=item['bid_agent_addr'],
                open_bid_addr=item['open_bid_addr'],
                contact=item['contact'],
                tel=item['tel'],
                email=item['email'],
                publish_time=item['publish_time'],
                bid_doc_sell_start=item['bid_doc_sell_start'],
                bid_doc_sell_end=item['bid_doc_sell_end'],
                open_bid_time=item['open_bid_time'],
                project_intro=item['project_intro'],
                file_path=notice_dir,
            )
            db.session.add(notice)
            db.session.flush()

            scan_info = item.get('scan') or {}
            cache = NoticeScanCache(
                notice_id=notice.id,
                announcement_type=scan_info.get('announcement_type', ''),
                bid_deadline=scan_info.get('bid_deadline', ''),
                general_qual_type=scan_info.get('general_qual_type', ''),
                general_qual_text=scan_info.get('general_qual_text', ''),
                agent_policy=scan_info.get('agent_policy', ''),
                agent_policy_text=scan_info.get('agent_policy_text', ''),
                has_attachment_xlsx=False,
                scan_time=now,
                scan_status='done',
                lot_count=len(item.get('lots') or []),
            )
            db.session.add(cache)

            for lot_data in item.get('lots') or []:
                pkgs = lot_data.get('packages') or []
                lot = NoticeLot(
                    notice_id=notice.id,
                    lot_code=lot_data['lot_code'],
                    lot_name=lot_data['lot_name'],
                    package_count=len(pkgs),
                    item_count=lot_data.get('item_count', 0),
                    material_categories=json.dumps(
                        lot_data.get('material_categories', []), ensure_ascii=False
                    ),
                    voltage_levels=lot_data.get('voltage_levels', ''),
                    bidder_type=lot_data.get('bidder_type', ''),
                    other_requirements=json.dumps({}, ensure_ascii=False),
                )
                db.session.add(lot)
                db.session.flush()

                for pkg_data in pkgs:
                    pkg = NoticeLotPackage(
                        lot_id=lot.id,
                        package_name=pkg_data['package_name'],
                        sub_package_code=pkg_data.get('sub_package_code', ''),
                        item_count=pkg_data.get('item_count', 0),
                        project_units=json.dumps(
                            pkg_data.get('project_units', []), ensure_ascii=False
                        ),
                        delivery_start=pkg_data.get('delivery_start', ''),
                        delivery_end=pkg_data.get('delivery_end', ''),
                    )
                    db.session.add(pkg)

                    req_data = pkg_data.get('req') or {}
                    if req_data:
                        db.session.add(
                            BidRequirement(
                                notice_id=notice.id,
                                lot_code=lot.lot_code,
                                material_name=req_data.get('material_name', lot.lot_name),
                                contract_package=pkg.package_name,
                                bidder_type=req_data.get('bidder_type', lot.bidder_type),
                                performance_requirement=req_data.get('performance_requirement', ''),
                                license_requirement=req_data.get('license_requirement', ''),
                                test_report_requirement=req_data.get('test_report_requirement', ''),
                                qualification_requirement=req_data.get('qualification_requirement', ''),
                                other_requirement=req_data.get('other_requirement', ''),
                            )
                        )
            created_notices += 1

        db.session.commit()
        print(
            f'Seed complete: enterprise={ent.credit_code}, '
            f'created_notices={created_notices}, total_notices={Notice.query.count()}'
        )


if __name__ == '__main__':
    seed_demo_data()
