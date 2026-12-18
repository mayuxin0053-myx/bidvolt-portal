"""
LangGraph 多 Agent 编排

Navigator Agent 分析目录分派章节，7 个 Extraction Agent 并行提取不同维度信息。
使用 Map-Reduce 处理超长章节。支持 Token 消耗统计。
"""

import json
import logging
import time
import threading
from typing import Any
from concurrent.futures import ThreadPoolExecutor, as_completed

from langchain_openai import ChatOpenAI
from langchain_core.messages import SystemMessage, HumanMessage

from app.config import LLM_CONFIG
from app.models import DIMENSIONS, DIMENSION_LABELS

logger = logging.getLogger(__name__)

# 全局 LLM 并发限制（防止多个任务同时调用导致 API 限流）
LLM_MAX_CONCURRENT = int(LLM_CONFIG.get('max_concurrent', 8))
_llm_semaphore = threading.Semaphore(LLM_MAX_CONCURRENT)


def _llm_invoke(llm: ChatOpenAI, messages) -> Any:
    """持有全局信号量后调用 LLM，确保同时进行的 API 请求不超过 max_concurrent 限制。"""
    with _llm_semaphore:
        return llm.invoke(messages)


# ============================================================
# Token 统计数据结构
# ============================================================

class TokenUsage:
    """Token 用量累加器"""
    def __init__(self):
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.calls = 0

    def add(self, prompt: int, completion: int):
        self.prompt_tokens += prompt
        self.completion_tokens += completion
        self.calls += 1

    def merge(self, other: 'TokenUsage'):
        self.prompt_tokens += other.prompt_tokens
        self.completion_tokens += other.completion_tokens
        self.calls += other.calls

    def to_dict(self):
        return {
            'prompt_tokens': self.prompt_tokens,
            'completion_tokens': self.completion_tokens,
            'llm_calls': self.calls,
        }


def _get_token_usage(response) -> tuple[int, int]:
    """从 LLM 响应中提取 token 用量"""
    prompt_tokens = 0
    completion_tokens = 0

    # 尝试从 usage_metadata 获取（langchain-openai 新版）
    if hasattr(response, 'usage_metadata') and response.usage_metadata:
        um = response.usage_metadata
        prompt_tokens = getattr(um, 'input_tokens', 0) or um.get('input_tokens', 0) if isinstance(um, dict) else getattr(um, 'input_tokens', 0)
        completion_tokens = getattr(um, 'output_tokens', 0) or um.get('output_tokens', 0) if isinstance(um, dict) else getattr(um, 'output_tokens', 0)
    # 尝试从 response_metadata 获取
    elif hasattr(response, 'response_metadata') and response.response_metadata:
        rm = response.response_metadata
        usage = rm.get('usage', rm.get('token_usage', {}))
        if usage:
            prompt_tokens = usage.get('prompt_tokens', 0) or usage.get('input_tokens', 0)
            completion_tokens = usage.get('completion_tokens', 0) or usage.get('output_tokens', 0)

    return prompt_tokens, completion_tokens


# ============================================================
# LLM 初始化
# ============================================================

def _get_llm() -> ChatOpenAI:
    return ChatOpenAI(
        api_key=LLM_CONFIG['api_key'],
        base_url=LLM_CONFIG['base_url'],
        model=LLM_CONFIG['model'],
        max_tokens=LLM_CONFIG['max_tokens'],
        temperature=LLM_CONFIG['temperature'],
    )


# ============================================================
# Navigator Agent - 分析章节目录，为每个维度分配相关章节
# ============================================================

