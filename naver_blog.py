#!/usr/bin/env python3
"""네이버 블로그 자동 게시 보조 모듈.

- 새 이슈 감지 시 대기열에 넣고, 대기열 항목을 상세페이지 전체 스크린샷으로 캡처해
  네이버 블로그 스마트에디터에 자동 입력/발행합니다.
- 최초 1회는 운영툴의 [네이버 로그인] 버튼으로 열린 Chrome 창에서 사용자가 직접
  로그인해야 합니다. (로그인 세션은 로컬 전용 Chrome 프로필에만 저장됩니다)
- 네이버 공식 글쓰기 API가 없어 실제 브라우저 UI 자동화로 동작합니다. 네이버 화면이
  바뀌면 선택자가 깨질 수 있으며, 그 경우 오류 스크린샷을 blog_drafts/errors 에 남깁니다.
"""
from __future__ import annotations

import datetime
import html as H
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

BASE_DIR = Path(__file__).resolve().parent
CONFIG_FILE = BASE_DIR / "naver_blog_config.json"
STATE_FILE = BASE_DIR / "naver_blog_state.json"
DRAFTS_DIR = BASE_DIR / "blog_drafts"
ERROR_DIR = DRAFTS_DIR / "errors"
THUMBNAILS_DIR = DRAFTS_DIR / "thumbnails"
BLOG_LOG_FILE = DRAFTS_DIR / "blog.log"
PROFILE_DIR = BASE_DIR / ".naver_blog_profile"
SESSION_COOKIE_FILE = PROFILE_DIR / "session_cookies.json"
BROWSER_SESSION_FILE = PROFILE_DIR / "browser_cdp.json"

DEFAULT_CONFIG: dict = {
    "auto_post": True,
    "include_search": False,
    "max_per_cycle": 1,
    "publish_mode": "publish",  # publish | draft
    "post_start_hour": 7,
    "post_end_hour": 22,
    "post_interval_minutes": 10,
    "daily_limit": 100,
    "blog_id": "",
    "site_url": "https://easynews-kr.vercel.app",
    "logged_in_at": "",
}

DEFAULT_STATE: dict = {
    "initialized": False,
    "known": [],
    "queue": [],
    "posted": [],
    "posted_keys": [],
    "failed": [],
}

KNOWN_KEY_LIMIT = 20000
POSTED_KEY_LIMIT = 100000
POSTED_HISTORY_LIMIT = 500
FAILED_HISTORY_LIMIT = 200

Emit = Callable[[str, str], None]
_BROWSER_LOCK = threading.Lock()


class NaverLoginRequiredError(RuntimeError):
    pass


class BlogBusyError(RuntimeError):
    pass


def _emit(emit: Emit | None, level: str, message: str) -> None:
    try:
        DRAFTS_DIR.mkdir(parents=True, exist_ok=True)
        with BLOG_LOG_FILE.open("a", encoding="utf-8") as handle:
            handle.write(
                f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] [{level}] {message}\n"
            )
    except Exception:
        pass
    if emit is None:
        return
    try:
        emit(level, message)
    except Exception:
        pass


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def _load_json(path: Path, default: dict) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else dict(default)
    except Exception:
        return dict(default)


