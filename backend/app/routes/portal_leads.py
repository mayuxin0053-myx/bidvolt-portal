"""官网仅提供咨询和下载事件写入口。回执、购买判断和记录管理均归运营平台。"""

import logging
import re
import urllib.error

from flask import Blueprint, jsonify, request

from app.services.ops_client import OpsUnavailable, post_ops
from app.utils.time_helpers import cn_now

bp = Blueprint('portal_leads', __name__, url_prefix='/api/portal')
logger = logging.getLogger(__name__)

_MODELS = {'mini': '标准版', 'pro': '旗舰版', 'both': '暂不确定（请顾问推荐）'}
_PLANS = {'api': '官方接口版', 'local_model': '本地模型版'}
_USCC = '0123456789ABCDEFGHJKLMNPQRTUWXY'
_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{3,79}')
_RECEIPT = re.compile(r'ZX-[0-9]{8}-[0-9]{4}')
_PATH = re.compile(r'\\|[a-zA-Z]:/|file:|(?:^|[\s:：,，(（])/(?!\s)|/[^/\s]+/')
_INQUIRY = {
    'request_id', 'intended_model', 'flagship_deploy_plan', 'enterprise_name',
    'contact_name', 'contact_phone', 'scene_note',
}
_DOWNLOAD = {
    'event_id', 'enterprise_name', 'credit_code', 'operator_name', 'project_name',
    'project_code', 'section_name', 'downloaded_packages', 'download_result',
    'failure_reason', 'valid_file_count', 'total_size_bytes',
}


@bp.after_request
def no_store(response):
    response.headers['Cache-Control'] = 'no-store'
    return response


def _text(value, limit, *, required=True):
    if not isinstance(value, str):
        raise ValueError
    value = value.strip()
    if (len(value) > limit or (required and not value)
            or re.search(r'[\x00-\x1f\ud800-\udfff]', value) or _PATH.search(value)):
        raise ValueError
    return value


def _body(allowed, key):
    if not request.content_length or request.content_length > 65536 or not request.is_json:
        raise ValueError
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or data.keys() - allowed:
        raise ValueError
    identifier = data.get(key)
    if not isinstance(identifier, str) or not _ID.fullmatch(identifier):
        raise ValueError
    if request.headers.get('Idempotency-Key', identifier) != identifier:
        raise ValueError
    return data


def _choice(value, mapping):
    value = _text(value, 32)
    if value in mapping.values():
        return value
    if value not in mapping:
        raise ValueError
    return mapping[value]


def _inquiry():
    data = _body(_INQUIRY, 'request_id')
    model = _choice(data.get('intended_model'), _MODELS)
    phone = _text(data.get('contact_phone'), 32)
    if not re.fullmatch(r'\+?[0-9 ()-]+(?:转[0-9]+)?', phone) or len(re.sub(r'\D', '', phone)) < 6:
        raise ValueError
    if model == '旗舰版':
        plan = _choice(data.get('flagship_deploy_plan'), _PLANS)
    elif data.get('flagship_deploy_plan') is not None:
        raise ValueError
    else:
        plan = None
    note = data.get('scene_note', '')
    if not isinstance(note, str):
        raise ValueError
    return {
        'request_id': data['request_id'],
        'intended_model': model,
        'flagship_deploy_plan': plan,
        'enterprise_name': _text(data.get('enterprise_name'), 120),
        'contact_name': _text(data.get('contact_name'), 50),
        'contact_phone': phone,
        'scene_note': _text(' '.join(note.splitlines()), 500, required=False),
        'submitted_at': cn_now().isoformat(timespec='seconds'),
    }


def _credit_code(value):
    """GB 32100 的字符表、六位区划码和末位校验码。不得由脱敏值推算。"""
    code = _text(value, 18)
    if (len(code) != 18 or any(c not in _USCC for c in code)
            or code[0] not in '123456789ANY' or not code[1:8].isdigit()):
        raise ValueError
    total = sum(_USCC.index(c) * pow(3, i, 31) for i, c in enumerate(code[:17]))
    if code[-1] != _USCC[-total % 31]:
        raise ValueError
    return code


def _count(value):
    if type(value) is not int or not 0 <= value <= 2**53 - 1:
        raise ValueError
    return value


def _download():
    data = _body(_DOWNLOAD, 'event_id')
    packages = data.get('downloaded_packages')
    if not isinstance(packages, list):
        raise ValueError
    result = data.get('download_result')
    if result not in ('all_success', 'partial_success', 'failed'):
        raise ValueError
    reason = None
    if result != 'all_success':
        reason = _text(data.get('failure_reason'), 200)
    return {
        'event_id': data['event_id'],
        'enterprise_name': _text(data.get('enterprise_name'), 200),
        'credit_code': _credit_code(data.get('credit_code')),
        'operator_name': _text(data.get('operator_name'), 128),
        'project_name': _text(data.get('project_name'), 512),
        'project_code': _text(data.get('project_code'), 128),
        'section_name': _text(data.get('section_name'), 4096),
        'downloaded_packages': [_text(p, 512) for p in packages],
        'download_result': result,
        'failure_reason': reason,
        'valid_file_count': _count(data.get('valid_file_count')),
        'total_size_bytes': _count(data.get('total_size_bytes')),
        'downloaded_at': cn_now().isoformat(timespec='seconds'),
    }


def _submit(build, path, key):
    try:
        payload = build()
    except (ValueError, RecursionError):
        return jsonify(ok=False, error='请检查提交字段、格式及幂等编号'), 400

    try:
        status, result = post_ops(path, payload, idempotency_key=payload[key])
        if (status in (200, 201) and result.get('ok') is not False
                and result.get('success') is not False and not result.get('error')):
            if key == 'event_id':
                return jsonify(ok=True), status
            receipt = result.get('receipt_no')
            if isinstance(receipt, str) and _RECEIPT.fullmatch(receipt):
                return jsonify(
                    ok=True, receipt_no=receipt,
                    message='购买咨询已登记，顾问将与您联系。尚未下单或扣款。',
                ), status
    except urllib.error.HTTPError as exc:
        exc.close()
        if exc.code in (400, 409, 422):
            return jsonify(ok=False, error='登记信息未获确认，请核对后重试'), exc.code
        if exc.code == 429:
            return jsonify(ok=False, error='提交过于频繁，请稍后重试'), 429
    except (OpsUnavailable, OSError, ValueError, RecursionError, OverflowError):
        # 不记录异常文本、标识符、客户字段、上游消息或原始响应。
        pass
    logger.warning('运营平台登记未确认 (%s)', path)
    return jsonify(ok=False, error='登记服务暂不可用，尚未确认，请稍后重试'), 503


@bp.post('/purchase-inquiries')
def purchase_inquiry():
    return _submit(_inquiry, '/leads/purchase-inquiries', 'request_id')


@bp.post('/download-records')
def download_record():
    return _submit(_download, '/leads/ukey-downloads', 'event_id')