NAVIGATOR_PROMPT = """你是一个招标文件分析专家。下面是招标文件的章节目录列表。
请分析每个章节的内容主题，将章节分配给以下 7 个解析维度：

1. basic_info - 基础信息（招标编号、招标人、截止时间、开标地点、投标保证金等）
2. eligibility - 资格要求（注册资本、资质证书、财务状况、业绩要求等）
3. scoring - 评分标准（价格标、技术标、商务标的分值与评分细则）
4. bid_format - 投标文件格式要求（需盖章页面、填写模板等）
5. invalid_bid - 废标/否决投标条款
6. checklist - 应提交文件清单（区分原件/复印件）
7. contract_risk - 合同风险（付款方式、违约责任、不利条款）

注意：
- 一个章节可以被分配给多个维度
- 章节名格式为 "[文档文件名] 章节名"，方括号内的文件名同样是判断内容主题的重要依据
- 文件名中含"合同""通用条款""专用条款""合同范本""合同草案"的文档，其所有章节均应分配给 contract_risk
- "投标人须知"通常包含 basic_info、eligibility、invalid_bid 等多种信息
- "评标办法"主要对应 scoring
- "合同条款""合同范本""合同草案""专用合同条款""通用合同条款"主要对应 contract_risk
- "商务条款""商务要求""商务偏差"通常包含付款方式、质保金，对应 contract_risk
- "技术要求""技术规格""技术偏差"通常包含交付工期、验收标准，对应 contract_risk
- "投标人须知"中若含违约金、保证金没收、罚款等条款，也对应 contract_risk
- 如果不确定，宁可多分配，不要遗漏

请以 JSON 格式回复，格式如下：
{
    "basic_info": [0, 1, 3],
    "eligibility": [1, 2],
    "scoring": [4],
    ...
}
其中数组值为章节序号（从 0 开始）。"""


def navigate_chapters(chapters: list[dict], token_usage: TokenUsage = None) -> dict[str, list[int]]:
    """
    分析章节目录，为每个维度分配章节索引。

    Args:
        chapters: [{'sequence': int, 'name': str, 'token_count': int}]
        token_usage: 可选的 TokenUsage 累加器

    Returns:
        dict: {dimension: [chapter_indices]}
    """
    toc_text = "\n".join(
        f"[{c['sequence']}] {c['name']} (约{c['token_count']}字)"
        for c in chapters
    )

    llm = _get_llm()
    messages = [
        SystemMessage(content=NAVIGATOR_PROMPT),
        HumanMessage(content=f"章节目录:\n{toc_text}"),
    ]
    logger.debug(f"[Navigator] 调用 LLM, 输入长度: {len(toc_text)} 字符")
    start_time = time.time()
    response = _llm_invoke(llm, messages)
    elapsed = time.time() - start_time

    # 记录 Token 用量
    pt, ct = _get_token_usage(response)
    if token_usage is not None:
        token_usage.add(pt, ct)
    logger.debug(f"[Navigator] 返回耗时: {elapsed:.2f}s, prompt_tokens={pt}, completion_tokens={ct}")

    try:
        # 从回复中提取 JSON
        text = response.content
        # 尝试找到 JSON 块
        if '```' in text:
            text = text.split('```')[1]
            if text.startswith('json'):
                text = text[4:]
        mapping = json.loads(text.strip())
    except (json.JSONDecodeError, IndexError):
        logger.warning("Navigator 返回格式异常，使用全量分配")
        all_indices = list(range(len(chapters)))
        mapping = {dim: all_indices for dim in DIMENSIONS}

    # 确保所有维度都有分配
    for dim in DIMENSIONS:
        if dim not in mapping:
            mapping[dim] = list(range(len(chapters)))

    logger.info(f"Navigator 分配完成: { {k: len(v) for k, v in mapping.items()} }")
    return mapping


# ============================================================
# Extraction Agent Prompts
# ============================================================