def _save_json(path: Path, data: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


_KST = datetime.timezone(datetime.timedelta(hours=9))
DAILY_LIMIT_MIN = 1
DAILY_LIMIT_MAX = 200
DEFAULT_DAILY_LIMIT = 100
POST_INTERVAL_MIN = 1
POST_INTERVAL_MAX = 1440
DEFAULT_POST_INTERVAL_MINUTES = 10


def _coerce_hour(value: object, default: int, low: int, high: int) -> int:
    try:
        hour = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(low, min(high, hour))


def get_posting_hours(config: dict | None = None) -> tuple[int, int]:
    """게시 가능 시간대(시작 시, 종료 시)를 반환한다. 종료 시는 미포함."""
    cfg = config if isinstance(config, dict) else load_config()
    start = _coerce_hour(cfg.get("post_start_hour"), 7, 0, 23)
    end = _coerce_hour(cfg.get("post_end_hour"), 22, 1, 24)
    if start >= end:
        return 7, 22
    return start, end


def posting_window_label(config: dict | None = None) -> str:
    start, end = get_posting_hours(config)
    return f"{start:02d}:00~{end:02d}:00"


def _kst_now(now: datetime.datetime | None = None) -> datetime.datetime:
    if now is None:
        return datetime.datetime.now(_KST)
    if now.tzinfo is None:
        return now.replace(tzinfo=_KST)
    return now.astimezone(_KST)


def is_posting_allowed_now(
    config: dict | None = None, now: datetime.datetime | None = None
) -> bool:
    start, end = get_posting_hours(config)
    current = _kst_now(now)
    return start <= current.hour < end


def seconds_until_posting_window_open(
    config: dict | None = None, now: datetime.datetime | None = None
) -> float:
    start, end = get_posting_hours(config)
    current = _kst_now(now)
    if start <= current.hour < end:
        return 0.0
    target = current.replace(hour=start, minute=0, second=0, microsecond=0)
    if current.hour >= end:
        target += datetime.timedelta(days=1)
    return max(0.0, (target - current).total_seconds())


def _coerce_daily_limit(value: object, default: int = DEFAULT_DAILY_LIMIT) -> int:
    try:
        count = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(DAILY_LIMIT_MIN, min(DAILY_LIMIT_MAX, count))


def get_daily_limit(config: dict | None = None) -> int:
    cfg = config if isinstance(config, dict) else load_config()
    return _coerce_daily_limit(cfg.get("daily_limit"))


def _coerce_post_interval_minutes(
    value: object, default: int = DEFAULT_POST_INTERVAL_MINUTES
) -> int:
    try:
        minutes = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(POST_INTERVAL_MIN, min(POST_INTERVAL_MAX, minutes))


def get_post_interval_minutes(config: dict | None = None) -> int:
    cfg = config if isinstance(config, dict) else load_config()
    return _coerce_post_interval_minutes(cfg.get("post_interval_minutes"))


def seconds_until_next_post(
    config: dict | None = None,
    state: dict | None = None,
    now: datetime.datetime | None = None,
) -> float:
    """마지막 게시 시각 기준으로 설정된 게시 간격(분)이 지날 때까지 남은 초."""
    cfg = config if isinstance(config, dict) else load_config()
    interval_seconds = get_post_interval_minutes(cfg) * 60
    current_state = state if isinstance(state, dict) else load_state()
    latest: datetime.datetime | None = None
    for entry in reversed(current_state.get("posted") or []):
        if not isinstance(entry, dict):
            continue
        raw = str(entry.get("postedAt") or "").strip()
        if not raw:
            continue
        try:
            posted_at = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            continue
        if posted_at.tzinfo is None:
            posted_at = posted_at.replace(tzinfo=datetime.timezone.utc)
        latest = posted_at.astimezone(datetime.timezone.utc)
        break
    if latest is None:
        return 0.0
    current = (
        now
        if isinstance(now, datetime.datetime)
        else datetime.datetime.now(datetime.timezone.utc)
    )
    if current.tzinfo is None:
        current = current.replace(tzinfo=datetime.timezone.utc)
    elapsed = (current.astimezone(datetime.timezone.utc) - latest).total_seconds()
    return max(0.0, interval_seconds - elapsed)


def seconds_until_daily_reset(now: datetime.datetime | None = None) -> float:
    current = _kst_now(now)
    tomorrow = (current + datetime.timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return max(0.0, (tomorrow - current).total_seconds())


def daily_posted_count(
    state: dict | None = None, now: datetime.datetime | None = None
) -> int:
    """KST 기준 오늘 이미 게시(임시저장 포함)한 글 수를 반환한다."""
    current_state = state if isinstance(state, dict) else load_state()
    today = _kst_now(now).date()
    count = 0
    for entry in current_state.get("posted") or []:
        if not isinstance(entry, dict):
            continue
        raw = str(entry.get("postedAt") or "").strip()
        if not raw:
            continue
        try:
            posted_at = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            continue
        if posted_at.tzinfo is None:
            posted_at = posted_at.replace(tzinfo=datetime.timezone.utc)
        if posted_at.astimezone(_KST).date() == today:
            count += 1
    return count


def load_config() -> dict:
    config = dict(DEFAULT_CONFIG)
    config.update(_load_json(CONFIG_FILE, DEFAULT_CONFIG))
    try:
        config["max_per_cycle"] = max(1, min(5, int(config.get("max_per_cycle") or 1)))
    except (TypeError, ValueError):
        config["max_per_cycle"] = 1
    if config.get("publish_mode") not in ("publish", "draft"):
        config["publish_mode"] = "publish"
    config["post_start_hour"], config["post_end_hour"] = get_posting_hours(config)
    config["post_interval_minutes"] = get_post_interval_minutes(config)
    config["daily_limit"] = _coerce_daily_limit(config.get("daily_limit"))
    return config


def save_config(config: dict | None = None, **updates) -> dict:
    merged = load_config()
    if isinstance(config, dict):
        merged.update(config)
    merged.update(updates)
    try:
        merged["max_per_cycle"] = max(1, min(5, int(merged.get("max_per_cycle") or 1)))
    except (TypeError, ValueError):
        merged["max_per_cycle"] = 1
    if merged.get("publish_mode") not in ("publish", "draft"):
        merged["publish_mode"] = "publish"
    for key in ("auto_post", "include_search"):
        merged[key] = bool(merged.get(key))
    merged["post_start_hour"], merged["post_end_hour"] = get_posting_hours(merged)
    merged["post_interval_minutes"] = get_post_interval_minutes(merged)
    merged["daily_limit"] = _coerce_daily_limit(merged.get("daily_limit"))
    _save_json(CONFIG_FILE, merged)
    return merged


def load_state() -> dict:
    state = dict(DEFAULT_STATE)
    data = _load_json(STATE_FILE, DEFAULT_STATE)
    state.update(data)
    for key in ("known", "queue", "posted", "posted_keys", "failed"):
        if not isinstance(state.get(key), list):
            state[key] = []
    # 영구 게시 이력 키가 없던 이전 상태도 posted 기록에서 복원한다.
    posted_keys: list[str] = []
    seen: set[str] = set()
    for raw in state.get("posted_keys") or []:
        key = str(raw or "").strip()
        if key and key not in seen:
            seen.add(key)
            posted_keys.append(key)
    for entry in state.get("posted") or []:
        if not isinstance(entry, dict):
            continue
        for key in item_keys(entry):
            if key not in seen:
                seen.add(key)
                posted_keys.append(key)
    state["posted_keys"] = posted_keys
    return state


def save_state(state: dict) -> None:
    for key in ("known", "queue", "posted", "posted_keys", "failed"):
        if not isinstance(state.get(key), list):
            state[key] = []
    # known은 오래된 키부터 버리되, observe_inventory가 현재 인벤토리 키를
    # 항상 뒤쪽에 다시 쌓으므로 현재 항목의 키는 유지된다.
    if len(state["known"]) > KNOWN_KEY_LIMIT:
        state["known"] = state["known"][-KNOWN_KEY_LIMIT:]
    if len(state["posted"]) > POSTED_HISTORY_LIMIT:
        state["posted"] = state["posted"][-POSTED_HISTORY_LIMIT:]
    if len(state["posted_keys"]) > POSTED_KEY_LIMIT:
        state["posted_keys"] = state["posted_keys"][-POSTED_KEY_LIMIT:]
    if len(state["failed"]) > FAILED_HISTORY_LIMIT:
        state["failed"] = state["failed"][-FAILED_HISTORY_LIMIT:]
    _save_json(STATE_FILE, state)


# ---------------------------------------------------------------- queue/state
def _norm_url_key(raw: str) -> str:
    value = str(raw or "").strip()
    if not value.startswith(("http://", "https://")):
        return ""
    try:
        parsed = urllib.parse.urlparse(value)
        host = (parsed.hostname or "").lower()
        if host.startswith("www."):
            host = host[4:]
        path = re.sub(r"/+$", "", parsed.path or "")
        if not host or not path:
            return ""
        return f"{host}{path}"
    except Exception:
        return ""


def _norm_text_key(raw: str) -> str:
    return re.sub(r"\s+", " ", str(raw or "")).strip().lower()


def _dedupe_title_key(item: dict) -> str:
    """같은 기사인지 판별할 대표 제목 키(가능하면 AI 제목 우선)."""
    for field in ("aiTitle", "blogTitle", "title"):
        value = re.sub(r"\s+", " ", str(item.get(field) or "")).strip()
        if not value:
            continue
        value = re.sub(r"^\[(?:쉬운기사|쉬운뉴스)\]\s*", "", value).strip()
        key = _norm_text_key(value)[:90]
        if len(key) >= 4 and key != "쉬운뉴스 새 이슈":
            return key
    return ""


def item_keys(item: dict) -> list[str]:
    """같은 기사 판별에 쓰는 정규화 키 목록(URL·키워드·대표 제목)."""
    keys: list[str] = []

    def add(key: str) -> None:
        if key and key not in keys:
            keys.append(key)

    for field in ("originalUrl", "url"):
        url_key = _norm_url_key(str(item.get(field) or ""))
        if url_key:
            add(f"url:{url_key}")
    keyword = _norm_text_key(str(item.get("keyword") or ""))
    if keyword:
        add(f"kw:{keyword}")
    title_key = _dedupe_title_key(item)
    if title_key:
        add(f"ttl:{title_key}")
    article_id = str(item.get("articleId") or "").strip().lower()
    if article_id:
        add(f"aid:{article_id}")
    return keys


def _clean_blog_title(item: dict) -> str:
    for field in ("aiTitle", "title", "keyword"):
        value = re.sub(r"\s+", " ", str(item.get(field) or "")).strip()
        if value:
            return value[:90]
    return "쉬운뉴스 새 이슈"


def _blog_editor_title(item: dict) -> str:
    title = str(item.get("blogTitle") or _clean_blog_title(item)).strip()
    title = re.sub(r"^\[(?:쉬운기사|쉬운뉴스)\]\s*", "", title).strip()
    return title or "쉬운뉴스 새 이슈"


def _extract_summary_intro(item: dict) -> str:
    """AI 기사 첫 문단의 '이 기사는 ... 내용이에요.' 소개 문장을 꺼낸다."""
    summary = str(item.get("aiSummary") or "").strip()
    if not summary:
        return ""
    paragraphs = re.findall(r"<p[^>]*>(.*?)</p>", summary, re.S | re.I)
    for raw in paragraphs:
        text = H.unescape(re.sub(r"<[^>]+>", " ", raw))
        text = re.sub(r"\s+", " ", text).strip()
        if re.match(r"^(?:이|이번)\s*기사는", text):
            return text[:300]
    return ""


def _lookup_inventory_data(item: dict) -> dict:
    """이전 대기열 항목의 키워드/URL로 현재 인벤토리 원본 데이터를 찾는다."""
    keyword = _norm_text_key(str(item.get("keyword") or ""))
    urls = {
        str(item.get(field) or "").strip()
        for field in ("url", "originalUrl")
        if str(item.get(field) or "").strip()
    }
    if not keyword and not urls:
        return {}
    try:
        import fetch
        url, key = fetch._supabase_config()
        if not url or not key:
            return {}
        rows = fetch._supabase_request(
            url,
            key,
            "/rest/v1/inventory_items?select=mode,position,keyword,data"
            "&order=mode.asc,position.asc",
        )
    except Exception:
        return {}
    if not isinstance(rows, list):
        return {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        data = row.get("data") if isinstance(row.get("data"), dict) else {}
        row_keyword = _norm_text_key(
            str(row.get("keyword") or data.get("keyword") or "")
        )
        row_urls = {
            str(data.get(field) or "").strip()
            for field in ("url", "originalUrl")
            if str(data.get(field) or "").strip()
        }
        if (keyword and row_keyword == keyword) or (urls and urls & row_urls):
            result = dict(data)
            if row.get("keyword") and not result.get("keyword"):
                result["keyword"] = row.get("keyword")
            return result
    return {}


def _lookup_summary_intro(item: dict) -> str:
    """이전 대기열 항목에 소개 문장이 없으면 현재 인벤토리에서 찾아 보완한다."""
    data = _lookup_inventory_data(item)
    return _extract_summary_intro(data) if data else ""


_HASHTAG_ROLE_WORDS = {
    "대통령", "의원", "장관", "대표", "위원장", "시장", "도지사", "총리",
    "검사", "판사", "교수", "연구원", "기자", "앵커", "후보", "의장",
    "수석", "비서관", "차관", "감독", "코치", "선수",
}
_HASHTAG_HANJA_MAP = str.maketrans(
    {
        "美": "미", "李": "이", "曺": "조", "韓": "한", "與": "여",
        "野": "야", "尹": "윤", "文": "문", "安": "안", "朴": "박",
        "金": "김", "故": "고",
    }
)
_HASHTAG_PARTICLES = sorted(
    {
        "에서는", "으로는", "에게는", "까지는", "부터는", "이라는", "이라고",
        "라면서", "하면서", "하지만", "이지만", "이며", "하며", "에서", "에게",
        "한테", "으로", "보다", "처럼", "같이", "까지", "부터", "라며", "라는",
        "하고", "와의", "과의", "에서도", "으로도", "에서의", "에게도", "에는",
        "으로서", "에서부터", "인데", "씨", "을", "를", "이", "가", "은", "는",
        "의", "에", "로", "와", "과", "도", "만", "께", "서",
    },
    key=len,
    reverse=True,
)
_HASHTAG_EXTRA_STOPWORDS = {
    "반발", "실패", "통과", "성공", "논란", "충격", "결국", "속보", "단독",
    "종합", "영상", "포토", "오늘", "내일", "모레", "이번", "지난", "최근",
    "현재", "앞으로", "관련", "기사", "뉴스", "이슈", "화제", "주목", "관심",
    "전망", "분석", "연구", "발표", "공개", "결정", "논의", "대응", "방안",
    "대책", "계획", "추진", "강화", "확대", "축소", "개선", "해결", "지원",
    "제공", "마련", "실시", "운영", "진행", "개최", "시작", "종료", "중단",
    "취소", "연기", "요구", "촉구", "주장", "비판", "반박", "해명", "사과",
    "강조", "지적", "설명", "밝힘", "입장", "발언", "성명", "브리핑", "회견",
    "인터뷰", "현장", "사진", "그래픽", "자료", "화면", "장면", "모습", "사건",
    "사고", "문제", "경우", "사실", "내용", "이유", "원인", "결과", "과정",
    "경위", "배경", "전말", "진상", "규명", "수습", "복구", "보상", "처벌",
    "처분", "면담", "회동", "회담", "만남", "방문", "출국", "입국", "귀국",
    "이동", "행진", "집회", "시위", "토론", "설문", "투표", "평가", "진단",
    "예측", "우려", "기대", "주요", "핵심", "긴급", "현지", "외신", "정리",
    "요약", "사람", "사람들", "여성", "남성", "아이", "어린이", "청소년",
    "노인", "누구", "무엇", "어디", "언제", "어떻게", "왜", "아주", "조금",
    "정말", "매우", "너무", "가장", "모두", "다시", "계속", "여전히", "이미",
    "아직", "함께", "같이", "처럼", "보다", "위해", "통해", "대해", "관한",
    "관련된", "따른", "의한", "위한", "통한", "있어", "없어", "했다", "한다",
    "된다", "입니다", "이다", "이라고", "라는", "라며", "하면서", "하지만",
    "그러나", "그런데", "그래서", "때문", "때문에", "또한", "이어", "이어서",
    "및", "등", "등등", "것", "수", "때", "측", "안", "밖", "앞", "뒤", "위",
    "아래", "안팎", "가운데", "새", "새로운", "다른", "같은", "이런", "그런",
    "저런", "어떤", "모든", "여러", "많은", "적지", "상당", "일부", "전체",
    "각", "매", "더", "덜", "잘", "못", "대한", "vs", "직접", "무슨", "자신",
    "따라", "아시나요", "몰려들더니", "나섰다", "검사해", "쓰러져", "모아",
    "올라", "생길", "받아", "드문", "나란히", "합쳐", "지키고", "이길",
    "넣겠나", "답했다", "꾸린다", "빠져야", "할까", "만든", "모았다",
    "이어져", "이어졌", "늘어", "줄어", "올랐", "내렸", "치솟", "찾았다",
    "드러나", "드러났", "전해", "전했다", "밝혀", "밝혔다", "때마다",
    "내용이에요", "이에요", "일이", "커져", "커지자", "제한되나",
}
_HASHTAG_VERB_RE = re.compile(
    r"(?:하다|했다|한다|해요|하여|하며|하고|하기|하지|됩니다|됐다|된다|되어|"
    r"되는|이다|입니다|이라고|이라며|라며|라면|하면|하면서|하며|보며|되고|"
    r"해도|해졌다|졌다|렸다|났다|었다|았다|겠다|겠나|겠|던|까|죠|네요|어요|"
    r"아요|지요|습니다|아냐|인데|해|돼|와서|어서|아서|면서|으니|러|려|려면|"
    r"되나|지자|져|요)$"
)
_HASHTAG_CATEGORY_LABELS = {
    "politics": "정치",
    "economy": "경제",
    "society": "사회",
    "international": "국제",
    "world": "국제",
    "tech": "IT과학",
    "entertainment": "연예",
    "sports": "스포츠",
    "realestate": "부동산",
    "health": "건강의료",
    "education": "교육",
}


def _strip_hashtag_particle(word: str) -> str:
    for suffix in _HASHTAG_PARTICLES:
        if word.endswith(suffix) and len(word) - len(suffix) >= 2:
            return word[: -len(suffix)]
    return word


def _hashtag_tokens(text: str) -> list[str]:
    try:
        import fetch
        key_stopwords = fetch._KEY_STOPWORDS
        normalize_numeric = fetch._normalize_numeric_token
    except Exception:
        key_stopwords = set()
        normalize_numeric = lambda value: value
    stopwords = key_stopwords | _HASHTAG_EXTRA_STOPWORDS
    raw = H.unescape(str(text or "")).translate(_HASHTAG_HANJA_MAP)
    raw = re.sub(r"[^\w가-힣\s]", " ", raw)
    words = [word for word in raw.split() if word]
    tokens: list[str] = []
    index = 0
    while index < len(words):
        word = words[index]
        if (
            len(word) == 1
            and re.fullmatch(r"[가-힣]", word)
            and index + 1 < len(words)
            and words[index + 1] in _HASHTAG_ROLE_WORDS
        ):
            word = word + words[index + 1]
            index += 2
        else:
            index += 1
        word = _strip_hashtag_particle(word)
        word = str(normalize_numeric(word) or "")
        if not word or len(word) < 2:
            continue
        if re.fullmatch(r"[\d%.,]+", word):
            continue
        low = word.lower()
        if low in ("vs", "v"):
            continue
        if low in stopwords:
            continue
        if _HASHTAG_VERB_RE.search(word):
            continue
        if len(word) > 14:
            continue
        if len(re.sub(r"\d+", "", word)) < 2:
            continue
        if any(existing.lower() == low for existing in tokens):
            continue
        tokens.append(word)
    return tokens


def _generate_hashtags(item: dict) -> list[str]:
    """기사 키워드/제목/카테고리에서 블로그 하단용 해시태그를 만든다."""
    if not isinstance(item, dict):
        return ["쉬운뉴스"]
    tags: list[str] = []
    seen: set[str] = set()

    def add(words: list[str], limit: int) -> None:
        if len(tags) >= limit:
            return
        for word in words:
            low = word.lower()
            if low in seen:
                continue
            seen.add(low)
            tags.append(word)
            if len(tags) >= limit:
                break

    add(_hashtag_tokens(str(item.get("keyword") or "")), 4)
    add(
        _hashtag_tokens(
            str(item.get("aiTitle") or item.get("blogTitle") or "")
        ),
        5,
    )
    add(_hashtag_tokens(str(item.get("title") or "")), 5)
    if len(tags) < 4:
        add(_hashtag_tokens(_extract_summary_intro(item)), 5)

    category = re.sub(
        r"[^\w가-힣]", "", str(item.get("categoryLabel") or "").strip()
    )
    if not category or category == "기타":
        category = _HASHTAG_CATEGORY_LABELS.get(
            str(item.get("category") or "").strip().lower(), ""
        )
    if category and category.lower() not in seen:
        tags.append(category)
        seen.add(category.lower())
    if "쉬운뉴스" not in seen:
        tags.append("쉬운뉴스")
    return tags[:8]


def _format_hashtags(item: dict) -> str:
    raw = item.get("hashtags")
    tags: list[str] = []
    if isinstance(raw, list):
        for value in raw:
            tag = re.sub(r"[^\w가-힣]", "", str(value or ""))
            if tag and tag not in tags:
                tags.append(tag)
    elif isinstance(raw, str):
        for value in re.split(r"[\s#]+", raw.strip()):
            tag = re.sub(r"[^\w가-힣]", "", value)
            if tag and tag not in tags:
                tags.append(tag)
    if not tags:
        tags = _generate_hashtags(item)
    return " ".join(f"#{tag}" for tag in tags[:8])


def _queue_snapshot(mode: str, item: dict) -> dict:
    return {
        "mode": mode,
        "keyword": str(item.get("keyword") or "").strip(),
        "title": str(item.get("title") or "").strip(),
        "blogTitle": _clean_blog_title(item),
        "summaryIntro": _extract_summary_intro(item),
        "hashtags": _generate_hashtags(item),
        "image": str(item.get("image") or "").strip(),
        "url": str(item.get("url") or "").strip(),
        "originalUrl": str(item.get("originalUrl") or "").strip(),
        "queuedAt": _now_iso(),
        "attempts": 0,
        "lastError": "",
    }


def _posted_key_set(state: dict) -> set[str]:
    keys = {
        str(key)
        for key in state.get("posted_keys") or []
        if str(key).strip()
    }
    for entry in state.get("posted") or []:
        if isinstance(entry, dict):
            keys.update(item_keys(entry))
    return keys


def _remember_posted_keys(state: dict, item: dict) -> set[str]:
    keys = list(state.get("posted_keys") or [])
    seen = {str(key) for key in keys if str(key).strip()}
    for key in item_keys(item):
        if key not in seen:
            seen.add(key)
            keys.append(key)
    state["posted_keys"] = keys
    return seen


def _sanitize_queue(
    queue: list,
    posted_keys: set[str],
) -> tuple[list[dict], list[dict]]:
    """대기열에서 이미 게시된 기사와 중복 항목을 제거한다(먼저 들어온 항목 유지)."""
    cleaned: list[dict] = []
    dropped: list[dict] = []
    seen_keys: set[str] = set()
    for raw in queue or []:
        if not isinstance(raw, dict):
            dropped.append({"keyword": str(raw)})
            continue
        keys = set(item_keys(raw))
        if not keys or (keys & posted_keys) or (keys & seen_keys):
            dropped.append(raw)
            continue
        seen_keys.update(keys)
        cleaned.append(raw)
    return cleaned, dropped


def observe_inventory(
    news: list[dict],
    search: list[dict],
    *,
    include_search: bool = False,
    initial: bool = False,
) -> list[dict]:
    """새로 등장한 이슈를 대기열에 추가한다.

    - 최초 실행(initial=True)에는 현재 인벤토리를 '이미 본 이슈'로만 기록한다.
    - 키워드은 항상 known에 기록하되, include_search=True일 때만 게시 대기열에 넣는다.
      (나중에 키워드 옵션을 켜도 과거 키워드 18개가 한꺼번에 올라가지 않게 함)
    - 이미 게시된 기사(posting keys)와 대기열에 이미 있는 기사는 다시 넣지 않는다.
    """
    state = load_state()
    known_list = [
        str(key) for key in state.get("known", []) if str(key).strip()
    ]
    known_set = set(known_list)
    posted_keys = _posted_key_set(state)
    queue, _ = _sanitize_queue(state.get("queue") or [], posted_keys)
    queue_keys: set[str] = set()
    for queued in queue:
        queue_keys.update(item_keys(queued))
    first_run = bool(initial or not state.get("initialized"))

    entries: list[tuple[str, dict]] = [("news", item) for item in news if isinstance(item, dict)]
    entries += [("search", item) for item in search if isinstance(item, dict)]
    newly_queued: list[dict] = []
    current_keys: list[str] = []

    for mode, item in entries:
        keys = item_keys(item)
        if not keys:
            continue
        keys_set = set(keys)
        current_keys.extend(keys)
        already_known = bool(keys_set & known_set)
        already_queued = bool(keys_set & queue_keys)
        already_posted = bool(keys_set & posted_keys)
        known_set.update(keys)
        if first_run or already_known:
            continue
        if mode == "search" and not include_search:
            continue
        if already_queued or already_posted:
            continue
        snapshot = _queue_snapshot(mode, item)
        if not snapshot["keyword"] and not snapshot["url"]:
            continue
        snapshot_keys = set(item_keys(snapshot))
        if (snapshot_keys & posted_keys) or (snapshot_keys & queue_keys):
            continue
        queue.append(snapshot)
        newly_queued.append(snapshot)
        queue_keys.update(snapshot_keys)
        known_set.update(snapshot_keys)

    # 현재 인벤토리 항목의 키는 항상 known 뒤쪽에 최신으로 유지해
    # 오래 실행해도 같은 현재 기사가 매 주기 새 이슈로 다시 대기열에 쌓이지 않게 한다.
    current_unique = list(dict.fromkeys(current_keys))
    current_set = set(current_unique)
    historical = [key for key in known_list if key not in current_set]
    historical_set = set(historical)
    extra = [
        key
        for key in known_set
        if key not in historical_set and key not in current_set
    ]
    known_ordered = list(dict.fromkeys([*historical, *extra, *current_unique]))
    if len(known_ordered) > KNOWN_KEY_LIMIT:
        known_ordered = known_ordered[-KNOWN_KEY_LIMIT:]

    state["initialized"] = True
    state["known"] = known_ordered
    state["queue"] = queue
    save_state(state)
    return newly_queued

def pending_count() -> int:
    state = load_state()
    return len(state.get("queue") or [])


def _current_inventory_items() -> list[dict]:
    """현재 Supabase 인벤토리의 이슈 목록을 반환한다."""
    try:
        import fetch
        url, key = fetch._supabase_config()
        if not url or not key:
            return []
        rows = fetch._supabase_request(
            url,
            key,
            "/rest/v1/inventory_items?select=mode,keyword,data",
        )
    except Exception:
        return []
    if not isinstance(rows, list):
        return []
    items: list[dict] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        data = row.get("data") if isinstance(row.get("data"), dict) else {}
        item = dict(data)
        item["keyword"] = str(item.get("keyword") or row.get("keyword") or "").strip()
        item["mode"] = str(row.get("mode") or "news")
        if item["keyword"]:
            items.append(item)
    return items


def _queue_item_in_inventory(item: dict, current_items: list[dict]) -> bool:
    if not isinstance(item, dict):
        return False
    keys = set(item_keys(item))
    if not keys:
        return False
    mode = str(item.get("mode") or "news")
    for current in current_items:
        if str(current.get("mode") or "news") != mode:
            continue
        if keys & set(item_keys(current)):
            return True
    return False


def prune_stale_queue(
    news: list[dict] | None = None,
    search: list[dict] | None = None,
) -> list[dict]:
    """현재 인벤토리에 더 이상 없거나 중복·이미 게시된 대기열 항목을 제거한다."""
    state = load_state()
    queue = state.get("queue") or []
    if not queue:
        return []
    if news is None and search is None:
        current_items = _current_inventory_items()
    else:
        current_items = []
        for mode, items in (("news", news or []), ("search", search or [])):
            for item in items:
                if not isinstance(item, dict):
                    continue
                copied = dict(item)
                copied["mode"] = mode
                current_items.append(copied)
    filtered = queue
    removed: list[dict] = []
    if current_items:
        filtered = []
        for item in queue:
            if isinstance(item, dict) and _queue_item_in_inventory(item, current_items):
                filtered.append(item)
            else:
                removed.append(item if isinstance(item, dict) else {"keyword": str(item)})
    cleaned, dropped = _sanitize_queue(filtered, _posted_key_set(state))
    removed.extend(dropped)
    if removed:
        state["queue"] = cleaned
        save_state(state)
    return removed

def clear_queue() -> int:
    state = load_state()
    count = len(state.get("queue") or [])
    state["queue"] = []
    save_state(state)
    return count


# ---------------------------------------------------------------- browser helpers
def _require_playwright():
    try:
        from playwright.sync_api import sync_playwright  # type: ignore
        return sync_playwright
    except Exception as exc:  # pragma: no cover
        raise RuntimeError(
            "Playwright가 설치되지 않았습니다. .venv/bin/pip install playwright 후 다시 시도하세요."
        ) from exc


def _is_naver_cookie(cookie: dict) -> bool:
    domain = str(cookie.get("domain") or "").lower()
    return any(part in domain for part in ("naver.com", "naver.net"))


def _save_session_cookies(context) -> int:
    """NID_AUT/NID_SES 같은 세션 쿠키까지 로컬 파일에 저장한다.

    Chrome 프로필은 세션 쿠키(expires=-1)를 브라우저 종료 시 버리기 때문에,
    로그인 직후 쿠키를 별도로 저장했다가 다음 자동 게시 브라우저에 복원한다.
    """
    try:
        cookies = [c for c in context.cookies() if _is_naver_cookie(c)]
        if not cookies:
            return 0
        SESSION_COOKIE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SESSION_COOKIE_FILE.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps({"savedAt": _now_iso(), "cookies": cookies}, ensure_ascii=False),
            encoding="utf-8",
        )
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        tmp.replace(SESSION_COOKIE_FILE)
        return len(cookies)
    except Exception:
        return 0


def _restore_session_cookies(context) -> int:
    try:
        if not SESSION_COOKIE_FILE.exists():
            return 0
        payload = json.loads(SESSION_COOKIE_FILE.read_text(encoding="utf-8"))
        cookies = payload.get("cookies") if isinstance(payload, dict) else None
        if not isinstance(cookies, list):
            return 0
        now = time.time()
        valid: list[dict] = []
        for cookie in cookies:
            if not isinstance(cookie, dict) or not _is_naver_cookie(cookie):
                continue
            expires = cookie.get("expires")
            if isinstance(expires, (int, float)) and expires > 0 and expires < now:
                continue
            valid.append(cookie)
        if valid:
            context.add_cookies(valid)
        return len(valid)
    except Exception:
        return 0


def _find_chrome_binary() -> str:
    override = (
        os.environ.get("NAVER_BLOG_CHROME_PATH")
        or os.environ.get("CHROME_PATH")
        or ""
    ).strip()
    if override:
        return override
    channel = os.environ.get("NAVER_BLOG_CHROME_CHANNEL", "chrome").strip()
    candidates: list[str] = []
    if channel and channel not in ("chrome", "chromium"):
        found = shutil.which(channel)
        if found:
            candidates.append(found)
    candidates.extend(
        [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            shutil.which("google-chrome") or "",
            shutil.which("chromium") or "",
            shutil.which("chromium-browser") or "",
        ]
    )
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    raise RuntimeError(
        "Chrome 실행 파일을 찾지 못했습니다. NAVER_BLOG_CHROME_PATH로 경로를 지정해 주세요."
    )


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _save_browser_session(port: int, pid: int) -> None:
    try:
        PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        BROWSER_SESSION_FILE.write_text(
            json.dumps({"port": port, "pid": pid, "startedAt": _now_iso()}),
            encoding="utf-8",
        )
    except Exception:
        pass


def _connect_managed_browser(playwright):
    """이미 열려 있는 전용 Chrome 창에 CDP로 다시 연결한다."""
    try:
        if not BROWSER_SESSION_FILE.exists():
            return None
        data = json.loads(BROWSER_SESSION_FILE.read_text(encoding="utf-8"))
        port = int(data.get("port") or 0)
        if port <= 0:
            return None
        browser = playwright.chromium.connect_over_cdp(
            f"http://127.0.0.1:{port}", timeout=1500
        )
        if not browser.contexts:
            try:
                browser.close()
            except Exception:
                pass
            return None
        return browser
    except Exception:
        return None


def _managed_browser_field(pid: int, field: str) -> str:
    try:
        result = subprocess.run(
            ["ps", "-p", str(pid), "-o", f"{field}="],
            capture_output=True,
            text=True,
            timeout=2,
        )
        return result.stdout.strip()
    except Exception:
        return ""


def _shutdown_managed_browser() -> None:
    """관리 중인 전용 Chrome 프로세스를 종료한다 (명시적 세션 종료 시에만 사용)."""
    try:
        data = json.loads(BROWSER_SESSION_FILE.read_text(encoding="utf-8"))
    except Exception:
        data = {}
    pid = data.get("pid")
    if isinstance(pid, int) and pid > 1:
        command = _managed_browser_field(pid, "command")
        if str(PROFILE_DIR) in command:
            try:
                os.kill(pid, signal.SIGTERM)
            except Exception:
                pass
            deadline = time.time() + 5
            while time.time() < deadline:
                state = _managed_browser_field(pid, "stat")
                if not state or state.startswith("Z"):
                    break
                time.sleep(0.15)
    try:
        BROWSER_SESSION_FILE.unlink(missing_ok=True)
    except OSError:
        pass


def _launch_browser(playwright, *, headless: bool, persistent: bool):
    channel = os.environ.get("NAVER_BLOG_CHROME_CHANNEL", "chrome")
    if not persistent:
        return playwright.chromium.launch(channel=channel, headless=headless)

    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    browser = _connect_managed_browser(playwright)
    if browser is None:
        port = _free_port()
        args = [
            _find_chrome_binary(),
            f"--user-data-dir={PROFILE_DIR}",
            f"--remote-debugging-port={port}",
            "--remote-debugging-address=127.0.0.1",
            "--window-size=1280,900",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-blink-features=AutomationControlled",
            "--lang=ko-KR",
        ]
        if headless:
            args.append("--headless=new")
        args.append("about:blank")
        process = subprocess.Popen(
            args,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
        )
        endpoint = f"http://127.0.0.1:{port}"
        deadline = time.time() + 15
        last_error = ""
        while time.time() < deadline:
            if process.poll() is not None:
                raise RuntimeError(
                    "전용 Chrome이 즉시 종료되었습니다. "
                    f"프로필이 다른 Chrome 창에서 사용 중일 수 있습니다. ({PROFILE_DIR})"
                )
            try:
                browser = playwright.chromium.connect_over_cdp(
                    endpoint, timeout=2000
                )
                break
            except Exception as exc:
                last_error = str(exc)
                time.sleep(0.3)
        if browser is None:
            try:
                process.terminate()
            except Exception:
                pass
            raise RuntimeError(f"전용 Chrome CDP 연결에 실패했습니다: {last_error}")
        _save_browser_session(port, process.pid)

    context = browser.contexts[0]
    _restore_session_cookies(context)
    for origin in ("https://blog.naver.com", "https://nid.naver.com"):
        try:
            context.grant_permissions(
                ["clipboard-read", "clipboard-write"], origin=origin
            )
        except Exception:
            pass
    return context


def _has_login_cookies(context) -> bool:
    try:
        cookies = context.cookies(
            ["https://blog.naver.com", "https://nid.naver.com", "https://www.naver.com"]
        )
    except Exception:
        return False
    names = {str(cookie.get("name") or "") for cookie in cookies}
    return "NID_AUT" in names and "NID_SES" in names


def _clear_login_session(context) -> None:
    """만료된 로그인 세션을 지워 [네이버 로그인] 클릭 시 로그인 화면이 뜨게 한다."""
    for name in ("NID_AUT", "NID_SES", "NID_JST", "nid_inf", "JSESSIONID"):
        try:
            context.clear_cookies(name=name)
        except Exception:
            pass
    try:
        SESSION_COOKIE_FILE.unlink(missing_ok=True)
    except OSError:
        pass


def _has_valid_login_session(context, page) -> bool:
    """저장된 쿠키가 실제로 네이버 로그인 상태인지 서버 응답으로 확인한다."""
    if not _has_login_cookies(context):
        return False
    try:
        page.goto(
            "https://blog.naver.com/MyBlog.naver",
            wait_until="domcontentloaded",
            timeout=20_000,
        )
        page.wait_for_timeout(1000)
    except Exception:
        return False
    url = str(getattr(page, "url", "") or "")
    return "nid.naver.com" not in url and "nidlogin" not in url and "blog.naver.com" in url


def _extract_blog_id(url: str) -> str:
    value = str(url or "")
    if not value:
        return ""
    try:
        parsed = urllib.parse.urlparse(value)
    except Exception:
        return ""
    if "blog.naver.com" not in (parsed.hostname or "").lower():
        return ""
    query = urllib.parse.parse_qs(parsed.query)
    if query.get("blogId"):
        candidate = str(query["blogId"][0]).strip()
        if re.fullmatch(r"[A-Za-z0-9_-]{2,40}", candidate):
            return candidate
    parts = [part for part in (parsed.path or "").split("/") if part]
    reserved = {
        "PostWriteForm.naver",
        "GoBlogWrite.naver",
        "MyBlog.naver",
        "PostView.naver",
        "PostList.naver",
        "SectionList.naver",
        "RabbitWrite.naver",
        "AfterWrite.naver",
    }
    for part in parts:
        if part in reserved:
            continue
        if part.lower().endswith(".naver"):
            continue
        if re.fullmatch(r"[A-Za-z0-9_-]{2,40}", part) and not part.isdigit():
            return part
    return ""


def _safe_filename_part(raw: str) -> str:
    value = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", str(raw or ""))
    value = re.sub(r"\s+", " ", value).strip()
    return (value[:50].strip() or "issue")


def _download_thumbnail_image(
    item: dict, config: dict, emit: Emit | None = None
) -> Path | None:
    """기사 대표 사진을 네이버 블로그 썸네일(대표이미지)용으로 내려받는다."""
    image_url = str(item.get("image") or "").strip()
    if not image_url.startswith(("http://", "https://")):
        try:
            inventory_item = _lookup_inventory_data(item)
            image_url = str(inventory_item.get("image") or "").strip()
        except Exception:
            image_url = ""
    if not image_url.startswith(("http://", "https://")):
        _emit(emit, "warning", "썸네일 이미지 주소가 없어 대표이미지를 설정하지 못합니다.")
        return None
    site_url = str(config.get("site_url") or "https://easynews-kr.vercel.app").rstrip("/")
    candidates = [
        image_url,
        f"{site_url}/api/image?url={urllib.parse.quote(image_url, safe='')}",
    ]
    last_error = ""
    image_bytes = b""
    for candidate in candidates:
        try:
            request = urllib.request.Request(
                candidate,
                headers={
                    "User-Agent": (
                        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
                    ),
                    "Referer": "https://n.news.naver.com/",
                    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                },
            )
            with urllib.request.urlopen(request, timeout=15) as response:
                data = response.read(12 * 1024 * 1024 + 1)
                content_type = (
                    str(response.headers.get("Content-Type") or "")
                    .split(";", 1)[0]
                    .strip()
                    .lower()
                )
            if len(data) < 1024:
                raise RuntimeError("이미지 데이터가 너무 작습니다.")
            if len(data) > 12 * 1024 * 1024:
                raise RuntimeError("이미지 크기가 너무 큽니다.")
            if not content_type.startswith("image/") and not (
                data.startswith(b"\xff\xd8\xff")
                or data.startswith(b"\x89PNG\r\n\x1a\n")
                or data.startswith(b"GIF8")
                or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")
            ):
                raise RuntimeError(f"이미지가 아닌 응답({content_type or 'unknown'})")
            image_bytes = data
            break
        except Exception as exc:
            last_error = str(exc)[:160]
            continue
    if not image_bytes:
        _emit(emit, "warning", f"썸네일 이미지를 내려받지 못했습니다: {last_error}")
        return None
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        extension = ".png"
    elif image_bytes.startswith(b"GIF8"):
        extension = ".gif"
    elif image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP":
        extension = ".webp"
    else:
        extension = ".jpg"
    THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
    keyword = str(item.get("keyword") or item.get("blogTitle") or "issue")
    output_path = THUMBNAILS_DIR / (
        f"{time.strftime('%Y%m%d_%H%M%S')}_{_safe_filename_part(keyword)}{extension}"
    )
    output_path.write_bytes(image_bytes)
    _emit(emit, "info", f"썸네일 이미지 저장 완료: {output_path.name}")
    return output_path


def _ensure_archive_url(site_url: str, mode: str, item: dict) -> str:
    """기사 스냅샷을 아카이브에 저장하고 영구 페이지 URL을 돌려준다."""
    import urllib.request
    import json as _json

    payload = _json.dumps(
        {"mode": mode, "item": item},
        ensure_ascii=False,
    ).encode("utf-8")
    request = urllib.request.Request(
        site_url + "/api/articles",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        data = _json.loads(response.read().decode("utf-8"))
    path = str(data.get("url") or "")
    if not path and data.get("id"):
        path = f"/article/{data['id']}"
    if not path:
        raise RuntimeError("아카이브 페이지 주소를 받지 못했습니다.")
    return path if path.startswith(("http://", "https://")) else site_url + path


def _capture_issue_screenshot(
    item: dict, config: dict, emit: Emit | None = None
) -> Path:
    """Vercel 아카이브 페이지를 전체 스크린샷 PNG로 저장한다."""
    sync_playwright = _require_playwright()
    site_url = str(config.get("site_url") or "https://easynews-kr.vercel.app").rstrip("/")
    keyword = str(item.get("keyword") or "").strip()
    mode = str(item.get("mode") or "news")
    if not keyword:
        raise RuntimeError("캡처할 이슈 키워드가 없습니다.")

    DRAFTS_DIR.mkdir(parents=True, exist_ok=True)
    filename = (
        f"{time.strftime('%Y%m%d_%H%M%S')}_{_safe_filename_part(keyword)}.png"
    )
    output_path = DRAFTS_DIR / filename
    _emit(emit, "info", f"상세페이지 스크린샷 생성 중: {keyword}")

    inventory_item = _lookup_inventory_data(item)
    archive_item = dict(inventory_item or {})
    archive_item.update(
        {
            k: v
            for k, v in item.items()
            if v not in (None, "") and k not in ("mode",)
        }
    )
    archive_item["keyword"] = keyword
    archive_url = _ensure_archive_url(site_url, mode, archive_item)

    with sync_playwright() as p:
        browser = _launch_browser(p, headless=True, persistent=False)
        try:
            # 네이버 블로그에 첨부할 이미지는 모바일 화면 기준으로 캡처한다.
            context = browser.new_context(
                viewport={"width": 390, "height": 844},
                screen={"width": 390, "height": 844},
                device_scale_factor=2,
                is_mobile=True,
                has_touch=True,
                locale="ko-KR",
                timezone_id="Asia/Seoul",
            )
            page = context.new_page()
            page.goto(archive_url, wait_until="domcontentloaded", timeout=30_000)
            page.wait_for_selector("main", timeout=30_000)
            page.wait_for_timeout(1200)
            page.add_style_tag(
                content=(
                    "header, [data-capture-hide] { display: none !important; }"
                    "html, body { position: static !important; inset: auto !important;"
                    " height: auto !important; overflow: visible !important;"
                    " touch-action: auto !important; background: #0b0f16 !important; }"
                    ".fixed.inset-0.overflow-y-auto { position: static !important;"
                    " inset: auto !important; height: auto !important;"
                    " overflow: visible !important; }"
                    "main { max-width: 100% !important; padding-top: 16px !important; }"
                )
            )
            page.wait_for_function(
                """() => Array.from(document.images).every(
                    (img) => img.complete
                )""",
                timeout=30_000,
            )
            height = int(
                page.evaluate(
                    """() => Math.max(
                        document.body.scrollHeight,
                        document.documentElement.scrollHeight,
                        document.querySelector('main')?.getBoundingClientRect().height || 0
                    )"""
                )
                or 844
            )
            page.set_viewport_size(
                {"width": 390, "height": max(844, min(height + 24, 12000))}
            )
            page.wait_for_timeout(400)
            page.screenshot(path=str(output_path), full_page=True)
            if not output_path.exists() or output_path.stat().st_size <= 0:
                raise RuntimeError("스크린샷 이미지가 비어 있습니다.")
            _emit(emit, "info", f"스크린샷 저장 완료: {output_path.name}")
            return output_path
        finally:
            try:
                browser.close()
            except Exception:
                pass

# ---------------------------------------------------------------- login
def login_naver_blog(
    emit: Emit | None = None, timeout: int = 300
) -> dict:
    """전용 Chrome 프로필을 열어 사용자가 직접 네이버 로그인을 마칠 때까지 기다린다."""
    if not _BROWSER_LOCK.acquire(blocking=False):
        raise BlogBusyError("네이버 블로그 브라우저가 이미 사용 중입니다.")
    sync_playwright = _require_playwright()
    try:
        _emit(emit, "info", "네이버 로그인 창을 엽니다. 열린 Chrome 창에서 직접 로그인해 주세요.")
        with sync_playwright() as p:
            context = _launch_browser(p, headless=False, persistent=True)
            try:
                page = context.pages[0] if context.pages else context.new_page()
                reused_session = _has_valid_login_session(context, page)
                if not reused_session:
                    _clear_login_session(context)
                    try:
                        page.goto(
                            "https://nid.naver.com/nidlogin.login",
                            wait_until="domcontentloaded",
                            timeout=30_000,
                        )
                    except Exception:
                        pass
                    started = time.time()
                    while time.time() - started < timeout:
                        if _has_login_cookies(context):
                            try:
                                page.wait_for_timeout(700)
                            except Exception:
                                pass
                            break
                        if not context.pages or all(pg.is_closed() for pg in context.pages):
                            raise RuntimeError("로그인 창이 닫혔습니다.")
                        try:
                            page.wait_for_timeout(1000)
                        except Exception:
                            time.sleep(1)
                    if not _has_login_cookies(context):
                        raise TimeoutError("네이버 로그인 시간이 초과되었습니다.")
                saved_cookies = _save_session_cookies(context)
                config = load_config()
                blog_id = str(config.get("blog_id") or "").strip()
                if not blog_id and not reused_session:
                    # 글쓰기 창은 열지 않고 블로그 홈에서 블로그 ID만 확인한다.
                    try:
                        page.goto(
                            "https://blog.naver.com/MyBlog.naver",
                            wait_until="domcontentloaded",
                            timeout=15_000,
                        )
                        page.wait_for_timeout(1500)
                        blog_id = _extract_blog_id(page.url)
                        if not blog_id:
                            for frame in page.frames:
                                blog_id = _extract_blog_id(frame.url)
                                if blog_id:
                                    break
                    except Exception:
                        blog_id = ""
                if not blog_id and reused_session:
                    blog_id = _extract_blog_id(page.url)
                saved_cookies = max(saved_cookies, _save_session_cookies(context))
                config = save_config(
                    blog_id=blog_id or config.get("blog_id") or "",
                    logged_in_at=_now_iso(),
                )
                message = (
                    "이미 로그인된 네이버 세션을 확인했습니다. 기존 세션을 유지합니다."
                    if reused_session
                    else "네이버 로그인 세션을 저장했습니다."
                )
                _emit(
                    emit,
                    "success",
                    message
                    + (f" (블로그 ID: {config.get('blog_id')})" if config.get("blog_id") else "")
                    + (f" · 쿠키 {saved_cookies}개" if saved_cookies else ""),
                )
                return {"ok": True, "blog_id": config.get("blog_id") or ""}
            finally:
                try:
                    _save_session_cookies(context)
                except Exception:
                    pass
                # 브라우저 창은 닫지 않고 다음 게시에서 그대로 재사용한다.
    finally:
        _BROWSER_LOCK.release()


def logout_naver_blog(emit: Emit | None = None) -> dict:
    """저장된 네이버 로그인 세션과 전용 Chrome 프로필의 쿠키를 모두 종료한다."""
    if not _BROWSER_LOCK.acquire(blocking=False):
        raise BlogBusyError("네이버 블로그 브라우저가 이미 사용 중입니다.")
    sync_playwright = _require_playwright()
    try:
        _emit(emit, "info", "네이버 로그인 세션을 종료합니다.")
        with sync_playwright() as p:
            context = _launch_browser(p, headless=True, persistent=True)
            context.clear_cookies()
        _shutdown_managed_browser()
        try:
            SESSION_COOKIE_FILE.unlink(missing_ok=True)
        except OSError:
            pass
        config = save_config(logged_in_at="")
        _emit(emit, "success", "네이버 로그인 세션을 종료했습니다.")
        return {"ok": True, "blog_id": config.get("blog_id") or ""}
    finally:
        _BROWSER_LOCK.release()


# ---------------------------------------------------------------- editor automation
def _find_editor_frame(page, timeout: float = 30.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        url = str(getattr(page, "url", "") or "")
        if "nid.naver.com" in url or "nidlogin" in url:
            raise NaverLoginRequiredError("네이버 로그인이 필요합니다.")
        for frame in page.frames:
            try:
                selector = (
                    ".se-documentTitle .se-text-paragraph, .se-title-text, "
                    ".se-component.se-text .se-text-paragraph"
                )
                locator = frame.locator(selector).first
                if locator.count() and locator.is_visible(timeout=500):
                    return frame
            except Exception:
                continue
        try:
            page.wait_for_timeout(400)
        except Exception:
            time.sleep(0.4)
    url = str(getattr(page, "url", "") or "")
    if "nid.naver.com" in url or "nidlogin" in url:
        raise NaverLoginRequiredError("네이버 로그인이 필요합니다.")
    raise RuntimeError("네이버 스마트에디터를 찾지 못했습니다.")


def _first_visible(owner, selectors: list[str], timeout: float = 6.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for selector in selectors:
            try:
                locator = owner.locator(selector)
                count = min(locator.count(), 5)
                for index in range(count):
                    candidate = locator.nth(index)
                    if candidate.is_visible(timeout=300):
                        return candidate
            except Exception:
                continue
        try:
            if hasattr(owner, "wait_for_timeout"):
                owner.wait_for_timeout(250)
            else:
                time.sleep(0.25)
        except Exception:
            time.sleep(0.25)
    return None


def _mod_key() -> str:
    return "Meta" if sys.platform == "darwin" else "Control"


def _paste_into(
    page, frame, target, *, html: str | None, text: str, clear: bool = True
) -> None:
    target.click(timeout=6000)
    page.wait_for_timeout(200)
    mod = _mod_key()
    if clear:
        try:
            page.keyboard.press(f"{mod}+A")
            page.keyboard.press("Backspace")
        except Exception:
            pass
    clipboard_ok = False
    try:
        body = frame.locator("body").first
        if html:
            body.evaluate(
                """async (_el, {html, text}) => {
                    const item = new ClipboardItem({
                        'text/html': new Blob([html], { type: 'text/html' }),
                        'text/plain': new Blob([text], { type: 'text/plain' }),
                    });
                    await navigator.clipboard.write([item]);
                }""",
                {"html": html, "text": text},
            )
        else:
            body.evaluate(
                """async (_el, text) => { await navigator.clipboard.writeText(text); }""",
                text,
            )
        clipboard_ok = True
    except Exception:
        clipboard_ok = False
    if clipboard_ok:
        page.keyboard.press(f"{mod}+V")
    else:
        # 클립보드 접근이 막힌 경우 직접 텍스트를 입력한다.
        lines = text.split("\n")
        for index, line in enumerate(lines):
            if index:
                page.keyboard.press("Enter")
            if line:
                page.keyboard.insert_text(line)
    page.wait_for_timeout(500)


def _paste_text_at_cursor(page, frame, text: str) -> None:
    mod = _mod_key()
    clipboard_ok = False
    try:
        body = frame.locator("body").first
        body.evaluate(
            """async (_el, text) => { await navigator.clipboard.writeText(text); }""",
            text,
        )
        clipboard_ok = True
    except Exception:
        clipboard_ok = False
    if clipboard_ok:
        page.keyboard.press(f"{mod}+V")
    else:
        page.keyboard.insert_text(text)
    page.wait_for_timeout(300)


def _save_error_screenshot(page, prefix: str = "error") -> str:
    try:
        ERROR_DIR.mkdir(parents=True, exist_ok=True)
        path = ERROR_DIR / f"{time.strftime('%Y%m%d_%H%M%S')}_{prefix}.png"
        page.screenshot(path=str(path), full_page=False, timeout=5000)
        return str(path)
    except Exception:
        return ""


def _blog_body_html(item: dict, _config: dict | None = None) -> tuple[str, str]:
    keyword = str(item.get("keyword") or "").strip()
    summary_intro = str(
        item.get("summaryIntro") or _extract_summary_intro(item)
    ).strip()
    if summary_intro:
        # 블로그 본문에서는 '이 기사는'으로 시작하지 않고 바로 내용 설명으로 시작한다.
        summary_intro = re.sub(
            r"^(?:이|이번)\s*기사는\s*", "", summary_intro
        ).strip()
    text = summary_intro
    if not text and keyword:
        text = f"{keyword} 관련 새 이슈가 올라왔어요."
    if not text:
        return "", ""
    # 블로그 본문에는 외부 링크(쉬운뉴스 보기·원문 기사 보기)를 넣지 않는다.
    return f"<p>{H.escape(text)}</p>", text


def _blog_text(fragment: str) -> str:
    value = re.sub(
        r"<(script|style)\b[^>]*>.*?</\1\s*>",
        " ",
        str(fragment or ""),
        flags=re.I | re.S,
    )
    value = re.sub(r"<br\s*/?>", " ", value, flags=re.I)
    # 인라인 태그(굵게·하이라이트 span)는 글자를 붙여 이어 쓰고, 블록 태그만 공백으로 나눈다.
    value = re.sub(
        r"</?(?:span|strong|b|em|i|u|mark|small|sub|sup|font|a|code)\b[^>]*>",
        "",
        value,
        flags=re.I,
    )
    value = re.sub(r"<[^>]+>", " ", value)
    value = H.unescape(value)
    value = re.sub(r"\s+", " ", value).strip()
    return re.sub(r"\s+([,.!?;:])", r"\1", value)


def _blog_article_lines(item: dict) -> list[str]:
    # 원문 기사 발췌(content)가 아니라 상세페이지에 보여 주는 AI 쉬운 본문(aiSummary)만 사용한다.
    # 도식·표·수치·막대 블록은 빼고, 텍스트 문단(<p>)만 블로그 본문에 넣는다.
    html = str(item.get("aiSummary") or "").strip()
    if not html:
        return []
    intro = _blog_text(
        str(item.get("summaryIntro") or _extract_summary_intro(item) or "")
    )
    intro_stripped = re.sub(
        r"^(?:이|이번)\s*기사는\s*", "", intro
    ).strip()
    skip_norms = {
        norm
        for norm in (_norm_text_key(intro), _norm_text_key(intro_stripped))
        if norm
    }
    lines: list[str] = []
    for match in re.finditer(r"<p\b[^>]*>(.*?)</p\s*>", html, re.I | re.S):
        text = _blog_text(match.group(1))
        if not text:
            continue
        norm = _norm_text_key(text)
        if norm in skip_norms or norm.startswith("이 기사는 "):
            continue
        if not lines or lines[-1] != text:
            lines.append(text)
    if not lines and not re.search(r"<p\b", html, re.I):
        raw_text = html
        if re.search(r"<[a-z][^>]*>", raw_text, re.I):
            raw_text = re.sub(r"<br\s*/?>", "\n", raw_text, flags=re.I)
            raw_text = re.sub(r"<[^>]+>", " ", raw_text)
        raw_text = H.unescape(raw_text)
        for part in re.split(r"\n+", raw_text):
            text = re.sub(r"\s+", " ", part).strip()
            if not text:
                continue
            norm = _norm_text_key(text)
            if norm in skip_norms or norm.startswith("이 기사는 "):
                continue
            if not lines or lines[-1] != text:
                lines.append(text)
    return lines


def _blog_article_content_html(item: dict) -> tuple[str, str, int]:
    lines = _blog_article_lines(item)
    if not lines:
        return "", "", 0
    paragraphs = [f"<p>{H.escape(line)}</p>" for line in lines]
    # 문단 사이에 빈 줄을 넣어 네이버 블로그에서도 문단이 분명히 구분되게 한다.
    html = "<p><br></p>".join(paragraphs)
    return html, "\n\n".join(lines), len(lines)


def _upload_image_to_editor(
    page,
    frame,
    image_path: Path,
    *,
    emit: Emit | None = None,
    success_message: str = "",
) -> int:
    """이미지 파일을 현재 커서 위치에 첨부하고 완료된 이미지 컴포넌트 인덱스를 돌려준다."""
    image_before = frame.locator(".se-component.se-image").count()
    image_button = _first_visible(
        frame,
        [
            "button.se-image-toolbar-button",
            "button[data-name='image']",
            "button[aria-label*='사진']",
        ],
        timeout=8,
    )
    if image_button is None:
        raise RuntimeError("네이버 블로그 사진 첨부 버튼을 찾지 못했습니다.")
    uploaded = False
    try:
        with page.expect_file_chooser(timeout=10_000) as chooser_info:
            image_button.click()
        chooser_info.value.set_files(str(image_path))
        uploaded = True
    except Exception:
        try:
            file_inputs = frame.locator("input[type='file']")
            if file_inputs.count():
                file_inputs.first.set_input_files(str(image_path))
                uploaded = True
        except Exception:
            uploaded = False
    if not uploaded:
        raise RuntimeError("네이버 블로그 이미지 파일 선택창을 열지 못했습니다.")

    def upload_finished() -> bool:
        try:
            return bool(
                frame.evaluate(
                    """(before) => {
                        const comps = Array.from(document.querySelectorAll('.se-component.se-image'));
                        if (comps.length <= before) return false;
                        return comps.slice(before).some((comp) => {
                            const img = comp.querySelector('img');
                            if (!img) return false;
                            const src = String(img.currentSrc || img.src || '');
                            return /^https?:\\/\\//i.test(src) && img.complete && img.naturalWidth > 0;
                        });
                    }""",
                    image_before,
                )
            )
        except Exception:
            return False

    deadline = time.time() + 50
    landed = False
    while time.time() < deadline:
        if upload_finished():
            landed = True
            break
        for selector in ("button.se-popup-button-confirm", ".se-popup-button-confirm"):
            try:
                loc = frame.locator(selector)
                if loc.count() and loc.first.is_visible(timeout=300):
                    loc.first.click(timeout=1000)
                    break
            except Exception:
                continue
        page.wait_for_timeout(400)
    if not landed:
        upload_finished_retry = time.time() + 3
        while time.time() < upload_finished_retry:
            if upload_finished():
                landed = True
                break
            page.wait_for_timeout(300)
    if not landed:
        raise RuntimeError("네이버 블로그 이미지 업로드 완료를 확인하지 못했습니다.")
    page.wait_for_timeout(400)
    if success_message:
        _emit(emit, "info", success_message)
    count_after = frame.locator(".se-component.se-image").count()
    return max(0, count_after - 1)


def _set_representative_image(page, frame, image_index: int) -> bool:
    """지정한 이미지 컴포넌트를 네이버 블로그 대표이미지로 선택한다."""
    try:
        comps = frame.locator(".se-component.se-image")
        if comps.count() <= image_index:
            return False
        component = comps.nth(image_index)
        button = component.locator("button.se-set-rep-image-button").first
        if not button.count():
            return False
        classes = str(button.get_attribute("class") or "")
        if "se-is-selected" in classes:
            return True
        try:
            component.scroll_into_view_if_needed(timeout=2000)
            component.hover(timeout=2000)
            page.wait_for_timeout(200)
        except Exception:
            pass
        try:
            button.click(timeout=2500)
        except Exception:
            button.evaluate("el => el.click()")
        page.wait_for_timeout(400)
        classes = str(button.get_attribute("class") or "")
        if "se-is-selected" in classes:
            return True
        return bool(
            component.locator(
                "button.se-set-rep-image-button.se-is-selected"
            ).count()
        )
    except Exception:
        return False


def _apply_image_side_extension(page, frame, image_index: int) -> bool:
    """네이버 스마트에디터 사진 너비를 '옆트임'으로 설정한다."""
    try:
        comps = frame.locator(".se-component.se-image")
        if comps.count() <= image_index:
            return False
        component = comps.nth(image_index)
        try:
            component.click(timeout=5000)
        except Exception:
            component.locator(".se-module-image img").first.click(
                timeout=5000, force=True
            )
        page.wait_for_timeout(500)
        buttons = frame.locator(
            "button.se-object-arrangement-extend-toolbar-button"
        )
        target = None
        for index in range(min(buttons.count(), 8)):
            candidate = buttons.nth(index)
            try:
                if candidate.is_visible(timeout=300):
                    target = candidate
                    break
            except Exception:
                continue
        if target is None:
            return False
        classes = str(target.get_attribute("class") or "")
        if "se-is-selected" in classes:
            return True
        target.click(timeout=3000)
        page.wait_for_timeout(500)
        classes = str(target.get_attribute("class") or "")
        if "se-is-selected" in classes:
            return True
        return bool(
            frame.locator(
                "button.se-object-arrangement-extend-toolbar-button.se-is-selected"
            ).count()
        )
    except Exception:
        return False


def _upload_screenshot_to_editor(
    page,
    frame,
    screenshot: Path,
    item: dict,
    config: dict,
    emit: Emit | None = None,
    thumbnail: Path | None = None,
) -> None:
    # 1) 이어쓰기 팝업이 있으면 취소한다.
    for selector in (
        "button.se-popup-button-cancel",
        ".se-popup-button-cancel",
    ):
        try:
            loc = frame.locator(selector)
            if loc.count() and loc.first.is_visible(timeout=500):
                loc.first.click(timeout=1500)
                page.wait_for_timeout(500)
        except Exception:
            pass

    title_text = _blog_editor_title(item)
    title_locator = _first_visible(
        frame,
        [
            ".se-documentTitle .se-text-paragraph",
            ".se-title-text",
            ".se-documentTitle [contenteditable='true']",
        ],
        timeout=10,
    )
    if title_locator is None:
        raise RuntimeError("네이버 블로그 제목 입력칸을 찾지 못했습니다.")
    _paste_into(page, frame, title_locator, html=None, text=title_text)

    body_locator = _first_visible(
        frame,
        [
            ".se-component.se-text .se-text-paragraph",
            ".se-component-content .se-text-paragraph",
            ".se-text-paragraph",
        ],
        timeout=10,
    )
    if body_locator is None:
        raise RuntimeError("네이버 블로그 본문 입력칸을 찾지 못했습니다.")
    html_body, plain_body = _blog_body_html(item, config)
    _paste_into(page, frame, body_locator, html=html_body, text=plain_body)
    try:
        page.keyboard.press("Enter")
        page.keyboard.press("Enter")
    except Exception:
        pass
    page.wait_for_timeout(500)

    if thumbnail is None:
        thumbnail = _download_thumbnail_image(item, config, emit=emit)

    # 상세 스크린샷을 먼저 올리고, 대표이미지(썸네일)는 그 아래쪽에 배치한다.
    screenshot_index = _upload_image_to_editor(
        page,
        frame,
        screenshot,
        emit=emit,
        success_message="네이버 블로그에 스크린샷을 첨부했습니다.",
    )
    try:
        post_para = frame.locator(
            ".se-component.se-image ~ .se-component.se-text .se-text-paragraph"
        ).last
        if post_para.count() and post_para.is_visible(timeout=1000):
            post_para.click()
            page.wait_for_timeout(250)
    except Exception:
        pass

    thumbnail_index: int | None = None
    if thumbnail is not None:
        try:
            thumbnail_index = _upload_image_to_editor(
                page,
                frame,
                thumbnail,
                emit=emit,
                success_message="네이버 블로그 아래쪽에 썸네일 이미지를 첨부했습니다.",
            )
            if _set_representative_image(page, frame, thumbnail_index):
                _emit(
                    emit,
                    "info",
                    "네이버 블로그 대표이미지를 아래쪽 썸네일 이미지로 설정했습니다.",
                )
            else:
                _emit(emit, "warning", "썸네일을 대표이미지로 설정하지 못했습니다.")
        except Exception as exc:
            thumbnail_index = None
            _emit(emit, "warning", f"썸네일 이미지 첨부 실패: {exc}")

    # 업로드한 이미지(상세 스크린샷·대표이미지)를 모두 '옆트임' 너비로 설정한다.
    side_extension_ok = True
    image_indices = [screenshot_index]
    if thumbnail_index is not None:
        image_indices.append(thumbnail_index)
    for image_index in image_indices:
        if not _apply_image_side_extension(page, frame, image_index):
            side_extension_ok = False
    if side_extension_ok:
        _emit(emit, "info", "네이버 블로그 이미지 너비를 옆트임으로 설정했습니다.")
    else:
        _emit(emit, "warning", "일부 이미지의 옆트임 설정을 확인하지 못했습니다.")

    article_html, article_plain, article_count = _blog_article_content_html(item)
    hashtags_line = _format_hashtags(item)
    if article_html or hashtags_line:
        tag_target = None
        try:
            candidate = frame.locator(
                ".se-component.se-image ~ .se-component.se-text .se-text-paragraph"
            ).last
            if candidate.count() and candidate.is_visible(timeout=1500):
                tag_target = candidate
        except Exception:
            tag_target = None
        if tag_target is not None:
            if article_html:
                _paste_into(
                    page,
                    frame,
                    tag_target,
                    html=article_html,
                    text=article_plain,
                    clear=False,
                )
                page.wait_for_timeout(300)
                _emit(
                    emit,
                    "info",
                    f"네이버 블로그 하단에 기사 본문 추가 ({article_count}개 문단)",
                )
                if hashtags_line:
                    try:
                        page.keyboard.press("Enter")
                        page.keyboard.press("Enter")
                        page.wait_for_timeout(200)
                    except Exception:
                        pass
                    _paste_text_at_cursor(page, frame, hashtags_line)
                    page.wait_for_timeout(300)
                    _emit(emit, "info", f"해시태그 추가: {hashtags_line}")
            elif hashtags_line:
                _paste_into(
                    page,
                    frame,
                    tag_target,
                    html=None,
                    text=hashtags_line,
                    clear=False,
                )
                page.wait_for_timeout(300)
                _emit(emit, "info", f"해시태그 추가: {hashtags_line}")
        else:
            if article_html:
                _emit(
                    emit,
                    "warning",
                    "기사 본문을 넣을 위치를 찾지 못해 본문을 추가하지 못했습니다.",
                )
            if hashtags_line:
                _emit(
                    emit,
                    "warning",
                    "해시태그 입력 위치를 찾지 못해 해시태그를 넣지 못했습니다.",
                )

def _select_public_visibility(frame) -> None:
    """가능하면 발행 설정에서 '전체 공개'를 선택한다."""
    try:
        radio = frame.locator("#open_public")
        if not radio.count():
            return
        first = radio.first
        if first.is_checked():
            return
        if first.is_disabled():
            return
        label = frame.locator("label[for='open_public']")
        if label.count() and label.first.is_visible(timeout=800):
            label.first.click(timeout=1500)
        else:
            first.check(force=True, timeout=1500)
    except Exception:
        pass


def _draft_count_text(owner) -> str:
    try:
        loc = owner.locator("button[class*='save_count_btn']")
        if loc.count():
            first = loc.first
            return (
                str(first.get_attribute("aria-label") or "").strip()
                or str(first.inner_text() or "").strip()
            )
    except Exception:
        pass
    return ""


def _save_draft(page, frame, owners, emit: Emit | None = None) -> str:
    save_button = None
    save_owner = None
    for owner in owners:
        save_button = _first_visible(
            owner,
            [
                "button[class*='save_btn']",
            ],
            timeout=4,
        )
        if save_button is not None:
            save_owner = owner
            break
    if save_button is None:
        raise RuntimeError("네이버 블로그 임시저장 버튼을 찾지 못했습니다.")

    before_count = ""
    for owner in owners:
        before_count = _draft_count_text(owner)
        if before_count:
            break
    dialog_messages: list[str] = []

    def on_dialog(dialog):
        try:
            dialog_messages.append(str(dialog.message or ""))
            dialog.accept()
        except Exception:
            pass

    page.on("dialog", on_dialog)
    save_button.click()
    _emit(emit, "info", "네이버 블로그 임시저장 처리 중…")

    deadline = time.time() + 20
    saved = False
    while time.time() < deadline:
        for owner in owners:
            for selector in (
                "button.se-popup-button-confirm",
                ".se-popup-button-confirm",
            ):
                try:
                    loc = owner.locator(selector)
                    if loc.count() and loc.first.is_visible(timeout=250):
                        loc.first.click(timeout=1000)
                        break
                except Exception:
                    continue
        after_count = ""
        for owner in owners:
            after_count = _draft_count_text(owner)
            if after_count:
                break
        if after_count and after_count != before_count:
            saved = True
            break
        if dialog_messages and any(
            word in " ".join(dialog_messages)
            for word in ("저장", "완료", "성공")
        ) and not any(
            word in " ".join(dialog_messages)
            for word in ("실패", "오류", "로그인")
        ):
            saved = True
            break
        try:
            frame_text = frame.locator("body").inner_text(timeout=400)
            if (
                "임시저장이 완료되었습니다" in frame_text
                or "임시저장되었습니다" in frame_text
            ):
                saved = True
                break
        except Exception:
            pass
        try:
            page.wait_for_timeout(500)
        except Exception:
            time.sleep(0.5)

    if not saved:
        # 저장 버튼 클릭 후 모달/알림이 없고 목록 개수 표시가 없는 UI 변형을 고려해
        # 잠시 대기한 뒤 저장 성공 여부를 다시 확인한다.
        page.wait_for_timeout(1500)
        for owner in owners:
            after_count = _draft_count_text(owner)
            if after_count and after_count != before_count:
                saved = True
                break
        if not saved:
            raise RuntimeError(
                "네이버 블로그 임시저장 완료를 확인하지 못했습니다."
                + (
                    f" (알림: {' / '.join(dialog_messages[:2])})"
                    if dialog_messages
                    else ""
                )
            )
    _emit(emit, "success", "네이버 블로그에 임시저장했습니다.")
    return ""


def _publish_editor(
    page,
    frame,
    context,
    item: dict,
    config: dict,
    emit: Emit | None = None,
) -> str:
    owners = [frame, page]
    publish_mode = str(config.get("publish_mode") or "publish")
    if publish_mode == "draft":
        return _save_draft(page, frame, owners, emit=emit)

    publish_button = None
    for owner in owners:
        publish_button = _first_visible(
            owner,
            [
                "button[class*='publish_btn']",
                "button.publish_btn__m9KHH",
            ],
            timeout=4 if owner is frame else 2,
        )
        if publish_button is not None:
            break
    if publish_button is None:
        raise RuntimeError("네이버 블로그 발행 버튼을 찾지 못했습니다.")
    publish_button.click()
    page.wait_for_timeout(1200)

    # 발행 설정 패널은 mainFrame 안 또는 상위 프레임에 나타날 수 있다.
    for owner in owners:
        _select_public_visibility(owner)

    # 최종 발행 버튼
    final_button = None
    for owner in owners:
        final_button = _first_visible(
            owner,
            [
                "[data-testid='seOnePublishBtn']",
                "button[data-testid='seOnePublishBtn']",
                "button[class*='confirm_btn']",
                "button[class*='publish_confirm']",
            ],
            timeout=4,
        )
        if final_button is not None:
            break
    if final_button is None:
        raise RuntimeError("네이버 블로그 최종 발행 버튼을 찾지 못했습니다.")
    dialog_messages: list[str] = []

    def on_dialog(dialog):
        try:
            dialog_messages.append(str(dialog.message or ""))
            dialog.accept()
        except Exception:
            pass

    page.on("dialog", on_dialog)
    final_button.click()
    _emit(emit, "info", "네이버 블로그 발행 처리 중…")

    deadline = time.time() + 45
    while time.time() < deadline:
        try:
            for pg in list(context.pages):
                if pg.is_closed():
                    continue
                url = str(pg.url or "")
                if "blog.naver.com" in url and (
                    "PostView.naver" in url
                    or re.search(r"blog\.naver\.com/[^/]+/\d+", url)
                ):
                    return url
        except Exception:
            pass
        try:
            page.wait_for_timeout(700)
        except Exception:
            time.sleep(0.7)
    # 발행 후 에디터가 닫히거나 탭이 새로 열렸을 수 있으므로 한 번 더 확인
    for pg in list(context.pages):
        try:
            if pg.is_closed():
                continue
            url = str(pg.url or "")
            if "blog.naver.com" in url and (
                "PostView.naver" in url or re.search(r"blog\.naver\.com/[^/]+/\d+", url)
            ):
                return url
        except Exception:
            continue
    raise RuntimeError(
        "발행 완료 URL을 확인하지 못했습니다."
        + (f" (알림: {' / '.join(dialog_messages[:2])})" if dialog_messages else "")
    )

def _post_to_naver_blog(
    item: dict,
    screenshot: Path,
    config: dict,
    emit: Emit | None = None,
) -> dict:
    publish_item = dict(item)
    if not str(publish_item.get("aiSummary") or "").strip():
        inventory_item = _lookup_inventory_data(item)
        if inventory_item:
            body_source = str(inventory_item.get("aiSummary") or "").strip()
            if body_source:
                publish_item["aiSummary"] = body_source
            if not str(publish_item.get("summaryIntro") or "").strip():
                intro = _extract_summary_intro(inventory_item)
                if intro:
                    publish_item["summaryIntro"] = intro
        if not str(publish_item.get("aiSummary") or "").strip():
            _emit(
                emit,
                "warning",
                "상세페이지 기사 본문을 찾지 못해 블로그 하단 본문을 추가하지 못했습니다.",
            )
    item = publish_item
    sync_playwright = _require_playwright()
    with sync_playwright() as p:
        context = _launch_browser(p, headless=False, persistent=True)
        try:
            if not _has_login_cookies(context):
                raise NaverLoginRequiredError("네이버 로그인이 필요합니다.")
            page = context.pages[0] if context.pages else context.new_page()
            try:
                page.goto(
                    "https://blog.naver.com/GoBlogWrite.naver",
                    wait_until="domcontentloaded",
                    timeout=30_000,
                )
            except Exception as exc:
                raise RuntimeError(f"네이버 블로그 글쓰기 화면을 열지 못했습니다: {exc}") from exc
            page.wait_for_timeout(1500)
            frame = _find_editor_frame(page, timeout=30)
            blog_id = _extract_blog_id(page.url)
            if not blog_id:
                for candidate in page.frames:
                    blog_id = _extract_blog_id(candidate.url)
                    if blog_id:
                        break
            if blog_id:
                config = save_config(blog_id=blog_id)

            _upload_screenshot_to_editor(page, frame, screenshot, item, config, emit=emit)
            blog_url = _publish_editor(page, frame, context, item, config, emit=emit)
            return {"ok": True, "blog_url": blog_url, "blog_id": blog_id}
        except NaverLoginRequiredError:
            try:
                save_config(logged_in_at="")
            except Exception:
                pass
            raise
        except Exception:
            try:
                error_path = _save_error_screenshot(page, "naver_blog_error")
                if error_path:
                    _emit(emit, "warning", f"오류 화면 저장: {error_path}")
            except Exception:
                pass
            raise
        finally:
            try:
                _save_session_cookies(context)
            except Exception:
                pass
            # 게시 후에도 Chrome 창을 유지해 다음 글이 같은 창에서 이어서 작성되게 한다.


# ---------------------------------------------------------------- queue worker
def process_next_queued_item(
    config: dict | None = None,
    *,
    emit: Emit | None = None,
) -> dict:
    """대기열의 첫 번째 새 이슈를 스크린샷 캡처 후 네이버 블로그에 게시한다."""
    if not _BROWSER_LOCK.acquire(blocking=False):
        return {
            "ok": False,
            "errorCode": "busy",
            "error": "네이버 블로그 브라우저가 이미 사용 중입니다.",
        }
    state = load_state()
    queue = state.get("queue") or []
    removed_queue: list[dict] = []
    if queue:
        current_items = _current_inventory_items()
        if current_items:
            kept_queue: list[dict] = []
            for queued in queue:
                if isinstance(queued, dict) and _queue_item_in_inventory(
                    queued, current_items
                ):
                    kept_queue.append(queued)
                else:
                    removed_queue.append(
                        queued if isinstance(queued, dict) else {"keyword": str(queued)}
                    )
            queue = kept_queue
        queue, dropped_duplicates = _sanitize_queue(
            queue, _posted_key_set(state)
        )
        removed_queue.extend(dropped_duplicates)
        if removed_queue:
            state["queue"] = queue
            save_state(state)
            names = ", ".join(
                str(entry.get("keyword") or entry.get("blogTitle") or "")[:22]
                for entry in removed_queue[:3]
            )
            more = " 외" if len(removed_queue) > 3 else ""
            _emit(
                emit,
                "info",
                f"사이트에 없거나 중복·이미 게시된 대기열 {len(removed_queue)}개를 건너뜀: {names}{more}",
            )
    if not queue:
        _BROWSER_LOCK.release()
        return {"ok": True, "empty": True, "remaining": 0}

    item = dict(queue[0])
    config = config or load_config()
    try:
        if not is_posting_allowed_now(config):
            return {
                "ok": False,
                "errorCode": "outside_window",
                "error": (
                    f"네이버 블로그 게시 가능 시간({posting_window_label(config)})이 아닙니다. "
                    "다음 게시 가능 시간에 자동으로 처리됩니다."
                ),
                "item": item,
                "remaining": len(queue),
                "nextOpenSeconds": seconds_until_posting_window_open(config),
            }
        daily_limit = _coerce_daily_limit(config.get("daily_limit"))
        today_count = daily_posted_count(state=state)
        if today_count >= daily_limit:
            return {
                "ok": False,
                "errorCode": "daily_limit",
                "error": (
                    f"오늘 네이버 블로그 게시 한도({today_count}/{daily_limit}개)에 도달했습니다. "
                    "내일 다시 자동 게시됩니다."
                ),
                "item": item,
                "remaining": len(queue),
                "todayCount": today_count,
                "dailyLimit": daily_limit,
                "nextResetSeconds": seconds_until_daily_reset(),
            }
        needs_intro = not str(item.get("summaryIntro") or "").strip()
        needs_tags = not bool(item.get("hashtags"))
        needs_image = not str(item.get("image") or "").startswith(("http://", "https://"))
        if needs_intro or needs_tags or needs_image:
            inventory_item = _lookup_inventory_data(item)
            changed = False
            if needs_intro:
                intro = _extract_summary_intro(inventory_item) if inventory_item else ""
                if intro:
                    item["summaryIntro"] = intro
                    changed = True
            if needs_image:
                image_url = str(inventory_item.get("image") or "").strip()
                if image_url.startswith(("http://", "https://")):
                    item["image"] = image_url
                    changed = True
            if needs_tags:
                source = dict(item)
                if inventory_item:
                    for key, value in inventory_item.items():
                        if key != "keyword" and value not in (None, ""):
                            source[key] = value
                    source.setdefault(
                        "keyword",
                        item.get("keyword") or inventory_item.get("keyword") or "",
                    )
                tags = _generate_hashtags(source)
                if tags:
                    item["hashtags"] = tags
                    changed = True
            if changed:
                queue[0] = item
                state["queue"] = queue
                save_state(state)
        if not str(config.get("logged_in_at") or "").strip():
            return {
                "ok": False,
                "errorCode": "login_required",
                "error": "네이버 로그인이 필요합니다. 운영툴에서 [네이버 로그인]을 먼저 눌러주세요.",
                "item": item,
                "remaining": len(queue),
            }

        screenshot = _capture_issue_screenshot(item, config, emit=emit)
        result = _post_to_naver_blog(item, screenshot, config, emit=emit)

        # 상태 갱신 (게시 성공)
        state = load_state()
        now_iso = _now_iso()
        posted_entry = {
            **item,
            "blogUrl": result.get("blog_url") or "",
            "blogId": result.get("blog_id") or "",
            "screenshot": screenshot.name,
            "postedAt": now_iso,
        }
        posted_entry_keys = set(item_keys(posted_entry))
        state.setdefault("posted", []).append(posted_entry)
        _remember_posted_keys(state, posted_entry)
        # 같은 기사의 대기열 사본이 여러 개 남아 있어도 모두 제거한다.
        state_queue = [
            queued
            for queued in (state.get("queue") or [])
            if not (
                isinstance(queued, dict)
                and set(item_keys(queued)) & posted_entry_keys
            )
        ]
        state_queue, _ = _sanitize_queue(state_queue, _posted_key_set(state))
        state["queue"] = state_queue
        save_state(state)
        _emit(
            emit,
            "success",
            "네이버 블로그 게시 완료: "
            + (result.get("blog_url") or item.get("blogTitle") or item.get("keyword", "")),
        )
        return {
            "ok": True,
            "item": item,
            "blogUrl": result.get("blog_url") or "",
            "blogId": result.get("blog_id") or "",
            "screenshot": screenshot.name,
            "remaining": len(state_queue),
        }
    except NaverLoginRequiredError as exc:
        _record_failure(item, str(exc), drop=False, error_code="login_required")
        _emit(emit, "warning", f"네이버 블로그 게시 보류: {exc}")
        return {
            "ok": False,
            "errorCode": "login_required",
            "error": str(exc),
            "item": item,
            "remaining": len(load_state().get("queue") or []),
        }
    except BlogBusyError as exc:
        return {"ok": False, "errorCode": "busy", "error": str(exc), "remaining": len(queue)}
    except Exception as exc:
        attempts = int(item.get("attempts") or 0) + 1
        drop = attempts >= 3
        _record_failure(
            item,
            str(exc),
            drop=drop,
            attempts=attempts,
            error_code="failed",
        )
        _emit(
            emit,
            "error" if drop else "warning",
            f"네이버 블로그 게시 실패 ({attempts}/3): {exc}",
        )
        return {
            "ok": False,
            "errorCode": "failed",
            "error": str(exc),
            "item": item,
            "dropped": drop,
            "remaining": len(load_state().get("queue") or []),
        }
    finally:
        try:
            _BROWSER_LOCK.release()
        except Exception:
            pass


def _record_failure(
    item: dict,
    error: str,
    *,
    drop: bool,
    attempts: int | None = None,
    error_code: str = "failed",
) -> None:
    state = load_state()
    queue = state.get("queue") or []
    if not queue:
        return
    current = dict(queue[0])
    current["attempts"] = attempts if attempts is not None else int(current.get("attempts") or 0)
    current["lastError"] = error[:300]
    current["lastAttemptAt"] = _now_iso()
    if drop:
        queue.pop(0)
        state.setdefault("failed", []).append(
            {**current, "droppedAt": _now_iso(), "errorCode": error_code}
        )
    else:
        queue[0] = current
    state["queue"] = queue
    save_state(state)