EXTRACTION_PROMPTS = {
    'basic_info': """你是招标文件基础信息提取专家。请从以下招标文件内容中提取基础信息。

请以 JSON 格式返回，所有字段名必须使用中文，缺失的填 null：
{
    "招标编号": "",
    "项目名称": "",
    "招标人": "",
    "招标代理机构": "",
    "投标截止时间": "",
    "开标时间": "",
    "开标地点": "",
    "投标保证金金额": "",
    "保证金缴纳方式": "",
    "保证金账户信息": "",
    "招标文件售价": "",
    "联系人": "",
    "联系电话": "",
    "联系邮箱": "",
    "其他重要信息": ""
}""",

    'eligibility': """你是招标文件资格审查专家。请从以下内容中提取资格要求信息。

请以 JSON 格式返回，所有字段名必须使用中文：
{
    "通用资格要求": ["要求1", "要求2"],
    "专项资格要求": ["要求1", "要求2"],
    "注册资本要求": "",
    "资质证书要求": ["证书1", "证书2"],
    "财务状况要求": "",
    "业绩要求": ["业绩1", "业绩2"],
    "人员要求": ["要求1", "要求2"],
    "是否允许联合体投标": "",
    "其他资格要求": ""
}""",

    'scoring': """你是招标文件评分标准分析专家。请从以下内容中提取评分标准。

请以 JSON 格式返回，所有字段名必须使用中文：
{
    "总分": 100,
    "评标办法": "综合评分法/最低价法/...",
    "评分类别": [
        {
            "类别": "价格标",
            "分值": 30,
            "计算公式": "",
            "评分细则": ["细则1"]
        },
        {
            "类别": "技术标",
            "分值": 50,
            "评分细则": [
                {"评分项": "", "分值": 10, "评分标准": ""}
            ]
        },
        {
            "类别": "商务标",
            "分值": 20,
            "评分细则": [
                {"评分项": "", "分值": 5, "评分标准": ""}
            ]
        }
    ],
    "拉分关键项": ["关键项1"],
    "硬门槛项": ["门槛1"]
}""",

    'bid_format': """你是招标文件格式要求分析专家。请从以下内容中提取投标文件格式要求。

请以 JSON 格式返回，所有字段名必须使用中文：
{
    "投标文件组成": ["部分1", "部分2"],
    "格式要求": ["要求1", "要求2"],
    "盖章签字要求": ["要求1", "要求2"],
    "装订要求": "",
    "份数要求": "正本X份/副本X份",
    "电子版要求": "",
    "语言要求": "",
    "币种要求": "",
    "投标有效期": "",
    "表格模板": ["模板1", "模板2"],
    "其他格式要求": ""
}""",

    'invalid_bid': """你是招标文件废标条款分析专家。请扫描以下内容，找出所有可能导致废标/否决投标的条款。

请以 JSON 格式返回，所有字段名必须使用中文：
{
    "致命废标条款": [
        {
            "条款描述": "",
            "出处": "投标人须知 第X条",
            "严重程度": "致命/重要/一般"
        }
    ],
    "扣分风险条款": [
        "可能导致扣分或不利的条款"
    ],
    "废标风险总结": ""
}""",

    'checklist': """你是招标文件提交清单分析专家。请从以下内容中提取投标人需要提交的所有文件清单。

请以 JSON 格式返回，所有字段名必须使用中文：
{
    "必须提交文件": [
        {
            "文件名称": "",
            "文件类型": "原件/复印件/扫描件",
            "需盖章": true,
            "需公证": false,
            "备注": ""
        }
    ],
    "可选提交文件": [
        {
            "文件名称": "",
            "备注": ""
        }
    ],
    "提交方式": "",
    "提交截止时间": "",
    "其他提交要求": ""
}""",

    'contract_risk': """你是合同风险分析专家。请从以下招标文件内容中提取合同相关信息。

重要说明：
- 付款方式、付款进度可能在"商务条款"或"投标人须知"章节中
- 交付工期、验收标准可能在"技术要求"章节中
- 违约条款、保证金没收条款可能散落在各章节
- 即使内容不在专门的"合同"章节，只要与履约相关，均应提取
- 字段找不到时填 null，不要留空字符串

请以 JSON 格式返回，所有字段名必须使用中文：
{
    "付款条件": {
        "付款方式": "",
        "付款进度": "",
        "质保金": "",
        "付款风险": ["风险描述"]
    },
    "违约责任": {
        "违约处罚": "",
        "违约金条款": "",
        "质保期": "",
        "责任风险": ["风险描述"]
    },
    "履约要求": {
        "交付工期": "",
        "验收标准": "",
        "履约风险": ["风险描述"]
    },
    "不利条款": [
        {
            "条款内容": "",
            "风险等级": "高/中/低",
            "应对建议": ""
        }
    ],
    "整体风险评估": ""
}""",
}


# ============================================================
# Map-Reduce 提取
# ============================================================

# 单次发送给 LLM 的最大字符数，从配置文件读取（根据模型上下文窗口动态调整）
MAX_CHUNK_CHARS = int(LLM_CONFIG.get('max_chunk_chars', 30000))


def _is_garbled(text: str, threshold: float = 0.3) -> bool:
    """检测文本是否为乱码（二进制垃圾）：非中文/ASCII 可打印字符比例超过阈值"""
    if not text:
        return False
    sample = text[:2000]  # 只采样前 2000 字符
    garbage = sum(
        1 for c in sample
        if ord(c) > 127  # 非 ASCII
        and not ('\u4e00' <= c <= '\u9fff')  # 非 CJK 汉字
        and not ('\u3000' <= c <= '\u303f')  # 非 CJK 标点
        and not ('\uff00' <= c <= '\uffef')  # 非 全角字符
    )
    ratio = garbage / len(sample)
    if ratio > threshold:
        logger.warning(f"检测到乱码内容 (garbage ratio={ratio:.2f})，跳过此块")
        return True
    return False


def _extract_single_chunk(llm: ChatOpenAI, dimension: str, chunk: str,
                           token_usage: TokenUsage = None) -> str:
    """对单个文本块进行信息提取，检测截断并重试"""
    prompt = EXTRACTION_PROMPTS[dimension]
    
    for attempt in range(2):  # 最多重试 1 次
        messages = [
            SystemMessage(content=prompt),
            HumanMessage(content=f"以下是招标文件相关内容：\n\n{chunk}"),
        ]
        logger.debug(f"[{dimension}] 调用 LLM (分块), 输入长度: {len(chunk)} 字符, 尝试: {attempt + 1}")
        start_time = time.time()
        response = _llm_invoke(llm, messages)
        elapsed = time.time() - start_time
        
        pt, ct = _get_token_usage(response)
        if token_usage is not None:
            token_usage.add(pt, ct)
        logger.debug(f"[{dimension}] 返回耗时: {elapsed:.2f}s, prompt_tokens={pt}, completion_tokens={ct}")
        
        content = response.content
        
        # 检测是否截断（JSON 未闭合）
        if _is_json_truncated(content):
            logger.warning(f"[{dimension}] 输出被截断，JSON 未闭合，尝试修复/重试 (尝试 {attempt + 1}/2)")
            if attempt == 0:
                logger.warning(f"[{dimension}] 使用精简 prompt 重试...")
                # 第二次尝试使用精简版 prompt
                prompt = prompt + "\n\n重要：请精简输出，每个列表最多保留 10 条最重要的内容。"
                continue
            else:
                logger.warning(f"[{dimension}] 输出仍然截断，将尝试自动修复 JSON")
        
        return content
    
    return content


def _is_json_truncated(text: str) -> bool:
    """检测 JSON 是否被截断（括号未闭合）"""
    text = text.strip()
    # 找到 JSON 开始
    start = text.find('{')
    if start == -1:
        return False
    text = text[start:]
    
    # 统计括号
    open_braces = 0
    open_brackets = 0
    in_string = False
    escape = False
    
    for char in text:
        if escape:
            escape = False
            continue
        if char == '\\':
            escape = True
            continue
        if char == '"' and not escape:
            in_string = not in_string
            continue
        if in_string:
            continue
        if char == '{':
            open_braces += 1
        elif char == '}':
            open_braces -= 1
        elif char == '[':
            open_brackets += 1
        elif char == ']':
            open_brackets -= 1
    
    # 如果有未闭合的括号，说明截断了
    return open_braces > 0 or open_brackets > 0


def _merge_results(llm: ChatOpenAI, dimension: str, partial_results: list[str],
                   token_usage: TokenUsage = None) -> str:
    """合并多个分块的提取结果（Reduce 阶段）"""
    if len(partial_results) == 1:
        return partial_results[0]

    merge_prompt = f"""你是招标文件{DIMENSION_LABELS[dimension]}整合专家。
以下是从招标文件不同章节分别提取的{DIMENSION_LABELS[dimension]}信息。
请将它们合并去重，整合为一个完整的 JSON 结果。
保留所有有价值的信息，去除重复项。
直接返回合并后的 JSON，不要添加其他说明。"""

    combined = "\n\n---分块结果分隔线---\n\n".join(partial_results)
    messages = [
        SystemMessage(content=merge_prompt),
        HumanMessage(content=combined),
    ]
    logger.debug(f"[{dimension}] 调用 LLM (合并), 分块数: {len(partial_results)}, 输入长度: {len(combined)} 字符")
    start_time = time.time()
    response = _llm_invoke(llm, messages)
    elapsed = time.time() - start_time
    
    pt, ct = _get_token_usage(response)
    if token_usage is not None:
        token_usage.add(pt, ct)
    logger.debug(f"[{dimension}] 合并返回耗时: {elapsed:.2f}s, prompt_tokens={pt}, completion_tokens={ct}")
    return response.content


def extract_dimension(dimension: str, chapter_contents: list[dict],
                      progress_callback=None) -> dict:
    """
    对单个维度执行 Map-Reduce 提取。

    Args:
        dimension: 维度名称
        chapter_contents: 相关章节信息列表 [{'content': str, 'doc_name': str, 'start_page': int, 'end_page': int}]
        progress_callback: 可选的进度回调 fn(dimension, status_msg)

    Returns:
        dict: {'result_json': str, 'source_chapters': list[int],
               'source_docs': list[str], 'source_pages': str,
               'prompt_tokens': int, 'completion_tokens': int, 'llm_calls': int}
    """
    empty_result = {
        'result_json': '{}',
        'source_chapters': [],
        'source_docs': [],
        'source_pages': '',
        'prompt_tokens': 0,
        'completion_tokens': 0,
        'llm_calls': 0,
    }
    if not chapter_contents:
        return empty_result

    llm = _get_llm()
    label = DIMENSION_LABELS[dimension]
    token_usage = TokenUsage()

    if progress_callback:
        progress_callback(dimension, f'开始提取{label}...')

    # 提取纯文本内容
    texts = [c['content'] for c in chapter_contents]

    # 将章节内容拼接后按大小分块
    chunks = []
    current_chunk = ''
    for content in texts:
        if len(current_chunk) + len(content) > MAX_CHUNK_CHARS:
            if current_chunk:
                chunks.append(current_chunk)
            current_chunk = content[:MAX_CHUNK_CHARS]  # 防止单章节超长
        else:
            current_chunk += '\n\n' + content
    if current_chunk:
        chunks.append(current_chunk)

    # Map 阶段
    partial_results = []
    for i, chunk in enumerate(chunks):
        if progress_callback:
            progress_callback(dimension, f'{label}: 处理分块 {i+1}/{len(chunks)}')
        # 跳过乱码内容（二进制垃圾，无法提取有用信息）
        if _is_garbled(chunk):
            logger.info(f"[{dimension}] 分块 {i+1} 为乱码，跳过")
            continue
        try:
            result = _extract_single_chunk(llm, dimension, chunk, token_usage)
            partial_results.append(result)
        except Exception as e:
            logger.error(f"提取 {dimension} 分块 {i} 失败: {e}")

    if not partial_results:
        return empty_result

    # Reduce 阶段
    if progress_callback:
        progress_callback(dimension, f'{label}: 合并结果...')

    try:
        final_result = _merge_results(llm, dimension, partial_results, token_usage)
    except Exception as e:
        logger.error(f"合并 {dimension} 结果失败: {e}")
        final_result = partial_results[0]

    if progress_callback:
        progress_callback(dimension, f'{label}: 完成')

    # 收集来源信息
    source_docs = list(set(c.get('doc_name', '') for c in chapter_contents if c.get('doc_name')))
    pages = set()
    for c in chapter_contents:
        sp, ep = c.get('start_page', 0), c.get('end_page', 0)
        if sp and ep:
            for p in range(sp, ep + 1):
                pages.add(p)
        elif sp:
            pages.add(sp)
    source_pages = _format_page_ranges(sorted(pages)) if pages else ''

    return {
        'result_json': _clean_json_response(final_result),
        'source_chapters': list(range(len(chapter_contents))),
        'source_docs': source_docs,
        'source_pages': source_pages,
        'prompt_tokens': token_usage.prompt_tokens,
        'completion_tokens': token_usage.completion_tokens,
        'llm_calls': token_usage.calls,
    }


# ============================================================
# 并行执行所有维度
# ============================================================

def run_all_agents(chapters: list[dict], progress_callback=None) -> dict:
    """
    执行完整的 Navigator + 7 Agent 并行提取流程。

    Args:
        chapters: [{'sequence': int, 'name': str, 'content': str, 'token_count': int,
                    'doc_name': str, 'start_page': int, 'end_page': int}]
        progress_callback: fn(dimension_or_step, message)

    Returns:
        dict: {
            'results': {dimension: {...}},
            'total_prompt_tokens': int,
            'total_completion_tokens': int,
            'total_llm_calls': int,
        }
    """
    nav_usage = TokenUsage()

    if progress_callback:
        progress_callback('navigate', '分析章节目录，分配解析任务...')

    # 1. Navigator 分配章节
    toc = [{'sequence': c['sequence'], 'name': c['name'], 'token_count': c['token_count']}
           for c in chapters]
    mapping = navigate_chapters(toc, nav_usage)

    if progress_callback:
        progress_callback('navigate', '章节分配完成，启动并行解析...')

    # 2. 并行执行 7 个 Extraction Agent（条件调度：跳过无相关章节的维度）
    dim_results = {}
    with ThreadPoolExecutor(max_workers=7) as executor:
        futures = {}
        for dim in DIMENSIONS:
            chapter_indices = mapping.get(dim, [])
            # 收集该维度需要处理的章节信息（含来源）
            ch_infos = []
            for idx in chapter_indices:
                if 0 <= idx < len(chapters):
                    ch = chapters[idx]
                    ch_infos.append({
                        'content': ch['content'],
                        'doc_name': ch.get('doc_name', ''),
                        'start_page': ch.get('start_page', 0),
                        'end_page': ch.get('end_page', 0),
                    })

            # 条件调度：若无相关章节则跳过 LLM 调用
            if not ch_infos:
                logger.info(f"维度 {dim} 无相关章节，跳过")
                dim_results[dim] = {
                    'result_json': '{}',
                    'source_chapters': [],
                    'source_docs': [],
                    'source_pages': '',
                    'prompt_tokens': 0,
                    'completion_tokens': 0,
                    'llm_calls': 0,
                }
                continue

            future = executor.submit(
                extract_dimension, dim, ch_infos, progress_callback
            )
            futures[future] = dim

        for future in as_completed(futures):
            dim = futures[future]
            try:
                dim_results[dim] = future.result()
            except Exception as e:
                logger.error(f"Agent {dim} 执行失败: {e}")
                dim_results[dim] = {
                    'result_json': json.dumps({'error': str(e)}),
                    'source_chapters': [],
                    'source_docs': [],
                    'source_pages': '',
                    'prompt_tokens': 0,
                    'completion_tokens': 0,
                    'llm_calls': 0,
                }

    # 汇总 Token 消耗
    total_prompt = nav_usage.prompt_tokens
    total_completion = nav_usage.completion_tokens
    total_calls = nav_usage.calls
    for dr in dim_results.values():
        total_prompt += dr.get('prompt_tokens', 0)
        total_completion += dr.get('completion_tokens', 0)
        total_calls += dr.get('llm_calls', 0)

    return {
        'results': dim_results,
        'total_prompt_tokens': total_prompt,
        'total_completion_tokens': total_completion,
        'total_llm_calls': total_calls,
    }


# ============================================================
# 工具函数
# ============================================================

def _clean_json_response(text: str) -> str:
    """清理 LLM 返回的 JSON 文本，尝试修复截断的 JSON"""
    text = text.strip()
    if text.startswith('```'):
        lines = text.split('\n')
        # 去掉首尾的 ``` 行
        lines = [l for l in lines if not l.strip().startswith('```')]
        text = '\n'.join(lines)
    
    # 找到 JSON 开始位置
    start = text.find('{')
    if start != -1:
        text = text[start:]
    
    # 验证是否为有效 JSON
    try:
        json.loads(text)
        return text
    except json.JSONDecodeError:
        pass
    
    # 尝试修复截断的 JSON
    # 统计未闭合的括号
    open_braces = 0
    open_brackets = 0
    in_string = False
    escape = False
    
    for char in text:
        if escape:
            escape = False
            continue
        if char == '\\':
            escape = True
            continue
        if char == '"' and not escape:
            in_string = not in_string
            continue
        if in_string:
            continue
        if char == '{':
            open_braces += 1
        elif char == '}':
            open_braces -= 1
        elif char == '[':
            open_brackets += 1
        elif char == ']':
            open_brackets -= 1
    
    # 去掉末尾不完整的字符串（如果在字符串中间截断）
    lines = text.split('\n')
    while lines:
        last_line = lines[-1].rstrip()
        # 只删除引号未闭合的行
        if last_line.count('"') % 2 == 1:
            lines.pop()
        else:
            break
    text = '\n'.join(lines)
    
    # 去掉末尾的逗号
    text = text.rstrip()
    if text.endswith(','):
        text = text[:-1]
    
    # 添加缺少的闭合括号
    text += ']' * open_brackets + '}' * open_braces
    
    # 再次验证
    try:
        json.loads(text)
    except json.JSONDecodeError:
        # 如果还是失败，返回空 JSON
        logger.warning(f"JSON 修复失败，返回空对象")
        return '{}'
    
    return text


def _format_page_ranges(pages: list[int]) -> str:
    """将页码列表格式化为紧凑的范围字符串，如 [1,2,3,5,7,8,9] -> '1-3,5,7-9'"""
    if not pages:
        return ''
    ranges = []
    start = pages[0]
    end = pages[0]
    for p in pages[1:]:
        if p == end + 1:
            end = p
        else:
            ranges.append(f"{start}-{end}" if start != end else str(start))
            start = end = p
    ranges.append(f"{start}-{end}" if start != end else str(start))
    return ','.join(ranges)
