#!/usr/bin/env python3
"""
대한민국 실시간 핫이슈 수집기.

네이트 관심뉴스·네이버 언론사별 랭킹·구글 뉴스 KR RSS·시그널 실시간 검색어·
구글 트렌드 KR RSS 5개 소스를 병렬 수집해 핵심어로 클러스터링하고,
점수화한 주요뉴스 18개와 실시간 검색 18개를 만든다.
기사 본문·이미지를 검증해 붙이고, 로컬 OpenCode API로 쉬운 기사(aiSummary)를
작성한 뒤 Supabase 고정 슬롯 인벤토리에 동기화한다.

결과: keywords.json
"""
from __future__ import annotations

import datetime
import base64
import hashlib
import html as H
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import urllib.parse
import urllib.request
import time
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed, TimeoutError as FutureTimeoutError
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
OUT_FILE = BASE_DIR / "keywords.json"
CONTENT_CACHE_FILE = BASE_DIR / "content_cache.json"
CONTENT_MAX_CHARS = 8000
CONTENT_CACHE_CHARS = 12000
CONTENT_CACHE_VERSION = 8
CONTENT_BUDGET_SECONDS = 18
CONTENT_CACHE_TTL = 7 * 24 * 60 * 60
CONTENT_ERROR_TTL = 60 * 60
SUMMARY_CACHE_FILE = BASE_DIR / "summary_cache.json"
SUMMARY_CACHE_VERSION = 17
SUMMARY_MAX_CHARS = 12000
SUMMARY_BUDGET_SECONDS = 220
SUMMARY_MAX_WORKERS = 3
SUMMARY_TIMEOUT_SECONDS = 120
DEFAULT_SUMMARY_MODELS = (
    ("opencode-go", "beam-contributor"),
    ("opencode-go", "iceman-contributor-free"),
    ("opencode", "deepseek-v4.1-flash-free"),
)
INVENTORY_MIN = 10
INVENTORY_MAX = 30
DEFAULT_NEWS_LIMIT = 18
DEFAULT_SEARCH_LIMIT = 18
CATEGORY_LIMIT_MIN = 0
DEFAULT_CATEGORY_LIMITS = {
    "politics": 2,
    "world": 2,
    "tech": 2,
    "culture": 2,
    "economy": 2,
    "society": 3,
    "etc": 5,
}
_RUNTIME_LIMITS: tuple[int, int] | None = None
_RUNTIME_CATEGORY_LIMITS: dict[str, int] | None = None
_RUNTIME_CRAWL_CATEGORIES: set[str] | None = None
IMAGE_CACHE_FILE = BASE_DIR / "image_cache.json"
IMAGE_CACHE_VERSION = 3
IMAGE_BUDGET_SECONDS = 20
IMAGE_NEGATIVE_TTL = 6 * 60 * 60
IMAGE_TRANSIENT_ERROR_TTL = 5 * 60
IMAGE_CACHE_TTL = 2 * 60 * 60
IMAGE_MAX_BYTES = 8_000_000

BLOCKED_DOMAINS = ("investing.com",)
SOURCE_ORDER = ["nate", "naver", "gnews", "signal", "gtrends"]
NEWS_SOURCE_ORDER = ["nate", "naver", "gnews"]
TREND_SOURCE_ORDER = ["signal", "gtrends"]
SOURCE_NAMES = {
    "nate": "네이트 관심뉴스",
    "naver": "네이버 언론사별 랭킹",
    "gnews": "구글 뉴스 KR",
    "signal": "시그널 실시간 검색어",
    "gtrends": "구글 트렌드 KR",
}

CATEGORY_LABELS = {
    "politics": "정치",
    "world": "국제",
    "tech": "IT·과학",
    "culture": "연예·스포츠",
    "economy": "경제",
    "society": "사회",
    "etc": "기타",
}
CATEGORY_KEYS = [
    "politics",
    "world",
    "tech",
    "culture",
    "economy",
    "society",
    "etc",
]
# 기존 부동산/건강·의료/교육 카테고리는 기타로 통합한다.
MERGED_TO_ETC_KEYS = ("realestate", "health", "education")

# 먼저 매칭되는 카테고리가 우선순위를 갖는다 (동점일 때).
CATEGORY_ORDER = [
    "politics",
    "world",
    "tech",
    "culture",
    "economy",
    "society",
]
CATEGORY_RULES = {
    "politics": """대통령 대통령실 국회 국회의원 정부 여당 야당 민주당 더불어민주당 국민의힘 국힘
        탄핵 헌재 헌법재판소 법원 대법원 대법관 검찰 특검 선거 공천 후보 장관 총리 청와대
        의원 개혁 정당 국정 외교 통일 북한 국방 군대 장군 제독 위원장 시장 도지사 지사
        이재명 한준호 조희대 김민석 홍익표 김상환 탄핵심판 특별법 행정수도 특별시 통합
        허위사실 선동 사법부 사법장악 내란 계엄""".split(),
    "world": """미국 중국 일본 러시아 우크라이나 트럼프 바이든 시진핑 푸틴 이란 이스라엘
        팔레스타인 유럽 EU G20 G7 유엔 나토 세르비아 호주 시드니 영국 프랑스 독일 인도
        캐나다 멕시코 대만 홍콩 중동 아프리카 남미 정상회의 정상회담 정상 외국 외신
        교황 추기경 바티칸 레오 난징 대학살 시드니 캐럴""".split(),
    "tech": """AI 인공지능 로봇 자율주행 반도체 삼성전자 SK하이닉스 오픈AI 엔비디아 애플
        구글 메타 마이크로소프트 테슬라 우주 위성 로켓 바이오 백신 게임 넷플릭스 플랫폼
        앱 스타트업 빅데이터 클라우드 리벨리온 젠슨황 앨리스황 메가스피드 자율주행택시
        무인택시""".split(),
    "culture": """배우 가수 아이돌 연예 결혼 열애 이혼 드라마 영화 예능 방송 공연 콘서트
        앨범 신곡 뮤직 시상식 수상 출연 캐스팅 웨딩 신랑 신부 하객 커플 스타
        축구 야구 농구 배구 K리그 프로야구 올림픽 월드컵 경기 결승 우승 선수 감독 구단
        이강인 김도영 손흥민 류현진 홈런 타율 승리 패배 무승부 배드민턴 테니스 골프
        복식 단식 리그 시즌 연봉 재계약 월드투어 파이널스""".split(),
    "economy": """코스피 코스닥 증시 주가 주식 투자 금리 환율 부동산 집값 전세 기업 수출
        무역 관세 경제 은행 보험 펀드 상장 실적 영업이익 매출 재벌 총수 물가 유가
        원자재 공장 생산 고용 일자리 연봉 재계약 FTA 통상 투자계획""".split(),
    "society": """사고 사망 부상 경찰 소방 화재 폭발 추락 살해 피해 구속 영장 재판
        의료 병원 의사 간호 교육 학교 대학 학생 교사 날씨 눈 비 태풍 지진 재난 실종
        아동 여성 폭행 성폭력 마약 음주 운전 교통 지하철 버스 택시 아파트 주민 시위
        집회 노동 파업 공항 군용기 촬영 관광객 관광 축제 추모식 술자리 흉기
        실종 사상 사상자""".split(),
    "realestate": """부동산 집값 전세 월세 매매 분양 입주 청약 재개발 재건축
        아파트 주택 오피스텔 상가 토지 전셋값 매매가 건설 시공사 주택연금""".split(),
    "health": """건강 의료 병원 의사 간호사 질병 백신 치료 환자 수술 제약
        의약품 감염병 독감 코로나 응급실 건강검진 암 치매 우울증 자살 예방접종
        증상 부작용 임상시험 병상 약국 영양제""".split(),
    "education": """교육 교육부 교육청 학교 대학 입시 대입 수능 내신 학원
        교사 교수 학생 대학생 초등학교 중학교 고등학교 유치원 학부모 등록금
        장학금 교육과정 학사 학위 전공 편입 재수 정시 수시""".split(),
}

# 고유명사·사건명처럼 카테고리를 강하게 결정하는 단어는 10배 가중치
CATEGORY_STRONG = {
    "politics": """이재명 한준호 조희대 김민석 홍익표 김상환 국회 청와대 헌재
        탄핵 민주당 국민의힘 국힘 행정수도 특별법""".split()
        + ["이재명 대통령", "이 대통령"],
    "world": """트럼프 바이든 시진핑 푸틴 미국 중국 일본 러시아 이란 이스라엘 세르비아
        호주 시드니 캐나다 인도 멕시코 교황 추기경 레오 난징 G20 EU 나토""".split(),
    "tech": """AI 인공지능 자율주행 반도체 삼성전자 오픈AI 엔비디아 리벨리온 젠슨황
        앨리스황 메가스피드""".split(),
    "culture": """배우 결혼 축구 야구 배드민턴 이강인 김도영 손흥민 서승재 김원호
        하정우 차정원""".split(),
    "economy": """코스피 코스닥 증시 부동산 관세 FTA 투자계획""".split(),
    "realestate": """재개발 재건축 청약 부동산 집값 전세 아파트""".split(),
    "society": """공항 군용기 제주공항""".split(),
    "health": """감염병 독감 응급실 의료 건강검진""".split(),
    "education": """교육부 교육청 수능 입시 대입""".split(),
}

ZUM_URL = "https://search.zum.com/search.zum?method=uni&option=accu&qm=f_typing.top&query="
NAVER_URL = "https://news.naver.com/main/ranking/popularDay.naver"
NATE_URL = "https://news.nate.com/rank/interest?sc=all&p=q&date={date}"
NATE_HOME_URL = "https://www.nate.com/"
NATE_KEYWORD_URL = "https://www.nate.com/js/data/jsonLiveKeywordDataV1.js?v={version}"
GNEWS_URL = "https://news.google.com/rss?hl=ko&gl=KR&ceid=KR:ko"
GNEWS_SEARCH_URL = "https://news.google.com/rss/search?q={query}&hl=ko&gl=KR&ceid=KR:ko"
SIGNAL_URL = "https://api.signal.bz/news/realtime"
NATE_INTEREST_URL = "https://news.nate.com/rank/interest?sc=all"
BREAKING_MAX_ITEMS = 5
BREAKING_LIMIT_MIN = 1
BREAKING_LIMIT_MAX = 20
DEFAULT_BREAKING_LIMIT = 5
BREAKING_INTERVAL_MIN = 10
BREAKING_INTERVAL_MAX = 3600
DEFAULT_BREAKING_INTERVAL = 60
BREAKING_MAX_AGE_MINUTES = 30
BREAKING_MAX_AGE_SECONDS = BREAKING_MAX_AGE_MINUTES * 60
BREAKING_QUERY_WINDOW = "1h"
_RUNTIME_BREAKING_SETTINGS: tuple[int, int] | None = None


def _clamp_breaking_limit(value: object, default: int = DEFAULT_BREAKING_LIMIT) -> int:
    try:
        n = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(BREAKING_LIMIT_MIN, min(BREAKING_LIMIT_MAX, n))


def _clamp_breaking_interval(
    value: object, default: int = DEFAULT_BREAKING_INTERVAL
) -> int:
    try:
        n = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(BREAKING_INTERVAL_MIN, min(BREAKING_INTERVAL_MAX, n))


def set_breaking_settings(limit: int, interval: int) -> None:
    global _RUNTIME_BREAKING_SETTINGS
    _RUNTIME_BREAKING_SETTINGS = (
        _clamp_breaking_limit(limit),
        _clamp_breaking_interval(interval),
    )


def get_breaking_settings() -> tuple[int, int]:
    """운영툴의 속보 갯수/수집 주기 설정을 읽는다. 없으면 기본값 5개/60초."""
    global _RUNTIME_BREAKING_SETTINGS
    if _RUNTIME_BREAKING_SETTINGS is not None:
        return _RUNTIME_BREAKING_SETTINGS
    limit = DEFAULT_BREAKING_LIMIT
    interval = DEFAULT_BREAKING_INTERVAL
    try:
        url, key = _supabase_config()
        if url and key:
            rows = _supabase_request(
                url, key, "/rest/v1/inventory_state?id=eq.1&select=meta"
            )
            if isinstance(rows, list) and rows and isinstance(rows[0], dict):
                meta = rows[0].get("meta")
                if isinstance(meta, dict):
                    settings = meta.get("breakingSettings")
                    if isinstance(settings, dict):
                        limit = _clamp_breaking_limit(
                            settings.get("limit"), DEFAULT_BREAKING_LIMIT
                        )
                        interval = _clamp_breaking_interval(
                            settings.get("interval"), DEFAULT_BREAKING_INTERVAL
                        )
    except Exception:
        pass
    _RUNTIME_BREAKING_SETTINGS = (limit, interval)
    return _RUNTIME_BREAKING_SETTINGS
NAVER_NEWS_SEARCH_URL = "https://m.search.naver.com/search.naver?where=m_news&query={query}"
MSN_FEED_URL = "https://assets.msn.com/service/news/feed"
MSN_FEED_APIKEY = "0QfOX3Vn51YCzitbLaRkTTBadtWpgTN8NZLW0C1SEM"
GOOGLE_TRENDS_URL = "https://trends.google.com/trending/rss?geo=KR"
NAVER_PROXY_URL = "https://ai-keyword-master.com/realtime-keywords"
DAUM_URL = "https://m.daum.net/"
DAUM_TREND_URL = "https://www.daum.net/"

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

# ---------------------------------------------------------------- utilities
def now_kst() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))


def http_get(url: str, decode: str = "utf-8", timeout: int = 10) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.6",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        raw = res.read()
    return raw.decode(decode, errors="ignore")


def clean(text: str) -> str:
    text = H.unescape(text or "")
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("**", "")
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _is_blocked_url(url: str) -> bool:
    """수집에서 제외할 도메인(인베스팅닷컴) 여부."""
    try:
        host = (urllib.parse.urlparse(clean(str(url or ""))).hostname or "").lower()
    except Exception:
        return False
    return any(
        host == domain or host.endswith("." + domain)
        for domain in BLOCKED_DOMAINS
    )


def _is_blocked_title(title: str) -> bool:
    """구글뉴스 제목 끝 언론사 표기 기준으로 차단 도메인 기사인지 판별."""
    text = clean(title)
    return bool(
        re.search(r"(?:^|\s-\s)(?:인베스팅닷컴|Investing\.com)\s*$", text, re.I)
    )


# ---------------------------------------------------------------- article photos
# 기사 원문의 대표 사진 URL(og:image)만 찾아 링크한다. 이미지 파일은 저장하지 않는다.
# 구글뉴스 RSS 링크는 2024년 이후 opaque id라서, 기사 페이지에서
# data-n-a-sg / data-n-a-ts를 읽고 batchexecute(Fbv4je)로 원문 URL을 푼다.
def _load_image_cache() -> dict:
    if not IMAGE_CACHE_FILE.exists():
        return {}
    try:
        cache = json.loads(IMAGE_CACHE_FILE.read_text(encoding="utf-8"))
        return cache if isinstance(cache, dict) else {}
    except Exception:
        return {}


def _save_image_cache(cache: dict) -> None:
    try:
        IMAGE_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = IMAGE_CACHE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(IMAGE_CACHE_FILE)
    except Exception:
        pass


def _http_get_bytes(url: str, timeout: int = 8, referer: str | None = None) -> tuple[bytes, str, str]:
    headers = {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.6",
    }
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as res:
        raw = res.read(IMAGE_MAX_BYTES + 1)
        ctype = res.headers.get("Content-Type", "") or ""
        final = res.geturl()
    if len(raw) > IMAGE_MAX_BYTES:
        raise ValueError("image too large")
    return raw, ctype, final


def _http_get_document(url: str, timeout: int = 8, referer: str | None = None) -> tuple[str, str]:
    raw, ctype, final = _http_get_bytes(url, timeout=timeout, referer=referer)
    charset = ""
    m = re.search(r"charset\s*=\s*[\"']?([\w-]+)", ctype, re.I)
    if m:
        charset = m.group(1)
    if not charset:
        m = re.search(rb"charset\s*=\s*[\"']?([\w-]+)", raw[:4096], re.I)
        if m:
            charset = m.group(1).decode("ascii", "ignore")
    for enc in (charset, "utf-8", "euc-kr", "cp949"):
        if not enc:
            continue
        try:
            return raw.decode(enc), final
        except Exception:
            continue
    return raw.decode("utf-8", "ignore"), final


def _google_news_token(url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return ""
    if parsed.netloc not in ("news.google.com", "www.news.google.com"):
        return ""
    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) >= 2 and parts[-2] in ("articles", "read"):
        return parts[-1]
    return ""


def decode_google_news_url(url: str, timeout: int = 8) -> str:
    """구글뉴스 RSS 링크를 언론사 원문 URL로 바꾼다. 실패하면 빈 문자열."""
    token = _google_news_token(url)
    if not token:
        return ""
    # 예전 형식은 base64 안에 원문 URL이 들어 있는 경우가 있다.
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
        m = re.search(rb"https?://[^\x00-\x20\"'<>]+", raw)
        if m:
            old = m.group(0).decode("utf-8", "ignore")
            if old.startswith("http") and "news.google.com" not in old:
                return old
    except Exception:
        pass

    splash = (
        f"https://news.google.com/rss/articles/{token}"
        f"?hl=ko&gl=KR&ceid=KR:ko"
    )
    try:
        page = http_get(splash, timeout=timeout)
    except Exception:
        return ""
    m = re.search(r'<[^>]*data-n-a-sg="([^"]+)"[^>]*data-n-a-ts="([^"]+)"[^>]*>', page)
    if m:
        signature, timestamp = m.group(1), m.group(2)
    else:
        m = re.search(r'<[^>]*data-n-a-ts="([^"]+)"[^>]*data-n-a-sg="([^"]+)"[^>]*>', page)
        if not m:
            return ""
        timestamp, signature = m.group(1), m.group(2)

    inner = json.dumps(
        [
            "garturlreq",
            [
                ["X", "X", ["X", "X"], None, None, 1, 1, "US:en", None, 1,
                 None, None, None, None, None, 0, 1],
                "X", "X", 1, [1, 1, 1], 1, 1, None, 0, 0, None, 0,
            ],
            token,
            int(timestamp),
            signature,
        ],
        separators=(",", ":"),
    )
    payload = "f.req=" + urllib.parse.quote(
        json.dumps([[["Fbv4je", inner, None, "1"]]]), safe=""
    )
    req = urllib.request.Request(
        "https://news.google.com/_/DotsSplashUi/data/batchexecute",
        data=payload.encode("utf-8"),
        headers={
            "User-Agent": UA,
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "Accept-Language": "ko-KR,ko;q=0.9",
        },
        method="POST",
    )
    try:
        body = urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8", "ignore")
    except Exception:
        return ""

    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("[["):
            continue
        try:
            frames = json.loads(line)
        except Exception:
            continue
        if not isinstance(frames, list):
            continue
        for frame in frames:
            if not (isinstance(frame, list) and len(frame) > 6 and frame[0] == "wrb.fr"):
                continue
            try:
                result = json.loads(frame[2])
                decoded = result[1]
            except Exception:
                continue
            if isinstance(decoded, str) and decoded.startswith("http") and "news.google.com" not in decoded:
                return decoded
    return ""


def _meta_attrs(tag: str) -> dict:
    attrs = {}
    for m in re.finditer(r"([\w:-]+)\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s>]+))", tag):
        key = m.group(1).lower()
        val = m.group(2)
        if val is None:
            val = m.group(3)
        if val is None:
            val = m.group(4)
        attrs[key] = val or ""
    return attrs


def _json_image_values(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _json_image_values(item)
    elif isinstance(value, dict):
        for key in ("url", "contentUrl", "thumbnailUrl", "image"):
            if key in value:
                yield from _json_image_values(value[key])


def _image_candidates(html: str, base_url: str) -> list[str]:
    wanted = {
        "og:image", "og:image:url", "og:image:secure_url",
        "twitter:image", "twitter:image:src",
    }
    found: list[str] = []
    for tag in re.findall(r"<meta\b[^>]*>", html, re.I | re.S):
        attrs = _meta_attrs(tag)
        key = (attrs.get("property") or attrs.get("name") or attrs.get("itemprop") or "").lower()
        val = attrs.get("content") or attrs.get("value") or ""
        if key in wanted and val:
            found.append(val)
    for tag in re.findall(r"<link\b[^>]*>", html, re.I | re.S):
        attrs = _meta_attrs(tag)
        if "image_src" in (attrs.get("rel") or "").lower() and attrs.get("href"):
            found.append(attrs["href"])
    for block in re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        html, re.I | re.S,
    ):
        try:
            obj = json.loads(H.unescape(block.strip()))
        except Exception:
            continue
        for value in _json_image_values(obj):
            found.append(value)

    out: list[str] = []
    seen = set()
    for value in found:
        value = H.unescape(str(value)).strip()
        if not value or value.startswith("data:"):
            continue
        absolute = urllib.parse.urljoin(base_url, value)
        low = absolute.lower()
        if not absolute.startswith(("http://", "https://")):
            continue
        if "news.google.com" in low or "gstatic.com" in low:
            continue
        if absolute in seen:
            continue
        seen.add(absolute)
        out.append(absolute)
    return out


def _looks_like_logo(url: str) -> bool:
    low = str(url or "").lower()
    if re.search(r"ogtag|navernews_\d+x\d+|/static\.news/image/news/", low):
        return True
    if "imgnews.pstatic.net/image/449/2026/12/14/0000370689_001_" in low:
        return True
    forbidden = (
        "logo", "favicon", "icon", "noimg", "noimage", "no_image",
        "no-image", "blank", "sprite", "1x1", "og_default", "og-default",
        "default", "placeholder",
    )
    return any(token in low for token in forbidden)


def _image_url_ok(url: str, timeout: int = 4) -> bool:
    """이미지 URL이 실제 기사 이미지인지 검증한다.
    HTTP 200, Content-Type image/*, 2KB 이상, 로고/기본 이미지 URL 제외."""
    if not str(url).startswith(("http://", "https://")):
        return False
    if _looks_like_logo(url):
        return False
    try:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": UA,
                "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                "Accept-Language": "ko-KR,ko;q=0.9",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as res:
            status = getattr(res, "status", 200)
            ctype = (res.headers.get("Content-Type") or "").lower()
            if status != 200 or not ctype.startswith("image/"):
                return False
            length = res.headers.get("Content-Length")
            if length and str(length).isdigit() and int(length) < 2048:
                return False
            raw = res.read(2050)
            return len(raw) >= 2048
    except Exception:
        return False


def _pick_article_image(html: str, base_url: str) -> str:
    """원문 페이지의 og:image/JSON-LD 이미지 URL 중 실제로 열리는 것을 고른다."""
    checkable = []
    for candidate in _image_candidates(html, base_url)[:8]:
        if not candidate.startswith(("http://", "https://")):
            continue
        if _looks_like_logo(candidate):
            continue
        checkable.append(candidate)
    for candidate in checkable[:4]:
        if _image_url_ok(candidate):
            return candidate
    return ""


def resolve_article_image(article_url: str, cached: dict | None = None) -> dict:
    """기사 URL 하나의 원문 대표 사진 URL을 찾아 캐시 엔트리를 돌려준다."""
    entry = dict(cached or {})
    now = time.time()
    image = str(entry.get("image") or "")
    origin = str(entry.get("origin") or "")

    # 예전에 로컬로 받아둔 캐시는 원문 이미지 URL로 자동 이전한다.
    if not image.startswith(("http://", "https://")):
        image = origin if origin.startswith(("http://", "https://")) else ""
    if image and _looks_like_logo(image):
        image = ""
    if image:
        fresh = now - float(entry.get("at") or 0) < IMAGE_CACHE_TTL
        if (
            entry.get("verified") is True
            and int(entry.get("version") or 0) >= IMAGE_CACHE_VERSION
            and fresh
        ):
            entry.update(
                {
                    "image": image,
                    "origin": image,
                    "at": now,
                    "error": "",
                    "verified": True,
                    "version": IMAGE_CACHE_VERSION,
                }
            )
            return entry
        # 오래된 캐시나 이전 버전의 이미지는 페이지가 바뀌었을 수 있으므로 다시 확인한다.
        image = ""
        entry["image"] = ""
        entry.pop("origin", None)
    if (
        entry.get("error")
        and not image
        and int(entry.get("version") or 0) >= IMAGE_CACHE_VERSION
    ):
        error_text = str(entry.get("error") or "")
        permanent_error = error_text in (
            "no image meta",
            "msn feed image only",
            "blocked domain",
            "decode failed",
            "image too large",
        )
        error_ttl = (
            IMAGE_NEGATIVE_TTL if permanent_error else IMAGE_TRANSIENT_ERROR_TTL
        )
        if now - float(entry.get("at") or 0) < error_ttl:
            return entry

    if "msn.com" in article_url:
        entry.update(
            {
                "publisher": article_url,
                "image": "",
                "error": "msn feed image only",
                "at": now,
                "version": IMAGE_CACHE_VERSION,
            }
        )
        return entry
    if _is_blocked_url(article_url):
        entry.update(
            {
                "publisher": article_url,
                "image": "",
                "error": "blocked domain",
                "blocked": True,
                "at": now,
                "version": IMAGE_CACHE_VERSION,
            }
        )
        return entry

    publisher = str(entry.get("publisher") or "")
    if not publisher:
        publisher = decode_google_news_url(article_url) if _google_news_token(article_url) else article_url
    if not publisher:
        entry.update(
            {
                "publisher": "",
                "image": "",
                "error": "decode failed",
                "at": now,
                "version": IMAGE_CACHE_VERSION,
            }
        )
        return entry
    if _is_blocked_url(publisher):
        entry.update(
            {
                "publisher": publisher,
                "image": "",
                "error": "blocked domain",
                "blocked": True,
                "at": now,
                "version": IMAGE_CACHE_VERSION,
            }
        )
        return entry

    try:
        html, final_url = _http_get_document(
            publisher,
            timeout=8,
            referer="https://news.google.com/" if _google_news_token(article_url) else None,
        )
        page_title = clean(_page_title(html))
        chosen = _pick_article_image(html, final_url)
        if chosen:
            entry.update(
                {
                    "image": chosen,
                    "origin": chosen,
                    "publisher": final_url,
                    "pageTitle": page_title,
                    "at": now,
                    "error": "",
                    "verified": True,
                    "version": IMAGE_CACHE_VERSION,
                }
            )
        else:
            entry.update(
                {
                    "publisher": final_url,
                    "pageTitle": page_title,
                    "image": "",
                    "error": "no image meta",
                    "at": now,
                    "version": IMAGE_CACHE_VERSION,
                }
            )
        return entry
    except Exception as exc:
        entry.update(
            {
                "publisher": publisher,
                "image": "",
                "error": str(exc)[:160],
                "at": now,
                "version": IMAGE_CACHE_VERSION,
            }
        )
        return entry


def enrich_images(items: list[dict], search_items: list[dict], budget: float = IMAGE_BUDGET_SECONDS,
                  max_workers: int = 6) -> int:
    """데이터의 기사/관련기사에 원문 사진 URL(image)을 붙인다. 캐시 우선."""
    cache = _load_image_cache()
    changed = False

    def url_of(obj) -> str:
        if not isinstance(obj, dict):
            return ""
        value = str(obj.get("url") or "").strip()
        return value if value.startswith(("http://", "https://")) else ""

    tasks: list[str] = []
    seen = set()
    url_titles: dict[str, list[str]] = {}

    def add(obj) -> None:
        if not isinstance(obj, dict):
            return
        # 이미지가 붙어 있어도 반드시 기사 URL 자체의 캐시로 검증한다.
        url = url_of(obj)
        if not url:
            return
        title = clean(str(obj.get("title") or obj.get("keyword") or ""))
        if title:
            titles = url_titles.setdefault(url, [])
            if title not in titles:
                titles.append(title)
        if url not in seen:
            seen.add(url)
            tasks.append(url)

    for item in items or []:
        add(item)
    for item in search_items or []:
        add(item)
    # related는 화면에 이미지를 표시하지 않으므로 대표 기사 이미지 확인에 예산을 집중한다.

    pending: list[str] = []
    forced_refresh: set[str] = set()
    now = time.time()
    for url in tasks:
        entry = cache.get(url) or {}
        image = str(entry.get("image") or "")
        fresh = now - float(entry.get("at") or 0) < IMAGE_CACHE_TTL
        verified = (
            image.startswith(("http://", "https://"))
            and not _looks_like_logo(image)
            and entry.get("verified") is True
            and int(entry.get("version") or 0) >= IMAGE_CACHE_VERSION
        )
        title_conflict = False
        if verified and fresh and entry.get("pageTitle"):
            hints = url_titles.get(url) or []
            page_title = str(entry.get("pageTitle") or "")
            if hints and not any(
                titles_match(hint, page_title)
                or _text_matches_issue(hint, "", candidate_title=page_title)
                for hint in hints
            ):
                # 같은 URL이라도 라이브 페이지처럼 제목/본문이 교체된 경우가 있다.
                title_conflict = True
        if verified and fresh and not title_conflict:
            continue
        if (
            entry.get("error")
            and not image
            and fresh
            and int(entry.get("version") or 0) >= IMAGE_CACHE_VERSION
            and not title_conflict
        ):
            continue
        if title_conflict:
            forced_refresh.add(url)
        pending.append(url)

    if pending:
        deadline = time.time() + max(1.0, float(budget))
        executor = ThreadPoolExecutor(max_workers=max(1, int(max_workers)))
        futures = {
            executor.submit(
                resolve_article_image,
                url,
                {} if url in forced_refresh else (cache.get(url) or {}),
            ): url
            for url in pending
        }
        try:
            for future in as_completed(futures, timeout=max(0.1, deadline - time.time())):
                url = futures[future]
                try:
                    cache[url] = future.result()
                except Exception as exc:
                    cache[url] = {"image": "", "error": str(exc)[:160], "at": time.time()}
                changed = True
        except FutureTimeoutError:
            pass
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    if changed:
        _save_image_cache(cache)

    def attach(obj) -> None:
        if not isinstance(obj, dict):
            return
        own_url = url_of(obj)
        entry = (cache.get(own_url) or {}) if own_url else {}
        image = str(entry.get("image") or "")
        entry_verified = (
            bool(own_url)
            and image.startswith(("http://", "https://"))
            and not _looks_like_logo(image)
            and entry.get("verified") is True
            and int(entry.get("version") or 0) >= IMAGE_CACHE_VERSION
        )
        if entry_verified and entry.get("pageTitle"):
            page_title = str(entry.get("pageTitle") or "")
            obj_title = clean(str(obj.get("title") or obj.get("keyword") or ""))
            if obj_title and not (
                titles_match(obj_title, page_title)
                or _text_matches_issue(obj_title, "", candidate_title=page_title)
            ):
                entry_verified = False
        # 기사 URL이 있으면 그 URL에서 직접 확인한 이미지만 사용한다.
        # 다른 검색 결과에서 가져온 supplied 이미지나 이전 URL의 이미지는 버린다.
        if entry_verified:
            obj["image"] = image
            obj.pop("imageOrigin", None)
        else:
            obj["image"] = ""
        publisher = str(entry.get("publisher") or "")
        target_url = str(obj.get("originalUrl") or obj.get("url") or "")
        if (
            entry.get("blocked")
            or _is_blocked_url(publisher)
            or _is_blocked_url(target_url)
            or _is_blocked_url(str(obj.get("url") or ""))
        ):
            obj["image"] = ""
            obj.pop("originalUrl", None)
            obj["_blockedSource"] = True
            return
        if publisher.startswith(("http://", "https://")) and "news.google.com" not in publisher:
            obj["originalUrl"] = publisher
        else:
            obj.pop("originalUrl", None)

    for item in items or []:
        attach(item)
        for related in (item.get("related") or []):
            attach(related)
    for item in search_items or []:
        attach(item)
    if changed:
        _save_image_cache(cache)

    return sum(1 for item in (items or []) if item.get("image"))


# ---------------------------------------------------------------- article content
# 원문 기사에서 5줄 내외의 본문 발췌(content)를 뽑아 인벤토리 항목에 붙인다.
_BODY_ATTR_RE = re.compile(
    r"(articlebody|article-body|article_body|articlebodycontent|dic_area|"
    r"newsct_article|article-view|article_content|articlecontent|"
    r"news_view|view-content|articleBodyContents|news_text|news_textarea|newscontent)",
    re.I,
)
_NOISE_TEXT_RE = re.compile(
    r"(무단\s*전재|재배포|저작권|Copyright|ⓒ|기사\s*읽어주기|뉴스레터|"
    r"이용약관|개인정보\s*처리|청소년\s*보호|기사\s*제보|광고\s*문의|"
    r"구글에서|크롬\s*기반|메인\s*뉴스판|언론사가\s*주요기사|로그인|"
    r"회원가입|구독하기|앱\s*다운로드|카카오톡|텔레그램|"
    r"브라우저를\s*사용|요약\s*내용은|AI\s*서비스를\s*통해|"
    r"기사의\s*내용을\s*올바르게|KBS\s*뉴스\s*사이트|동영상을\s*퍼가면|"
    r"서비스\s*이용정책|"
    r"이동\s*통신망을\s*이용|기사의\s*섹션\s*정보|언론사는\s*개별\s*기사를|"
    r"구독하고\s*메인에서|주요\s*뉴스를\s*메인에서|기사\s*추천은\s*24시간|"
    r"네이버\s*AI\s*뉴스|이\s*기사를\s*본\s*이용자들이|함께\s*많이\s*본\s*기사|"
    r"해당\s*기사와\s*유사한\s*기사|자동\s*추출\s*기술로\s*요약|"
    r"기사\s*제목과\s*본문\s*내용을\s*자동\s*요약|자동\s*요약한\s*내용입니다|"
    r"전체\s*내용을\s*이해하기\s*위해서는|기사\s*본문\s*전체를\s*확인|"
    r"기사의\s*본문\s*내용은\s*이\s*글자크기|기사\s*이해를\s*돕기\s*위한|"
    r"요약\s*기술의\s*특성상|전체\s*맥락을\s*이해하기\s*위해서는|"
    r"기사\s*본문\s*전체보기를\s*권장|해당\s*언론사의\s*분류를|"
    r"글자\s*크기\s*설정\s*시|현재\s*관심이\s*높아지고\s*있는\s*키워드|"
    r"지원하지\s*않는\s*브라우저로\s*접근|Internet\s*Explorer\s*10\s*이상)",
    re.I,
)
_NOISE_LINE_RE = re.compile(
    r"(입력\s*\d{4}[.\-/]|승인\s*\d{4}[.\-/]|수정\s*\d{4}[.\-/]|"
    r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|브라우저가\s+\w+\s+태그를\s+지원|"
    r"^\s*주소\s*:|^\[[^\]]*제공\]|^\d{4}\.\d{1,2}\.\d{1,2}\.?\s)",
    re.I,
)
_BLOCK_TAGS = {
    "p", "div", "br", "li", "section", "article", "h1", "h2", "h3",
    "h4", "blockquote", "tr",
}


def _load_content_cache() -> dict:
    if not CONTENT_CACHE_FILE.exists():
        return {}
    try:
        cache = json.loads(CONTENT_CACHE_FILE.read_text(encoding="utf-8"))
        return cache if isinstance(cache, dict) else {}
    except Exception:
        return {}


def _save_content_cache(cache: dict) -> None:
    try:
        CONTENT_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = CONTENT_CACHE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(CONTENT_CACHE_FILE)
    except Exception:
        pass


class _ArticleHTMLParser(HTMLParser):
    """기사 본문 컨테이너(id/class/itemprop)와 <p> 문단을 추출한다."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, dict | None]] = []
        self.frames: list[dict] = []
        self.container_texts: list[str] = []
        self.paragraph_texts: list[str] = []
        self.skip_depth = 0
        self.saw_container = False

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in ("script", "style", "noscript", "svg", "template"):
            self.skip_depth += 1
            self.stack.append((tag, None))
            return
        if self.skip_depth:
            self.stack.append((tag, None))
            return
        attr_map = {str(k).lower(): (v or "") for k, v in attrs}
        attr_text = " ".join(
            (
                attr_map.get("id", ""),
                attr_map.get("class", ""),
                attr_map.get("itemprop", ""),
            )
        )
        frame = None
        has_container = any(f["kind"] == "container" for f in self.frames)
        if _BODY_ATTR_RE.search(attr_text) and not has_container:
            self.saw_container = True
            frame = {"kind": "container", "parts": []}
            self.frames.append(frame)
        elif tag == "p" and not has_container:
            frame = {"kind": "paragraph", "parts": []}
            self.frames.append(frame)
        elif tag in _BLOCK_TAGS and self.frames:
            for active in self.frames:
                active["parts"].append("\n")
        self.stack.append((tag, frame))

    def handle_startendtag(self, tag, attrs):
        if tag.lower() in ("br", "hr") and self.frames and not self.skip_depth:
            for active in self.frames:
                active["parts"].append("\n")

    def handle_data(self, data):
        if self.skip_depth or not self.frames or not data:
            return
        for active in self.frames:
            active["parts"].append(data)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in ("script", "style", "noscript", "svg", "template"):
            if self.skip_depth:
                self.skip_depth -= 1
            self._pop_to(tag)
            return
        if self.skip_depth:
            self._pop_to(tag)
            return
        if tag in _BLOCK_TAGS and self.frames:
            for active in self.frames:
                active["parts"].append("\n")
        self._pop_to(tag)

    def _pop_to(self, tag: str) -> None:
        if not self.stack:
            return
        idx = len(self.stack) - 1
        while idx >= 0 and self.stack[idx][0] != tag:
            idx -= 1
        if idx < 0:
            return
        while len(self.stack) > idx:
            _tag, frame = self.stack.pop()
            if frame is not None:
                if frame in self.frames:
                    self.frames.remove(frame)
                self._finish(frame)

    def _finish(self, frame: dict) -> None:
        lines = []
        seen = set()
        for line in "".join(frame["parts"]).split("\n"):
            text = clean(line)
            if len(text) < 18:
                continue
            if _NOISE_TEXT_RE.search(text) or _NOISE_LINE_RE.search(text):
                continue
            if frame["kind"] == "container" and not text.endswith(
                (".", "!", "?", "다", "요", "\"", "”", "'", ")", "]")
            ):
                continue
            key = text[:100]
            if key in seen:
                continue
            seen.add(key)
            lines.append(text)
        text = " ".join(lines).strip()
        if not text:
            return
        if frame["kind"] == "container":
            self.container_texts.append(text)
        else:
            self.paragraph_texts.append(text)

    def close(self) -> None:
        super().close()
        while self.frames:
            self._finish(self.frames.pop())


def _script_article_texts(html: str) -> list[str]:
    """본문이 JS 문자열(messageText 등)로 들어있는 기사 페이지의 본문을 추출한다."""
    texts: list[str] = []
    for match in re.finditer(
        r"(?:var\s+)?messageText\s*=\s*\"((?:[^\"\\]|\\.)*)\"",
        html,
        re.S,
    ):
        raw = match.group(1)
        try:
            decoded = json.loads('"' + raw.replace("\\'", "'") + '"')
        except Exception:
            decoded = (
                raw.replace('\\"', '"')
                .replace("\\'", "'")
                .replace("\\/", "/")
                .replace("\\n", "\n")
            )
        text = H.unescape(decoded)
        text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
        text = re.sub(r"<[^>]+>", " ", text)
        lines: list[str] = []
        for line in re.split(r"\n+", text):
            value = clean(line)
            if len(value) < 8:
                continue
            if value in ("[앵커]", "[리포트]"):
                continue
            if _NOISE_TEXT_RE.search(value) or _NOISE_LINE_RE.search(value):
                continue
            lines.append(value)
        combined = " ".join(lines).strip()
        if len(combined) >= 100:
            texts.append(combined)
    return texts


def _page_title(html: str) -> str:
    for tag in re.findall(r"<meta\b[^>]*>", html, re.I | re.S):
        attrs = _meta_attrs(tag)
        key = (attrs.get("property") or attrs.get("name") or "").lower()
        if key in ("og:title", "twitter:title"):
            value = clean(H.unescape(attrs.get("content", "")))
            if value:
                return value
    match = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    if match:
        return clean(H.unescape(re.sub(r"<[^>]+>", "", match.group(1))))
    return ""


def _meta_description(html: str) -> str:
    for tag in re.findall(r"<meta\b[^>]*>", html, re.I | re.S):
        attrs = _meta_attrs(tag)
        key = (
            attrs.get("property") or attrs.get("name") or ""
        ).lower()
        if key in ("og:description", "description", "twitter:description"):
            value = clean(H.unescape(attrs.get("content", "")))
            if len(value) >= 40:
                return value
    return ""


_SOURCE_CATEGORY_ALIASES: dict[str, str] = {
    "politics": "politics",
    "정치": "politics",
    "정치일반": "politics",
    "대통령실": "politics",
    "국회": "politics",
    "world": "world",
    "국제": "world",
    "국제일반": "world",
    "세계": "world",
    "해외": "world",
    "international": "world",
    "global": "world",
    "foreign": "world",
    "tech": "tech",
    "it": "tech",
    "it과학": "tech",
    "과학": "tech",
    "기술": "tech",
    "technology": "tech",
    "science": "tech",
    "culture": "culture",
    "연예": "culture",
    "연예스포츠": "culture",
    "스포츠": "culture",
    "문화": "culture",
    "생활문화": "culture",
    "생활": "culture",
    "entertainment": "culture",
    "sports": "culture",
    "sport": "culture",
    "economy": "economy",
    "경제": "economy",
    "증권": "economy",
    "금융": "economy",
    "business": "economy",
    "finance": "economy",
    "market": "economy",
    "realestate": "realestate",
    "부동산": "realestate",
    "건설": "realestate",
    "주택": "realestate",
    "property": "realestate",
    "housing": "realestate",
    "society": "society",
    "사회": "society",
    "사건": "society",
    "사고": "society",
    "social": "society",
    "national": "society",
    "health": "health",
    "건강": "health",
    "건강의료": "health",
    "의료": "health",
    "헬스": "health",
    "medical": "health",
    "healthcare": "health",
    "education": "education",
    "교육": "education",
    "입시": "education",
    "school": "education",
    "campus": "education",
    "etc": "etc",
    "기타": "etc",
    "other": "etc",
}

_NAVER_SECTION_CATEGORIES = {
    "100": "politics",
    "101": "economy",
    "102": "society",
    "103": "culture",
    "104": "world",
    "105": "tech",
    "106": "culture",
    "107": "culture",
    "108": "etc",
}

_NATE_MID_CATEGORIES = {
    "n0200": "politics",
    "n0300": "economy",
    "n0400": "society",
    "n0500": "world",
    "n0600": "tech",
    "n0900": "culture",
}

_SOURCE_CATEGORY_SEGMENTS = {
    "politics": "politics",
    "정치": "politics",
    "world": "world",
    "international": "world",
    "국제": "world",
    "세계": "world",
    "economy": "economy",
    "business": "economy",
    "경제": "economy",
    "society": "society",
    "사회": "society",
    "tech": "tech",
    "science": "tech",
    "it": "tech",
    "기술": "tech",
    "과학": "tech",
    "culture": "culture",
    "entertainment": "culture",
    "sports": "culture",
    "sport": "culture",
    "문화": "culture",
    "연예": "culture",
    "스포츠": "culture",
    "health": "health",
    "medical": "health",
    "건강": "health",
    "의료": "health",
    "education": "education",
    "edu": "education",
    "교육": "education",
    "realestate": "realestate",
    "real-estate": "realestate",
    "property": "realestate",
    "부동산": "realestate",
}


def _normalize_source_category_label(value: object) -> str:
    text = clean(H.unescape(str(value or ""))).lower()
    return re.sub(r"[\s/·._,\-()\[\]]+", "", text)


def _map_source_category(value: object) -> str:
    raw = clean(str(value or ""))
    if not raw:
        return ""
    normalized = _normalize_source_category_label(raw)
    if not normalized:
        return ""
    if normalized in _SOURCE_CATEGORY_ALIASES:
        return _collapse_category(_SOURCE_CATEGORY_ALIASES[normalized])
    if normalized in CATEGORY_KEYS:
        return normalized
    if normalized in MERGED_TO_ETC_KEYS:
        return "etc"
    for alias, category in _SOURCE_CATEGORY_ALIASES.items():
        if len(alias) >= 2 and alias.isalpha() and alias in normalized:
            return _collapse_category(category)
    return ""


def _extract_source_category(html: str, url: str = "") -> tuple[str, str]:
    """원문 기사 페이지의 섹션/카테고리 정보를 읽어 (내부 카테고리, 원문 라벨)로 돌려준다."""
    page = str(html or "")
    if not page and not url:
        return "", ""

    # 1) 네이버 뉴스 섹션 코드 (100 정치 ~ 107 스포츠)
    naver_code = ""
    meta_napp = re.search(
        r'napp-site-analysis["\']?\s+content=["\'][^"\']*section=(\d{2,3})',
        page,
        re.I,
    )
    if meta_napp:
        naver_code = meta_napp.group(1)
    if not naver_code:
        meta_sec = re.search(
            r'(?:sectionId|firstSection)\s*[:=]\s*["\']?(\d{3})["\']?',
            page,
            re.I,
        )
        if meta_sec:
            naver_code = meta_sec.group(1)
    if naver_code in _NAVER_SECTION_CATEGORIES:
        raw_label = ""
        redirect = re.search(
            r'redirectSection["\']?\s*[:=]\s*\{[^}]*"name"\s*:\s*"([^"]+)"',
            page,
            re.I,
        )
        if redirect:
            raw_label = clean(H.unescape(redirect.group(1)))
        return _NAVER_SECTION_CATEGORIES[naver_code], raw_label

    # 2) 메타 태그의 기사 섹션
    meta_candidates: list[str] = []
    for tag in re.findall(r"<meta\b[^>]*>", page, re.I | re.S):
        attrs = _meta_attrs(tag)
        key = (attrs.get("property") or attrs.get("name") or "").lower()
        if key in (
            "article:section",
            "og:article:section",
            "news:section",
            "section",
            "category",
            "article:category",
            "dable:category",
        ):
            value = clean(H.unescape(attrs.get("content") or attrs.get("value") or ""))
            if value:
                meta_candidates.append(value)
    for candidate in meta_candidates:
        mapped = _map_source_category(candidate)
        if mapped:
            return mapped, candidate

    # 3) JSON-LD articleSection
    for block in re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        page,
        re.I | re.S,
    ):
        try:
            obj = json.loads(H.unescape(block.strip()))
        except Exception:
            continue
        stack = [obj]
        while stack:
            current = stack.pop()
            if isinstance(current, dict):
                for key in ("articleSection", "section", "genre"):
                    value = current.get(key)
                    values = value if isinstance(value, list) else [value]
                    for candidate in values:
                        if isinstance(candidate, str):
                            mapped = _map_source_category(candidate)
                            if mapped:
                                return mapped, clean(candidate)
                stack.extend(current.values())
            elif isinstance(current, list):
                stack.extend(current)

    # 4) URL 기반 보조 판별 (네이트 mid, 언론사 섹션 경로)
    parsed = urllib.parse.urlparse(str(url or ""))
    host = (parsed.hostname or "").lower()
    query = urllib.parse.parse_qs(parsed.query)
    mid = str((query.get("mid") or [""])[0]).strip().lower()
    if mid in _NATE_MID_CATEGORIES:
        return _NATE_MID_CATEGORIES[mid], mid
    path = parsed.path or ""
    if "nate.com" in host and "/ent/" in path:
        return "culture", "연예"
    segments = [seg.strip().lower() for seg in path.split("/") if seg.strip()]
    for segment in segments:
        mapped = _SOURCE_CATEGORY_SEGMENTS.get(segment)
        if mapped:
            return _collapse_category(mapped), segment
    if any(part in path.lower() for part in ("/entertain/", "/sports/")):
        return "culture", "연예·스포츠"
    return "", ""


def _jsonld_article_texts(html: str) -> list[str]:
    texts: list[str] = []
    for block in re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        html,
        re.I | re.S,
    ):
        try:
            obj = json.loads(H.unescape(block.strip()))
        except Exception:
            continue
        stack = [obj]
        while stack:
            current = stack.pop()
            if isinstance(current, dict):
                body = current.get("articleBody")
                if isinstance(body, str):
                    value = clean(H.unescape(body))
                    if len(value) >= 60:
                        texts.append(value)
                stack.extend(current.values())
            elif isinstance(current, list):
                stack.extend(current)
    return texts


_VIDEO_VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "param", "source", "track", "wbr",
}
_MAX_ARTICLE_VIDEOS = 3


class _ArticleVideoHTMLParser(HTMLParser):
    """기사 HTML에서 iframe/video/meta 태그를 수집한다."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, bool]] = []
        self.open_videos: list[dict] = []
        self.saw_body = False
        self.iframes: list[tuple[dict, bool]] = []
        self.media: list[dict] = []
        self.meta_props: list[tuple[str, str]] = []

    def _inside_body(self) -> bool:
        return any(flag for _tag, flag in self.stack)

    def handle_starttag(self, tag, attrs):
        tag = str(tag or "").lower()
        attr_map = {str(k).lower(): (v or "") for k, v in attrs}
        if tag == "meta":
            key = (
                attr_map.get("property")
                or attr_map.get("name")
                or attr_map.get("itemprop")
                or ""
            ).strip().lower()
            content = attr_map.get("content") or attr_map.get("value") or ""
            if key and content:
                self.meta_props.append((key, content))
            return
        attr_text = " ".join(
            (
                attr_map.get("id", ""),
                attr_map.get("class", ""),
                attr_map.get("itemprop", ""),
            )
        )
        enters_body = bool(_BODY_ATTR_RE.search(attr_text)) and not self._inside_body()
        if enters_body:
            self.saw_body = True
        in_body = enters_body or self._inside_body()
        if tag == "iframe":
            self.iframes.append((attr_map, in_body))
        elif tag == "video":
            entry = {
                "src": attr_map.get("src") or attr_map.get("data-src") or "",
                "poster": attr_map.get("poster") or "",
                "type": attr_map.get("type") or "",
                "title": attr_map.get("title") or "",
                "in_body": in_body,
            }
            self.media.append(entry)
            self.open_videos.append(entry)
        elif tag == "source":
            parent = self.open_videos[-1] if self.open_videos else {}
            src = attr_map.get("src") or attr_map.get("data-src") or ""
            if src:
                self.media.append(
                    {
                        "src": src,
                        "poster": parent.get("poster", ""),
                        "type": attr_map.get("type") or parent.get("type", ""),
                        "title": parent.get("title", ""),
                        "in_body": in_body,
                    }
                )
                if parent and not parent.get("src"):
                    parent["src"] = src
                    if not parent.get("type"):
                        parent["type"] = attr_map.get("type") or ""
        if tag not in _VIDEO_VOID_TAGS:
            self.stack.append((tag, enters_body))

    def handle_endtag(self, tag):
        tag = str(tag or "").lower()
        if tag == "video" and self.open_videos:
            self.open_videos.pop()
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                del self.stack[index:]
                break


def _jsonld_video_objects(html: str) -> list[dict]:
    objects: list[dict] = []
    for block in re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        html,
        re.I | re.S,
    ):
        try:
            root = json.loads(H.unescape(block.strip()))
        except Exception:
            continue
        stack = [root]
        while stack:
            current = stack.pop()
            if isinstance(current, dict):
                raw_type = current.get("@type")
                types = raw_type if isinstance(raw_type, list) else [raw_type]
                if any(
                    isinstance(item, str) and item.lower() == "videoobject"
                    for item in types
                ):
                    objects.append(current)
                stack.extend(reversed(list(current.values())))
            elif isinstance(current, list):
                stack.extend(reversed(current))
    return objects


def _first_json_url(value) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("url", "contentUrl", "embedUrl", "@id"):
            if key in value:
                found = _first_json_url(value[key])
                if found:
                    return found
    if isinstance(value, list):
        for item in value:
            found = _first_json_url(item)
            if found:
                return found
    return ""


def _normalize_article_video(
    raw_url: str,
    base_url: str,
    *,
    title: str = "",
    thumbnail: str = "",
    direct_hint: bool = False,
) -> dict | None:
    raw = H.unescape(str(raw_url or "")).strip()
    if not raw or raw.startswith(("data:", "blob:", "javascript:", "about:")):
        return None
    try:
        absolute = urllib.parse.urljoin(base_url, raw)
        parsed = urllib.parse.urlparse(absolute)
    except Exception:
        return None
    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    host_no_www = host[4:] if host.startswith("www.") else host
    path = parsed.path or ""
    path_low = path.lower()
    query = urllib.parse.parse_qs(parsed.query)
    clean_title = clean(str(title or ""))[:100]

    def thumb_url() -> str:
        value = H.unescape(str(thumbnail or "")).strip()
        if not value:
            return ""
        try:
            resolved = urllib.parse.urljoin(base_url, value)
            p = urllib.parse.urlparse(resolved)
            return resolved if p.scheme in ("http", "https") else ""
        except Exception:
            return ""

    def result(
        provider: str,
        kind: str,
        video_url: str,
        *,
        watch_url: str = "",
        thumb: str = "",
    ) -> dict:
        payload = {
            "provider": provider,
            "kind": kind,
            "url": video_url,
        }
        if watch_url:
            payload["watchUrl"] = watch_url
        if clean_title:
            payload["title"] = clean_title
        final_thumb = thumb or thumb_url()
        if final_thumb:
            payload["thumbnail"] = final_thumb
        return payload

    # YouTube
    youtube_id = ""
    if host_no_www in ("youtu.be",):
        youtube_id = path.strip("/").split("/")[0]
    elif host_no_www.endswith("youtube.com") or host_no_www.endswith("youtube-nocookie.com"):
        if path.startswith("/watch"):
            youtube_id = (query.get("v") or [""])[0]
        else:
            parts = [part for part in path.split("/") if part]
            if len(parts) >= 2 and parts[0] in ("embed", "shorts", "live", "v"):
                youtube_id = parts[1]
    if youtube_id and re.fullmatch(r"[A-Za-z0-9_-]{6,20}", youtube_id):
        return result(
            "youtube",
            "iframe",
            f"https://www.youtube-nocookie.com/embed/{youtube_id}?rel=0&modestbranding=1",
            watch_url=f"https://www.youtube.com/watch?v={youtube_id}",
            thumb=str(thumbnail or "") or f"https://i.ytimg.com/vi/{youtube_id}/hqdefault.jpg",
        )

    # Naver Clip (iframe: clip-viewer.naver.com/oembed/?mediaId=...)
    if host_no_www == "clip-viewer.naver.com" and "/oembed" in path_low:
        media_id = (query.get("mediaId") or [""])[0]
        if re.fullmatch(r"[A-Za-z0-9_-]{6,80}", media_id):
            media_type = (query.get("mediaType") or ["VOD"])[0]
            service_type = (query.get("serviceType") or ["CLIP"])[0]
            embed = (
                "https://clip-viewer.naver.com/oembed/?"
                + urllib.parse.urlencode(
                    {
                        "mediaId": media_id,
                        "mediaType": media_type,
                        "serviceType": service_type,
                    }
                )
            )
            return result("naver-clip", "iframe", embed)

    # Naver TV
    if host_no_www in ("tv.naver.com", "m.tv.naver.com"):
        parts = [part for part in path.split("/") if part]
        video_id = ""
        if len(parts) >= 2 and parts[0] in ("embed", "v", "clip"):
            video_id = parts[1]
        if video_id and re.fullmatch(r"[A-Za-z0-9_-]{3,40}", video_id):
            return result(
                "naver-tv",
                "iframe",
                f"https://tv.naver.com/embed/{video_id}",
                watch_url=f"https://tv.naver.com/v/{video_id}",
            )

    # Kakao TV
    if host_no_www in ("tv.kakao.com", "kakaotv.daum.net"):
        parts = [part for part in path.split("/") if part]
        if parts and parts[0] == "embed":
            embed_path = "/" + "/".join(parts)
            return result("kakao-tv", "iframe", f"https://tv.kakao.com{embed_path}")
        if len(parts) >= 2 and parts[0] == "v" and re.fullmatch(r"[A-Za-z0-9_-]{3,60}", parts[1]):
            return result(
                "kakao-tv",
                "iframe",
                f"https://tv.kakao.com/embed/player/{parts[1]}",
                watch_url=f"https://tv.kakao.com/v/{parts[1]}",
            )

    # Vimeo
    if host_no_www == "player.vimeo.com":
        match = re.match(r"^/video/(\d+)", path)
        if match:
            return result(
                "vimeo",
                "iframe",
                f"https://player.vimeo.com/video/{match.group(1)}",
                watch_url=f"https://vimeo.com/{match.group(1)}",
            )
    if host_no_www == "vimeo.com":
        match = re.match(r"^/(\d+)(?:/|$)", path)
        if match:
            return result(
                "vimeo",
                "iframe",
                f"https://player.vimeo.com/video/{match.group(1)}",
                watch_url=f"https://vimeo.com/{match.group(1)}",
            )

    # Dailymotion
    if host_no_www in ("dailymotion.com", "dai.ly"):
        video_id = ""
        match = re.search(r"/video/([A-Za-z0-9]+)", path)
        if match:
            video_id = match.group(1)
        elif host_no_www == "dai.ly":
            video_id = path.strip("/").split("/")[0]
        if video_id:
            return result(
                "dailymotion",
                "iframe",
                f"https://www.dailymotion.com/embed/video/{video_id}",
                watch_url=f"https://www.dailymotion.com/video/{video_id}",
            )

    # 직접 동영상 파일 (<video>, <source>, og:video)
    video_ext = (".mp4", ".webm", ".ogv", ".ogg", ".m4v", ".mov")
    if (direct_hint or path_low.endswith(video_ext)) and parsed.scheme in ("http", "https"):
        return result("direct", "video", absolute)

    return None


def _extract_article_videos(html: str, base_url: str) -> list[dict]:
    """원문 기사 HTML에서 관련 영상(YouTube·네이버 클립/TV·카카오TV·Vimeo·직접 mp4)을 추출한다."""
    parser = _ArticleVideoHTMLParser()
    try:
        parser.feed(html)
        parser.close()
    except Exception:
        pass

    meta_values: dict[str, list[str]] = {}
    for key, content in parser.meta_props:
        meta_values.setdefault(key, []).append(H.unescape(content).strip())

    def add_candidate(target: list[dict], seen: set[str], video: dict | None) -> None:
        if not video:
            return
        url = str(video.get("url") or "")
        if not url or url in seen:
            return
        seen.add(url)
        target.append(video)

    found: list[dict] = []
    seen: set[str] = set()

    # 1) 구조화 데이터(JSON-LD VideoObject)
    for obj in _jsonld_video_objects(html):
        name = clean(str(obj.get("name") or obj.get("headline") or ""))
        thumb = _first_json_url(obj.get("thumbnailUrl"))
        for key in ("embedUrl", "contentUrl", "url"):
            raw = _first_json_url(obj.get(key))
            if not raw:
                continue
            candidate = _normalize_article_video(
                raw,
                base_url,
                title=name,
                thumbnail=thumb,
                direct_hint=key == "contentUrl",
            )
            if candidate:
                add_candidate(found, seen, candidate)
                break

    # 2) Open Graph / Twitter 플레이어 메타
    video_type = ""
    for value in meta_values.get("og:video:type", []) + meta_values.get("twitter:player:stream:content_type", []):
        if value:
            video_type = value
            break
    for key in ("og:video:secure_url", "og:video:url", "og:video", "twitter:player", "twitter:player:stream"):
        for value in meta_values.get(key, []):
            candidate = _normalize_article_video(
                value,
                base_url,
                thumbnail="",
                direct_hint=key == "twitter:player:stream" or video_type.lower().startswith("video/"),
            )
            add_candidate(found, seen, candidate)

    # 3) 본문 내 iframe / video / source
    embedded: list[tuple[bool, dict | None]] = []
    for attr_map, in_body in parser.iframes:
        src = (
            attr_map.get("data-src")
            or attr_map.get("src")
            or attr_map.get("data-lazy-src")
            or attr_map.get("data-original")
            or ""
        ).strip()
        if not src:
            continue
        embedded.append(
            (
                in_body,
                _normalize_article_video(
                    src,
                    base_url,
                    title=attr_map.get("title") or "",
                ),
            )
        )
    for entry in parser.media:
        src = str(entry.get("src") or "").strip()
        if not src:
            continue
        embedded.append(
            (
                bool(entry.get("in_body")),
                _normalize_article_video(
                    src,
                    base_url,
                    title=str(entry.get("title") or ""),
                    thumbnail=str(entry.get("poster") or ""),
                    direct_hint=True,
                ),
            )
        )
    embedded_valid = [
        (in_body, video)
        for in_body, video in embedded
        if isinstance(video, dict) and video.get("url")
    ]
    if embedded_valid:
        in_body_videos = [video for in_body, video in embedded_valid if in_body]
        chosen = in_body_videos if in_body_videos else [video for _b, video in embedded_valid]
        for video in chosen:
            add_candidate(found, seen, video)

    return found[:_MAX_ARTICLE_VIDEOS]


def _is_noise_paragraph(text: str) -> bool:
    if len(text) < 28 or len(text) > 900:
        return True
    if _NOISE_TEXT_RE.search(text):
        return True
    if len(text.split()) < 4:
        return True
    if not text.endswith((".", "!", "?", "다", "요", "…", "\"", "”", "'", ")", "]")):
        return True
    return False


def _trim_content(text: str, limit: int = CONTENT_MAX_CHARS) -> str:
    text = clean(text)
    if len(text) <= limit:
        return text
    cut = text[:limit]
    best = -1
    for m in re.finditer(r"[.!?。！？](?=\s|$)", cut):
        best = m.end()
    if best >= int(limit * 0.55):
        return cut[:best].strip()
    space = cut.rfind(" ")
    if space >= int(limit * 0.55):
        cut = cut[:space]
    return cut.rstrip(" ,·-") + "…"


def _extract_article_content_with_origin(html: str) -> tuple[str, str]:
    """(본문, 출처)를 돌려준다. 출처는 실제 기사 본문이면 article, 메타 설명뿐이면 meta."""
    parser = _ArticleHTMLParser()
    try:
        parser.feed(html)
        parser.close()
    except Exception:
        pass

    containers = sorted(
        (t for t in parser.container_texts if len(t) >= 60),
        key=len,
        reverse=True,
    )
    script_texts = _script_article_texts(html)
    paragraphs = []
    seen = set()
    for p in parser.paragraph_texts:
        if _is_noise_paragraph(p):
            continue
        key = p[:80]
        if key in seen:
            continue
        seen.add(key)
        paragraphs.append(p)

    jsonld = _jsonld_article_texts(html)
    meta = _meta_description(html)

    parts: list[str] = []
    has_article_body = False
    if containers:
        parts.append(containers[0])
        has_article_body = True
    elif script_texts:
        parts.append(script_texts[0])
        has_article_body = True
    elif paragraphs and not parser.saw_container:
        # 본문 컨테이너가 있었는데 비어 있다면 페이지 하단의 추천기사/안내 문구를
        # 본문으로 오인하지 않도록 paragraph fallback을 하지 않는다.
        parts.append(" ".join(paragraphs))
        has_article_body = True

    combined = " ".join(parts).strip()
    if combined and not containers and not script_texts:
        anchor_tokens = extract_key_tokens(_page_title(html)) | extract_key_tokens(
            meta[:400]
        )
        combined_tokens = extract_key_tokens(combined)
        if anchor_tokens and combined_tokens and not (anchor_tokens & combined_tokens):
            # 페이지 하단 추천기사/많이 본 뉴스 문단을 본문으로 오인한 경우 폐기한다.
            combined = ""
            has_article_body = False
    if len(combined) < 80:
        for candidate in jsonld:
            if len(candidate) >= 40 and candidate[:40] not in combined:
                combined = f"{combined} {candidate}".strip()
                has_article_body = True
            if len(combined) >= 120:
                break
        if len(combined) < 120 and meta and meta[:40] not in combined:
            combined = f"{combined} {meta}".strip()
    if len(combined) < 60 and meta:
        combined = meta
    if not combined:
        return "", ""
    origin = "article" if has_article_body else "meta"
    return _trim_content(combined, CONTENT_CACHE_CHARS), origin


def _extract_article_content(html: str) -> str:
    text, _origin = _extract_article_content_with_origin(html)
    return text

def resolve_article_content(article_url: str, cached: dict | None = None) -> dict:
    entry = dict(cached or {})
    now = time.time()
    content = str(entry.get("content") or "")
    if (
        content
        and entry.get("version") == CONTENT_CACHE_VERSION
        and now - float(entry.get("at") or 0) < CONTENT_CACHE_TTL
    ):
        entry["content"] = content
        return entry
    if (
        entry.get("error")
        and not content
        and now - float(entry.get("at") or 0) < CONTENT_ERROR_TTL
    ):
        return entry

    if "msn.com" in article_url:
        entry.update({"content": "", "error": "msn page skipped", "at": now})
        return entry
    if _is_blocked_url(article_url):
        entry.update({"content": "", "error": "blocked domain", "at": now})
        return entry

    publisher = str(entry.get("publisher") or "")
    if not publisher:
        publisher = (
            decode_google_news_url(article_url)
            if _google_news_token(article_url)
            else article_url
        )
    if not publisher:
        entry.update({"content": "", "error": "decode failed", "at": now})
        return entry
    if _is_blocked_url(publisher):
        entry.update({"content": "", "error": "blocked domain", "at": now})
        return entry
    if "msn.com" in publisher:
        entry.update(
            {"publisher": publisher, "content": "", "error": "msn page skipped", "at": now}
        )
        return entry

    fetch_url = publisher
    if any(ord(ch) > 127 for ch in fetch_url):
        fetch_url = urllib.parse.quote(fetch_url, safe=":/?&=%#[]@!$&'()*+,;~-._")
    try_urls = [fetch_url]
    mbc = re.search(r"m\.imbc\.com/enews/view/(\d+)", publisher)
    if mbc:
        try_urls.append(
            f"https://enews.imbc.com/News/RetrieveNewsInfo/{mbc.group(1)}"
        )
    text = ""
    content_origin = ""
    videos: list[dict] = []
    final_url = publisher
    last_error = ""
    page_title = ""
    source_category = ""
    source_category_label = ""
    source_category_checked = False
    for try_url in try_urls:
        try:
            html, final_url = _http_get_document(
                try_url,
                timeout=8,
                referer="https://news.google.com/" if _google_news_token(article_url) else None,
            )
            page_title = _page_title(html) or page_title
            if not source_category_checked:
                source_category, source_category_label = _extract_source_category(
                    html, final_url
                )
                source_category_checked = True
            text, content_origin = _extract_article_content_with_origin(html)
            if text:
                videos = _extract_article_videos(html, final_url)
                break
        except Exception as exc:
            last_error = str(exc)[:160]
    category_fields = (
        {
            "sourceCategory": source_category,
            "sourceCategoryLabel": source_category_label,
            "sourceCategoryChecked": True,
        }
        if source_category_checked
        else {}
    )
    if text:
        entry.update(
            {
                "publisher": final_url,
                "pageTitle": page_title,
                "content": text,
                "contentOrigin": content_origin or "meta",
                "videos": videos,
                "error": "",
                "version": CONTENT_CACHE_VERSION,
                "at": now,
                **category_fields,
            }
        )
    else:
        entry.update(
            {
                "publisher": final_url or publisher,
                "content": "",
                "contentOrigin": "",
                "videos": [],
                "error": last_error or "no content",
                "version": CONTENT_CACHE_VERSION,
                "at": now,
                **category_fields,
            }
        )
    return entry


def enrich_contents(
    items: list[dict],
    search_items: list[dict],
    budget: float = CONTENT_BUDGET_SECONDS,
    max_workers: int = 6,
) -> int:
    """기사 원문에서 5줄 내외 본문 발췌(content)를 붙인다. 캐시 우선."""
    cache = _load_content_cache()
    changed = False
    targets: list[tuple[dict, str]] = []
    url_hints: dict[str, list[tuple[str, str]]] = {}
    for obj in list(items or []) + list(search_items or []):
        if not isinstance(obj, dict):
            continue
        url = str(obj.get("originalUrl") or obj.get("url") or "").strip()
        if url.startswith(("http://", "https://")):
            targets.append((obj, url))
            hint = (
                clean(str(obj.get("title") or "")),
                clean(str(obj.get("keyword") or "")),
            )
            url_hints.setdefault(url, []).append(hint)

    now = time.time()
    pending: list[str] = []
    forced_refresh: set[str] = set()
    seen: set[str] = set()
    for url in {url for _, url in targets}:
        entry = cache.get(url) or {}
        content = str(entry.get("content") or "")
        fresh = now - float(entry.get("at") or 0) < CONTENT_CACHE_TTL
        version_ok = entry.get("version") == CONTENT_CACHE_VERSION
        cache_ok = bool(content and version_ok and fresh)
        conflict = False
        if cache_ok:
            page_title = clean(str(entry.get("pageTitle") or ""))
            hints = [hint for hint in url_hints.get(url, []) if hint[0] or hint[1]]
            if page_title and hints:
                if not any(
                    _page_matches_issue(title, keyword, page_title, content)
                    for title, keyword in hints
                ):
                    conflict = True
        if cache_ok and not conflict:
            continue
        if (
            entry.get("error")
            and not content
            and version_ok
            and fresh
            and not conflict
        ):
            continue
        if "msn.com" in url:
            cache[url] = {
                "content": "",
                "error": "msn page skipped",
                "version": CONTENT_CACHE_VERSION,
                "at": now,
            }
            changed = True
            continue
        if url not in seen:
            seen.add(url)
            if conflict:
                forced_refresh.add(url)
            pending.append(url)

    if pending:
        deadline = time.time() + max(1.0, float(budget))
        executor = ThreadPoolExecutor(max_workers=max(1, int(max_workers)))
        futures = {
            executor.submit(
                resolve_article_content,
                url,
                {} if url in forced_refresh else (cache.get(url) or {}),
            ): url
            for url in pending
        }
        try:
            for future in as_completed(
                futures, timeout=max(0.1, deadline - time.time())
            ):
                url = futures[future]
                try:
                    cache[url] = future.result()
                except Exception as exc:
                    cache[url] = {
                        "content": "",
                        "error": str(exc)[:160],
                        "at": time.time(),
                    }
                changed = True
        except FutureTimeoutError:
            pass
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    # 1차 본문이 짧거나 비어 있으면 같은 이슈의 관련/대체 기사 원문으로 보완하되,
    # 후보 기사 페이지 제목/본문이 현재 이슈 제목과 관련 있는지 교차검증한다.
    fallback_map: dict[str, list[str]] = {}
    fallback_urls: list[str] = []
    seen_fb: set[str] = set()
    for obj, url in targets:
        primary = clean(str((cache.get(url) or {}).get("content") or ""))
        if len(primary) >= 160:
            continue
        obj_title = clean(str(obj.get("title") or ""))
        keyword = clean(str(obj.get("keyword") or ""))
        rel_urls: list[str] = []
        for rel in obj.get("related") or []:
            if not isinstance(rel, dict):
                continue
            # 제목이 다른 관련 기사의 본문을 가져오면 제목·요약·본문이 서로 달라진다.
            # 같은 기사 제목을 가진 관련 기사만 본문 보완 후보로 사용한다.
            if not titles_match(obj_title, str(rel.get("title") or "")):
                continue
            rurl = str(rel.get("originalUrl") or rel.get("url") or "").strip()
            if not rurl.startswith(("http://", "https://")):
                continue
            if rurl == url or "msn.com" in rurl or rurl in rel_urls:
                continue
            rel_urls.append(rurl)
            if len(rel_urls) >= 2:
                break
        alt_urls = obj.get("alt_urls") or obj.get("altUrls") or []
        if isinstance(alt_urls, list):
            for aurl in alt_urls:
                if not isinstance(aurl, str):
                    continue
                aurl = aurl.strip()
                if not aurl.startswith(("http://", "https://")):
                    continue
                if aurl == url or "msn.com" in aurl or aurl in rel_urls:
                    continue
                rel_urls.append(aurl)
                if len(rel_urls) >= 4:
                    break
        fallback_map[url] = rel_urls
        for rurl in rel_urls:
            entry = cache.get(rurl) or {}
            c = str(entry.get("content") or "")
            if (
                c
                and entry.get("version") == CONTENT_CACHE_VERSION
                and now - float(entry.get("at") or 0) < CONTENT_CACHE_TTL
            ):
                continue
            if (
                entry.get("error")
                and not c
                and now - float(entry.get("at") or 0) < CONTENT_ERROR_TTL
            ):
                continue
            if rurl not in seen_fb:
                seen_fb.add(rurl)
                fallback_urls.append(rurl)

    if fallback_urls:
        deadline = time.time() + max(1.0, float(budget) * 0.6)
        executor = ThreadPoolExecutor(max_workers=max(1, int(max_workers)))
        futures = {
            executor.submit(
                resolve_article_content, rurl, cache.get(rurl) or {}
            ): rurl
            for rurl in fallback_urls
        }
        try:
            for future in as_completed(
                futures, timeout=max(0.1, deadline - time.time())
            ):
                rurl = futures[future]
                try:
                    cache[rurl] = future.result()
                except Exception as exc:
                    cache[rurl] = {
                        "content": "",
                        "error": str(exc)[:160],
                        "at": time.time(),
                    }
                changed = True
        except FutureTimeoutError:
            pass
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    if changed:
        _save_content_cache(cache)

    count = 0
    for obj, url in targets:
        obj_title = clean(str(obj.get("title") or ""))
        keyword = clean(str(obj.get("keyword") or ""))
        candidate_urls = [url] + list(fallback_map.get(url, []))
        best_content = ""
        best_url = ""
        best_origin = ""
        best_videos: list[dict] = []
        best_source_category = ""
        best_source_category_label = ""
        best_source_checked = False
        for candidate_url in candidate_urls:
            entry = cache.get(candidate_url) or {}
            raw_content = clean(str(entry.get("content") or ""))
            if not raw_content:
                continue
            page_title = clean(str(entry.get("pageTitle") or ""))
            if not _page_matches_issue(obj_title, keyword, page_title, raw_content):
                continue
            if len(raw_content) > len(best_content):
                best_content = raw_content
                best_url = candidate_url
                best_origin = str(entry.get("contentOrigin") or "article")
                best_source_checked = bool(entry.get("sourceCategoryChecked"))
                best_source_category = str(entry.get("sourceCategory") or "")
                best_source_category_label = str(
                    entry.get("sourceCategoryLabel") or ""
                )
                cached_videos = entry.get("videos")
                best_videos = (
                    [video for video in cached_videos if isinstance(video, dict)]
                    if isinstance(cached_videos, list)
                    else []
                )
        if best_content and best_url and best_url != url:
            # 대표 URL의 본문을 못 구했거나 다른 같은 이슈 기사 본문만 검증되면
            # 그 기사를 대표로 승격해 제목·URL·이미지가 서로 같은 기사를 가리키게 한다.
            alts = obj.get("alt_urls") if isinstance(obj.get("alt_urls"), list) else []
            alts = [str(a).strip() for a in alts if str(a).strip() and str(a).strip() != best_url]
            if url and url not in alts:
                alts.append(url)
            obj["alt_urls"] = alts
            obj["url"] = best_url
            host = (urllib.parse.urlparse(best_url).hostname or "").lower()
            if "nate.com" in host:
                obj["urlSource"] = "nate"
            elif "naver.com" in host:
                obj["urlSource"] = "naver"
            elif "google.com" in host:
                obj["urlSource"] = "gnews"
            obj.pop("originalUrl", None)
            obj["image"] = ""
            obj.pop("imageProvider", None)
            obj.pop("imageOrigin", None)
        content = _trim_content(best_content)
        raw_summary = clean(str(obj.get("summary") or ""))
        summary = (
            raw_summary
            if raw_summary
            and _text_matches_issue(obj_title, keyword, snippet=raw_summary)
            else ""
        )
        if content and summary and len(content) < 130 and summary[:25] not in content:
            content = _trim_content(f"{summary} {content}")
        if content:
            obj["content"] = content
            obj["contentSource"] = best_origin or "article"
            if best_source_checked:
                obj["sourceCategoryChecked"] = True
                if best_source_category:
                    obj["sourceCategory"] = best_source_category
                else:
                    obj.pop("sourceCategory", None)
                if best_source_category_label:
                    obj["sourceCategoryLabel"] = best_source_category_label
                else:
                    obj.pop("sourceCategoryLabel", None)
            if best_videos:
                obj["videos"] = best_videos
            else:
                obj.pop("videos", None)
            count += 1
        elif summary:
            obj["content"] = _trim_content(summary)
            obj["contentSource"] = "feed_summary"
            obj.pop("videos", None)
            count += 1
        else:
            obj.pop("content", None)
            obj.pop("contentSource", None)
            obj.pop("videos", None)
    return count

def enrich_source_categories(
    objects: list[dict],
    budget: float = 10,
    max_workers: int = 6,
) -> int:
    """원문 기사 페이지의 섹션(카테고리)을 확인해 항목에 붙인다. 캐시 우선."""
    cache = _load_content_cache()
    changed = False
    updated = 0
    pending: dict[str, list[dict]] = {}
    for obj in objects or []:
        if not isinstance(obj, dict):
            continue
        if obj.get("sourceCategoryChecked"):
            continue
        url = clean(str(obj.get("originalUrl") or obj.get("url") or ""))
        if not url.startswith(("http://", "https://")):
            continue
        entry = cache.get(url) or {}
        if entry.get("sourceCategoryChecked"):
            obj["sourceCategoryChecked"] = True
            key = str(entry.get("sourceCategory") or "")
            label = str(entry.get("sourceCategoryLabel") or "")
            if key:
                obj["sourceCategory"] = key
            else:
                obj.pop("sourceCategory", None)
            if label:
                obj["sourceCategoryLabel"] = label
            else:
                obj.pop("sourceCategoryLabel", None)
            updated += 1
            continue
        if "msn.com" in url or _is_blocked_url(url):
            obj["sourceCategoryChecked"] = True
            updated += 1
            continue
        pending.setdefault(url, []).append(obj)

    if pending:
        deadline = time.time() + max(1.0, float(budget))

        def fetch_for_url(url: str) -> tuple[str, dict, tuple[str, str] | None]:
            entry = cache.get(url) or {}
            target = clean(str(entry.get("publisher") or "")) or url
            if _google_news_token(target):
                decoded = decode_google_news_url(target)
                if decoded:
                    target = decoded
            if (
                not target.startswith(("http://", "https://"))
                or _is_blocked_url(target)
                or "msn.com" in target
            ):
                return url, entry, None
            timeout = max(2.0, min(6.0, deadline - time.time()))
            html, final_url = _http_get_document(
                target,
                timeout=timeout,
                referer=(
                    "https://news.google.com/"
                    if _google_news_token(url)
                    else None
                ),
            )
            key, label = _extract_source_category(html, final_url)
            new_entry = {
                **entry,
                "sourceCategoryChecked": True,
                "sourceCategory": key,
                "sourceCategoryLabel": label,
            }
            if not new_entry.get("publisher"):
                new_entry["publisher"] = final_url
            return url, new_entry, (key, label)

        executor = ThreadPoolExecutor(max_workers=max(1, int(max_workers)))
        futures = {
            executor.submit(fetch_for_url, url): url for url in pending
        }
        try:
            for future in as_completed(
                futures, timeout=max(0.1, deadline - time.time())
            ):
                url = futures[future]
                try:
                    _url, new_entry, result = future.result()
                except Exception:
                    continue
                if result is None:
                    for obj in pending.get(url, []):
                        obj["sourceCategoryChecked"] = True
                        updated += 1
                    continue
                key, label = result
                cache[url] = new_entry
                changed = True
                for obj in pending.get(url, []):
                    obj["sourceCategoryChecked"] = True
                    updated += 1
                    if key:
                        obj["sourceCategory"] = key
                    else:
                        obj.pop("sourceCategory", None)
                    if label:
                        obj["sourceCategoryLabel"] = label
                    else:
                        obj.pop("sourceCategoryLabel", None)
        except FutureTimeoutError:
            pass
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    if changed:
        _save_content_cache(cache)
    return updated


# ---------------------------------------------------------------- AI article summary
# 로컬 OpenCode API로 기사 본문을 쉬운 말 요약(aiSummary)으로 만든다.
# 웹사이트는 OpenCode를 호출하지 않고 Supabase에 저장된 결과만 표시한다.
def _load_summary_cache() -> dict:
    if not SUMMARY_CACHE_FILE.exists():
        return {}
    try:
        cache = json.loads(SUMMARY_CACHE_FILE.read_text(encoding="utf-8"))
        return cache if isinstance(cache, dict) else {}
    except Exception:
        return {}


def _save_summary_cache(cache: dict) -> None:
    try:
        SUMMARY_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SUMMARY_CACHE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(SUMMARY_CACHE_FILE)
    except Exception:
        pass


def _summary_cache_key(text: str, title: str = "") -> str:
    normalized = re.sub(r"\s+", " ", str(text or "")).strip()
    normalized_title = re.sub(r"\s+", " ", str(title or "")).strip()
    value = f"{normalized_title}\n{normalized}" if normalized_title else normalized
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _summary_enabled() -> bool:
    _load_local_env()
    raw = os.environ.get("OPENCODE_SUMMARY_ENABLED", "1").strip().lower()
    return raw not in ("0", "false", "no", "off")


def _summary_models() -> list[tuple[str, str]]:
    _load_local_env()
    tokens: list[str] = []
    configured = os.environ.get("OPENCODE_SUMMARY_MODEL", "").strip()
    if configured:
        tokens.append(configured)
    else:
        tokens.extend(f"{provider}/{model}" for provider, model in DEFAULT_SUMMARY_MODELS)
    fallback = os.environ.get("OPENCODE_SUMMARY_FALLBACK_MODELS", "").strip()
    if fallback:
        tokens.extend(token.strip() for token in fallback.split(",") if token.strip())

    models: list[tuple[str, str]] = []
    seen: set[str] = set()
    for token in tokens:
        if "/" not in token:
            continue
        provider, model_id = token.split("/", 1)
        provider = provider.strip()
        model_id = model_id.strip()
        label = f"{provider}/{model_id}"
        if provider and model_id and label not in seen:
            seen.add(label)
            models.append((provider, model_id))
    return models


def _summary_env_float(name: str, default: float, minimum: float, maximum: float) -> float:
    _load_local_env()
    try:
        value = float(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        value = default
    return max(minimum, min(maximum, value))


def _summary_budget() -> float:
    return _summary_env_float("OPENCODE_SUMMARY_BUDGET", SUMMARY_BUDGET_SECONDS, 5.0, 240.0)


def _summary_workers() -> int:
    return int(_summary_env_float("OPENCODE_SUMMARY_WORKERS", SUMMARY_MAX_WORKERS, 1.0, 8.0))


def _summary_timeout() -> float:
    return _summary_env_float("OPENCODE_SUMMARY_TIMEOUT", SUMMARY_TIMEOUT_SECONDS, 5.0, 120.0)


def _build_summary_prompt(title: str, text: str) -> str:
    safe_title = re.sub(r"\s+", " ", str(title or "")).strip()[:160]
    body = str(text or "").strip()[:CONTENT_MAX_CHARS]
    highlight_span = _HIGHLIGHT_SPAN_OPEN
    bold_span = _BOLD_SPAN_OPEN
    return (
        "너는 '쉬운뉴스'의 기사 편집자다. 아래 기사 제목과 본문 전체를 초등학생·중학생도 "
        "바로 이해할 수 있는 아주 쉬운 한국어 기사로 다시 써라.\n"
        "규칙:\n"
        "- 첫 번째 문단은 반드시 '이 기사는 ...에 대한 내용이에요.' 형식으로 이 기사가 무엇에 관한 "
        "기사인지 한 문장으로 짧고 쉽게 써라. 첫 문단에는 다른 내용을 섞지 말고 그 문장만 <p>...</p>로 "
        "쓰고, 첫 문단 다음에는 빈 줄을 넣어라. 첫 문단에는 하이라이트나 굵은 강조를 넣지 마라.\n"
        "- 두 번째 문단부터 기사 본문 내용을 설명해라. 짧은 줄거리로만 줄이지 말고 기사에 나온 "
        "사건·배경·숫자·인용·결론 등 중요한 내용을 빠뜨리지 말고 처음부터 끝까지 쉽게 풀어 써라.\n"
        "- 초등학생·중학생이 읽어도 바로 이해할 수 있는 아주 쉬운 생활 한국어를 사용해라.\n"
        "- 모든 문장은 '~했어요', '~해요', '~예요', '~이에요'처럼 부드러운 해요체로 끝내라. "
        "'~습니다', '~입니다', '~한다', '~였다' 같은 딱딱한 보도문 말투는 쓰지 마라.\n"
        "- 앵커·기자 말투(예: '[앵커]', '[리포트]', '기자입니다', '보도했습니다', "
        "'전해 드립니다', '취재했습니다')를 쓰지 마라. 옆 사람에게 이야기하듯 자연스럽게 풀어 써라.\n"
        "- 어려운 한자어와 법률·경제·정치·행정 용어가 나오면 쉬운 말로 바꾸거나 바로 이어서 "
        "초등학생도 알 수 있게 설명해라.\n"
        "- 문단은 짧게 나누고 각 문단을 <p>...</p>로 감싸라. 한 문단은 1~3문장으로 쓰고 "
        "문단 사이에는 빈 줄을 넣어라.\n"
        "- 기사 내용을 충분히 설명할 수 있도록 전체 10~20문단 정도로 넉넉하게 써라. "
        "기사가 짧으면 내용에 맞게 문단 수를 조절해라.\n"
        "- 하이라이트와 굵은 강조는 서로 다른 표시다. 같은 글자에 두 형식을 겹쳐 쓰지 마라.\n"
        "- 하이라이트: 기사에서 꼭 기억해야 할 핵심 문구(2어절 이상의 구나 문장)는 갯수 제한을 두지 말고 "
        "중요한 만큼 아래 하늘색 하이라이트 <span> 태그로 감싸라. 단어 하나짜리는 하이라이트하지 마라. "
        "모든 문단에 억지로 넣지 말고 중요한 내용이 있는 곳에만 넣어라. <mark> 태그는 절대 쓰지 마라.\n"
        f"  {highlight_span}핵심 문구</span>\n"
        "- 굵은 강조: 기사에서 중요한 단어(인물·기관·제품·핵심 용어)와 중요한 숫자(금액, 비율, 인원, "
        "순위, 날짜 등)는 기본 글자색은 그대로 두고 굵은 글씨만 되도록 아래 굵게 <span> 태그로 감싸라. "
        "배경색이나 글자색은 바꾸지 마라.\n"
        f"  {bold_span}중요한 단어</span> / {bold_span}366%</span> / {bold_span}636억 달러</span>\n"
        "- '회사', '발표', '매출', '사람', '오늘' 같은 일반적인 단어는 하이라이트하거나 굵게 강조하지 마라. "
        "하지만 기사 내용을 이해하는 데 중요한 숫자는 빠뜨리지 말고 굵게 강조해라.\n"
        "- 같은 단어나 표현을 불필요하게 여러 번 하이라이트하거나 굵게 강조하지 마라.\n"
        "- 강조와 하이라이트는 반드시 의미 단위 전체를 감싸라. 조사·어미가 붙은 말은 잘라내지 말고 "
        "어절 전체를 감싸라. (나쁜 예: '연장'된, '291곳'에서, '2시12분'쯤에, '특별감독에 돌입'해요 / "
        "좋은 예: 연장된, 291곳에서, 2시12분쯤에, 특별감독에 돌입해요)\n"
        "- '서울 전역', 'AI 데이터센터', '토지거래허가구역'처럼 붙여 쓰는 개념이나 복합어는 "
        "한 단어만 떼지 말고 자연스러운 한 덩어리로 통째로 감싸라.\n"
        "- 같은 종류의 강조가 붙어 이어지는 말은 따로 나누지 말고 자연스러운 한 구로 묶어라.\n"
        "- 날짜·시간·숫자는 정말 핵심적인 것만 굵게 강조하고, 지나가는 모든 숫자를 다 강조하지 마라. "
        "사건 시각처럼 꼭 필요한 숫자는 '17일 오후 2시12분'처럼 한 덩어리로 감싸라.\n"
        "- 숫자 비교, 순위, 일정, 지역 목록, 원인과 결과, 찬반 의견처럼 표로 정리하면 훨씬 이해하기 쉬운 "
        "내용은 <table>...</table> 표를 만들어 넣어라. 표가 자연스럽지 않은 기사는 억지로 넣지 마라.\n"
        "- 표는 <table><caption>표 제목</caption><thead><tr><th>항목</th>...</tr></thead>"
        "<tbody><tr><td>내용</td>...</tr></tbody></table> 형식으로 쓰고, 행은 2~5개 정도로 짧게, "
        "셀에는 핵심만 쉬운 말로 써라.\n"
        "- 표의 <caption>에는 이 표가 무엇을 비교·정리한 것인지 기사 내용에 맞게 구체적으로 써라. "
        "'표', '비교', '현황', '정리', '핵심 내용' 같은 막연한 제목은 쓰지 마라. "
        "(예: <caption>주요 호텔 딸기 뷔페 가격 인상률</caption>, <caption>지역별 예상 적설량</caption>)\n"
        "- 표 안에는 <span> 강조나 하이라이트를 넣지 마라.\n"
        "- 모든 표·도식·stats·bars 위에는 무엇에 대한 내용인지 한눈에 알 수 있는 구체적인 제목을 반드시 "
        "붙여라. '핵심 숫자', '사건 흐름', '사건 전개', '주요 일정', '비교', '결과' 같은 막연한 제목은 쓰지 마라.\n"
        "- 절차, 원인→과정→결과, 시간 순서, 찬반·주장과 실제 비교처럼 간단한 도식으로 보여주면 이해가 "
        "쉬운 내용은 글 중간에 아래 형식의 도식 블록을 넣어라. 실제 그림 대신 글상자와 화살표로 표현한다. "
        "도식이 억지스러운 기사에는 넣지 마라.\n"
        "  <diagram type=\"flow\" title=\"도식이 무엇을 보여주는지 구체적인 제목\">\n"
        "  <step label=\"원인\">짧은 내용</step>\n"
        "  <step label=\"과정\">짧은 내용</step>\n"
        "  <step label=\"결과\">짧은 내용</step>\n"
        "  </diagram>\n"
        "- 원인→과정→결과, 사건 전개, 절차, 시간 순서처럼 흐름이 있는 내용은 표보다 flow 또는 timeline 도식을 "
        "우선 사용해라. 항목별 정리나 양쪽 비교는 표 또는 compare 도식을 상황에 맞게 골라라.\n"
        "- 도식 type은 flow(순서·원인→결과), timeline(날짜·시각별 사건 전개), compare(양쪽 비교)만 사용해라. "
        "timeline은 label에 날짜나 시각을 적고 step 2~5개를 써라. compare는 step 2개를 써라. step은 2~5개, "
        "각 step 내용은 한 문장 이하로 짧게 쓰고 label은 짧게 적어라. 도식의 title에는 이 도식이 무엇에 "
        "대한 것인지 기사 내용에 맞게 구체적으로 적어라. (예: title=\"남가좌동 빌라 화재 사건 경과\")\n"
        "- 핵심 숫자(비율, 금액, 인원, 기간 등) 2~4개를 한눈에 보여주면 이해가 쉬운 기사는 아래 stats 블록을 "
        "넣어라. 각 stat의 내용은 짧은 숫자와 단위만 쓰고 label에 설명을 적어라. stats의 title에는 이 "
        "숫자들이 무엇을 보여주는지 구체적으로 적어라. (예: title=\"화재 피해 및 구속 현황\")\n"
        "  <stats title=\"매출 실적 핵심 수치\">\n"
        "  <stat label=\"매출 증가율\">366%</stat>\n"
        "  <stat label=\"분기 매출\">636억 달러</stat>\n"
        "  </stats>\n"
        "- 숫자 크기를 막대로 비교하면 이해가 쉬운 기사(지지율, 비율, 순위, 매출 비교 등)는 아래 bars 블록을 "
        "넣어라. bar는 2~5개, value에는 비교할 숫자만 쓰고 태그 안에는 화면에 보여줄 값을 써라. bars의 "
        "title에는 무엇을 비교하는지 기사 내용에 맞게 구체적으로 적어라. (예: title=\"삼성전자·SK하이닉스 "
        "고점 대비 하락률\")\n"
        "  <bars title=\"찬성·반대 의견 비율\">\n"
        "  <bar label=\"찬성\" value=\"54\">54%</bar>\n"
        "  <bar label=\"반대\" value=\"41\">41%</bar>\n"
        "  </bars>\n"
        "- 도식·stats·bars 안에는 <span> 강조나 하이라이트를 넣지 마라.\n"
        "- 표·도식·stats·bars 같은 시각화 블록은 첫 소개 문단 바로 아래(기사 맨 앞)에 빈 줄을 두고 "
        "배치해라. 본문 중간에 흩어 놓지 말고, 시각화가 여러 개면 첫 문단 아래에 이어서 배치해라.\n"
        "- 각 <span> 태그의 style 값은 위 두 형식에서 한 글자도 바꾸지 마라.\n"
        "- 본문 HTML은 <p>, 위 두 종류의 <span>, 표를 위한 <table>, <caption>, <thead>, <tbody>, <tr>, <th>, <td>, "
        "도식을 위한 <diagram>, <step>, 숫자 카드를 위한 <stats>, <stat>, 막대 비교를 위한 <bars>, <bar> "
        "태그만 사용해라. <br>, <strong>, <b>, <em>, <div>, <ul>, <li> 등 다른 태그는 쓰지 마라.\n"
        "- 제목은 사람들이 궁금해하고 클릭하고 싶어지는 자극적이지만 기사 핵심·사건·주제와 어긋나지 "
        "않는 한국어 제목으로 새로 써라. 30자 이내, 따옴표나 이모지 없이 한 줄로 써라.\n"
        "- 제목이나 본문에 기사에 없는 사실을 왜곡하거나 만들어내지 마라.\n"
        "- 출력은 반드시 아래 형식으로만 작성해라. 코드블록, 설명, 머리말을 붙이지 마라.\n"
        "제목: <자극적인 제목>\n"
        "본문:\n"
        "<p>이 기사는 ...에 대한 내용이에요.</p>\n\n"
        "<p>...</p>\n"
        f"제목: {safe_title}\n"
        f"본문:\n{body}"
    )

def _error_text(raw: str) -> str:
    value = str(raw or "").strip()
    try:
        parsed = json.loads(value)
        if isinstance(parsed, dict):
            return str(parsed.get("message") or parsed.get("_tag") or value)[:240]
    except Exception:
        pass
    return value[:240]


def _call_opencode_generate(
    prompt: str, provider: str, model_id: str, timeout: float
) -> str:
    _load_local_env()
    binary = os.environ.get("OPENCODE_BIN") or shutil.which("opencode") or "opencode"
    variant = os.environ.get("OPENCODE_SUMMARY_VARIANT", "medium").strip()
    command = [binary, "api", "post", "/api/experimental/generate/text", "--data"]
    last_error = ""
    for use_variant in ([variant, ""] if variant else [""]):
        model_ref: dict[str, str] = {"providerID": provider, "id": model_id}
        if use_variant:
            model_ref["variant"] = use_variant
        payload = json.dumps(
            {"prompt": prompt, "model": model_ref},
            ensure_ascii=False,
        )
        try:
            proc = subprocess.run(
                command + [payload],
                capture_output=True,
                text=True,
                timeout=timeout,
            )
        except FileNotFoundError as exc:
            raise RuntimeError("opencode CLI를 찾지 못했습니다") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("OpenCode 응답 시간 초과") from exc
        stdout = (proc.stdout or "").strip()
        stderr = (proc.stderr or "").strip()
        if proc.returncode == 0:
            break
        last_error = _error_text(stdout or stderr) or f"HTTP {proc.returncode}"
        if use_variant and "variant unavailable" in last_error.lower():
            continue
        raise RuntimeError(last_error)
    else:
        raise RuntimeError(last_error)
    stdout = (proc.stdout or "").strip()
    try:
        parsed = json.loads(stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"OpenCode 응답 JSON 파싱 실패: {stdout[:160]}") from exc
    text = str((parsed.get("data") or {}).get("text") or "").strip()
    if not text:
        raise RuntimeError("OpenCode 빈 응답")
    return text


def _normalize_ai_summary(text: str) -> str:
    value = str(text or "").strip()
    value = re.sub(r"^```(?:html)?\s*", "", value, flags=re.I)
    value = re.sub(r"\s*```$", "", value)
    value = re.sub(r"^(?:AI\s*)?요약\s*[:：]\s*", "", value, flags=re.I)
    value = value.strip().strip('"').strip("'").strip()
    if len(value) > SUMMARY_MAX_CHARS:
        value = value[:SUMMARY_MAX_CHARS].rstrip()
    return value


def _parse_ai_summary_payload(raw: str, fallback_title: str) -> tuple[str, str]:
    value = str(raw or "").strip()
    value = re.sub(r"^```(?:html|text)?\s*", "", value, flags=re.I)
    value = re.sub(r"\s*```$", "", value)
    value = re.sub(
        r"\*\*\s*(제목|타이틀|본문|요약)\s*[:：]\s*\*\*",
        r"\1:",
        value,
    )

    title = ""
    title_match = re.search(r"(?:^|\n)\s*(?:제목|타이틀)\s*[:：]\s*([^\n]+)", value)
    if title_match:
        title = title_match.group(1).strip()
        value = value[: title_match.start()] + value[title_match.end() :]
    summary_match = re.search(r"(?:^|\n)\s*(?:요약|본문)\s*[:：]\s*", value)
    if summary_match:
        value = value[summary_match.end() :]

    title = re.sub(r"\s+", " ", title).strip().strip('"').strip("'").strip()
    title = re.sub(r"^[*_`]+|[*_`]+$", "", title).strip()[:80]
    if not title:
        title = re.sub(r"\s+", " ", str(fallback_title or "")).strip()[:80]
    summary = _normalize_ai_summary(value)
    return title, summary


_AI_LEAK_RE = re.compile(
    r"(?:BindingFlags|"
    r"\bWait\b[^\n]{0,60}\b(?:I|let|need|output|title)\b|"
    r"\bI\s+need\s+(?:to|a|the)\b|"
    r"\bLet['’]?s\s+(?:use|write|output|fix|try|ensure)\b|"
    r"\bWe['’]?ll\s+use\b|"
    r"\bI['’]?ll\s+(?:rewrite|write|fix|use|output)\b|"
    r"\bI\s+will\s+(?:rewrite|write|fix|use|output)\b|"
    r"\bActually\b[^\n]{0,30}\b(?:final|title|use|output)\b|"
    r"\bfinal\s+title\s*:|\boutput\s+title\b|\bBody\s*:|"
    r"Syntax\s*check|Need\s+(?:no\s+error|fix)|"
    r"<\|[^|>\n]{1,40}\|>|"
    r"(?:^|\n)\s*(?:제목|타이틀|본문|요약)\s*[:：]|"
    r"<p>\s*(?:Wait|Hmm|Okay|Alright)\b)",
    re.I,
)


def _summary_structure_invalid(body: str) -> bool:
    """모델이 같은 문단·도식·표를 반복 출력한 경우를 걸러낸다."""
    paragraphs: list[str] = []
    for raw in re.findall(r"<p\b[^>]*>(.*?)</p>", body, re.I | re.S):
        plain = re.sub(r"<[^>]+>", " ", raw)
        norm = re.sub(r"\s+", "", H.unescape(plain)).lower()
        if len(norm) >= 18:
            paragraphs.append(norm)
    if len(paragraphs) != len(set(paragraphs)):
        return True

    visual_patterns = (
        r"<diagram\b[^>]*>.*?</diagram>",
        r"<stats\b[^>]*>.*?</stats>",
        r"<bars\b[^>]*>.*?</bars>",
        r"<figure\b[^>]*class=\"[^\"]*news-(?:diagram|stats|bars)[^\"]*\"[^>]*>.*?</figure>",
        r"<table\b[^>]*>.*?</table>",
    )
    signatures: list[str] = []
    for pattern in visual_patterns:
        for match in re.finditer(pattern, body, re.I | re.S):
            plain = H.unescape(re.sub(r"<[^>]+>", " ", match.group(0)))
            norm = re.sub(r"\s+", "", plain).lower()
            if len(norm) >= 8:
                signatures.append(norm)
    if len(signatures) != len(set(signatures)):
        return True
    return False


def _ai_payload_invalid(ai_title: str, summary: str) -> bool:
    """모델이 제목/본문 대신 추론·코드 조각을 섞거나 같은 내용을 반복한 경우를 걸러낸다."""
    title = str(ai_title or "").strip()
    body = str(summary or "").strip()
    if not title or not body:
        return True
    if re.search(r"[<>`{}\n\r]", title) or len(title) > 80:
        return True
    if not re.search(r"[가-힣A-Za-z0-9]", title):
        return True
    combined = f"{title}\n{body}"
    if "```" in combined:
        return True
    if _AI_LEAK_RE.search(combined):
        return True
    if _summary_structure_invalid(body):
        return True
    # 본문은 실제 HTML 문단/블록으로 시작해야 하며, 설명 문장만 덩그러니 있으면 버린다.
    if not re.search(r"<(?:p|table|figure|diagram|stats|bars)\b", body, re.I):
        return True
    return False


def _generate_summary_with_fallback(
    title: str, text: str, timeout: float
) -> tuple[str, str, str]:
    prompt = _build_summary_prompt(title, text)
    failures: list[str] = []
    for provider, model_id in _summary_models():
        try:
            raw = _call_opencode_generate(prompt, provider, model_id, timeout)
            ai_title, summary = _parse_ai_summary_payload(raw, title)
            if summary and not _ai_payload_invalid(ai_title, summary):
                return ai_title, summary, f"{provider}/{model_id}"
            failures.append(f"{provider}/{model_id}: 비정상 AI 출력")
        except Exception as exc:
            failures.append(f"{provider}/{model_id}: {str(exc)[:180]}")
    raise RuntimeError(" | ".join(failures)[:600] or "사용 가능한 무료 요약 모델 없음")


_HIGHLIGHT_STOPWORDS = {
    "그리고", "하지만", "그러나", "또는", "때문", "관련", "대한", "오늘", "내일",
    "이번", "지난", "현재", "정부", "국민", "기자", "사진", "영상", "뉴스",
    "기사", "내용", "발표", "결정", "상황", "가능", "예정", "최근", "모두",
    "다시", "이후", "앞서", "대해", "위해", "통해", "에서", "으로", "라고",
    "있어요", "있습니다", "했습니다", "합니다", "했어요", "입니다", "이에요",
    "예요", "경우", "생각", "설명", "지적", "강조", "밝혔", "전했", "덧붙였",
    "가능성", "문제", "사실", "의미", "부분", "정도", "때문에", "그런데",
    "결국", "특히", "또한", "한편", "이런", "그런", "어떤", "모든", "많은",
}

_HIGHLIGHT_WEAK_TERMS = {
    "매출", "실적", "발표", "회사", "기업", "시장", "주가", "순이익", "영업이익",
    "사건", "내용", "기사", "문제", "상황", "사람", "오늘", "내일", "최근",
    "정부", "국민", "대통령", "관련", "결국", "논란", "충격", "속보", "단독",
    "종합", "반대", "찬성", "증가", "감소", "상승", "하락", "결정", "예정",
    "기대", "전망", "평가", "의미", "중요", "핵심", "사실", "부분", "정도",
    "가능성", "주장", "입장", "발언", "행동", "변화", "영향", "결과",
    "선수", "경기", "사진", "모습", "이야기", "장면", "기자", "오늘",
}

_EASY_HIGHLIGHT_SPAN_RE = re.compile(r"<span\b[^>]*>(.*?)</span>", re.I | re.S)


def _highlight_terms(keyword: str, title: str) -> list[str]:
    source = f"{keyword or ''} {title or ''}"
    tokens = re.findall(r"[가-힣A-Za-z0-9]{2,}", source)
    terms: list[str] = []
    seen: set[str] = set()
    for raw_token in tokens:
        token = _strip_korean_particle(raw_token)
        if len(token) < 2 or re.search(r"\d", token):
            continue
        low = token.lower()
        if low in _HIGHLIGHT_STOPWORDS or low in _HIGHLIGHT_WEAK_TERMS or low in _KEY_STOPWORDS:
            continue
        if low in seen:
            continue
        seen.add(low)
        terms.append(token)
    # 너무 긴 문장형 제목 토큰은 제외하고 핵심어 위주로 사용
    terms = [term for term in terms if len(term) <= 14]
    terms.sort(key=len, reverse=True)
    return terms[:8]


def _emphasis_terms(keyword: str, title: str) -> list[str]:
    """굵게 강조할 핵심 단어와 중요한 숫자 후보."""
    source = f"{keyword or ''} {title or ''}"
    numeric = re.findall(
        r"\d[\d,.]*(?:%|％|억|조|만|천|명|원|달러|년|개|곳|표|위|배)?",
        source,
    )
    terms: list[str] = []
    seen: set[str] = set()
    for token in numeric:
        token = token.strip(" .,")
        if len(token) < 2 or token.lower() in seen:
            continue
        if re.fullmatch(r"\d", token):
            continue
        seen.add(token.lower())
        terms.append(token)
    for token in _highlight_terms(keyword, title):
        if token.lower() in seen:
            continue
        seen.add(token.lower())
        terms.append(token)
    return terms[:10]


def _has_easy_highlight(html: str) -> bool:
    return bool(re.search(r"<span\b[^>]*background[^>]*>", str(html or ""), re.I))


_SPAN_EDGE_WORD_RE = re.compile(r"[가-힣A-Za-z0-9%]")
_SPAN_WORD_EXPAND_RE = re.compile(r"<span\b([^>]*)>(.*?)</span>", re.I | re.S)
_SPAN_MERGE_RE = re.compile(
    r"(<span\b[^>]*>)(.*?)</span>"
    r"((?:\s*(?:과|와|및|오전|오후|·|,|~|-|–|—))?\s*)"
    r"\1(.*?)</span>",
    re.I | re.S,
)


def _expand_spans_to_words_and_merge(paragraph: str) -> str:
    """강조/하이라이트가 단어 중간에서 잘리지 않도록 어절 전체로 확장하고 인접 구를 병합한다."""
    value = str(paragraph or "")
    matches = list(_SPAN_WORD_EXPAND_RE.finditer(value))
    if not matches:
        return value
    output: list[str] = []
    cursor = 0
    for match in matches:
        if match.start() < cursor:
            continue
        attrs = match.group(1)
        inner = match.group(2)
        is_highlight = "background" in attrs.lower() or "color" in attrs.lower()
        open_tag = _HIGHLIGHT_SPAN_OPEN if is_highlight else _BOLD_SPAN_OPEN
        start = match.start()
        end = match.end()
        while start > 0 and _SPAN_EDGE_WORD_RE.match(value[start - 1]):
            start -= 1
        while end < len(value) and _SPAN_EDGE_WORD_RE.match(value[end]):
            end += 1
        prefix = value[start : match.start()]
        suffix = value[match.end() : end]
        inner_new = prefix + inner + suffix
        if is_highlight:
            plain_new = clean(re.sub(r"<[^>]+>", " ", inner_new))
            if len(plain_new.split()) <= 1:
                # 한 단어짜리 강조는 하이라이트가 아니라 굵은 강조로 처리한다.
                open_tag = _BOLD_SPAN_OPEN
        output.append(value[cursor:start])
        output.append(f"{open_tag}{inner_new}</span>")
        cursor = end
    output.append(value[cursor:])
    merged = "".join(output)

    for _ in range(4):
        updated = _SPAN_MERGE_RE.sub(
            lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}{m.group(4)}</span>",
            merged,
        )
        if updated == merged:
            break
        merged = updated
    return merged


_EASY_TABLE_TAGS = {"table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption"}
_EASY_TABLE_TAG_RE = re.compile(r"^<\s*(/?)\s*([a-zA-Z0-9]+)")


_GENERIC_VISUAL_TITLES = {
    "핵심숫자",
    "핵심수치",
    "핵심내용",
    "핵심정리",
    "핵심정보",
    "주요수치",
    "주요숫자",
    "주요내용",
    "주요현황",
    "사건흐름",
    "사건전개",
    "사건경과",
    "사건정리",
    "사건진행",
    "주요시점",
    "주요일정",
    "투표결과",
    "비교",
    "결과",
    "현황",
    "정리",
    "도식",
    "표",
    "내용",
    "핵심",
    "요약",
    "타임라인",
    "흐름",
    "통계",
}
_GENERIC_VISUAL_TITLE_RE = re.compile(
    r"^(?:핵심|주요|사건|전체|간단)?"
    r"(?:숫자|수치|내용|정보|정리|요약|현황|흐름|전개|경과|진행|시점|일정|비교|결과|타임라인|통계)"
    r"(?:정리|요약)?$"
)
_GENERIC_DIAGRAM_LABELS = {
    "원인",
    "과정",
    "결과",
    "변화",
    "시작",
    "끝",
    "사건",
    "단계",
    "문제",
    "해결",
    "효과",
    "내용",
    "핵심",
    "전",
    "후",
}


def _is_generic_visual_title(title: str) -> bool:
    value = clean(title).strip(" .,'\"·:;-")
    if not value:
        return True
    key = re.sub(r"\s+", "", value).lower()
    return key in _GENERIC_VISUAL_TITLES or bool(
        _GENERIC_VISUAL_TITLE_RE.match(key)
    )


def _join_visual_labels(labels: list[str], suffix: str) -> str:
    cleaned: list[str] = []
    seen: set[str] = set()
    for label in labels:
        value = clean(label).strip(" .,·")
        if not value:
            continue
        key = re.sub(r"\s+", "", value).lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(value)
    if not cleaned:
        return ""
    text = " · ".join(cleaned[:3])
    if len(cleaned) > 3:
        text += " 등"
    return f"{text} {suffix}".strip()[:60]


def _visual_title_or_fallback(title: str, fallback: str) -> str:
    value = clean(title)[:60].strip()
    if value and not _is_generic_visual_title(value):
        return value
    fallback_value = clean(fallback)[:60].strip()
    return fallback_value or value


def _fallback_diagram_title(
    diagram_type: str, steps: list[tuple[str, str]]
) -> str:
    labels = [label for label, _ in steps if label]
    good_labels = [
        label
        for label in labels
        if re.sub(r"\s+", "", label).lower() not in _GENERIC_DIAGRAM_LABELS
    ]
    if diagram_type == "compare":
        picked = good_labels[:2] or labels[:2]
        if picked:
            return f"{' · '.join(picked)} 비교"[:60]
        return "양쪽 내용 비교"
    if diagram_type == "timeline":
        if len(labels) >= 2:
            return f"{labels[0]}부터 {labels[-1]}까지"[:60]
        if good_labels:
            return f"{good_labels[0]} 중심 시간순 정리"[:60]
        first_text = clean(steps[0][1])[:22] if steps else ""
        return f"{first_text} 등 시간순 정리"[:60] if first_text else "시간순 정리"
    picked = good_labels[:3] or labels[:3]
    if picked:
        return f"{' → '.join(picked)} 흐름"[:60]
    first_text = clean(steps[0][1])[:22] if steps else ""
    return f"{first_text} 등 흐름"[:60] if first_text else "원인과 결과 흐름"


def _fallback_stats_title(labels: list[str]) -> str:
    return _join_visual_labels(labels, "주요 수치") or "주요 수치"


def _fallback_bars_title(labels: list[str]) -> str:
    return _join_visual_labels(labels, "비교") or "항목별 비교"


def _fallback_table_caption(headers: list[str]) -> str:
    skip = {"항목", "내용", "구분", "번호", "명칭"}
    meaningful = [header for header in headers if clean(header) not in skip]
    return _join_visual_labels(meaningful, "정리") or "항목별 내용 정리"


def _diagram_attr(name: str, text: str) -> str:
    match = re.search(
        rf"{name}\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s>]+))",
        str(text or ""),
        re.I,
    )
    if not match:
        return ""
    value = match.group(1) or match.group(2) or match.group(3) or ""
    return H.unescape(value).strip()


def _build_diagram_html(attrs: str, inner: str) -> str:
    """모델이 쓴 <diagram>/<step> 블록을 안전한 도식 HTML로 변환한다."""
    diagram_type = _diagram_attr("type", attrs).lower()
    if diagram_type not in ("flow", "compare", "timeline"):
        diagram_type = "flow"
    raw_title = clean(_diagram_attr("title", attrs))[:60]
    steps: list[tuple[str, str]] = []
    for step_match in re.finditer(
        r"<step\b([^>]*)>(.*?)</step>", str(inner or ""), re.I | re.S
    ):
        label = clean(_diagram_attr("label", step_match.group(1)))[:36]
        text = clean(re.sub(r"<[^>]+>", " ", step_match.group(2)))[:140]
        if not text:
            continue
        steps.append((label, text))
        if len(steps) >= 5:
            break
    if len(steps) < 2:
        return ""
    if diagram_type == "compare" and len(steps) > 2:
        steps = steps[:2]
    title = _visual_title_or_fallback(
        raw_title, _fallback_diagram_title(diagram_type, steps)
    )
    title_html = (
        f'<figcaption class="diagram-title">{H.escape(title)}</figcaption>'
        if title
        else ""
    )
    step_parts: list[str] = []
    for label, text in steps:
        label_html = (
            f'<span class="diagram-step-label">{H.escape(label)}</span>'
            if label
            else ""
        )
        step_parts.append(
            '<div class="diagram-step">'
            + label_html
            + f'<span class="diagram-step-text">{H.escape(text)}</span>'
            + "</div>"
        )
    return (
        f'<figure class="news-diagram diagram-{diagram_type}">'
        + title_html
        + '<div class="diagram-steps">'
        + "".join(step_parts)
        + "</div></figure>"
    )


def _parse_first_number(raw: str) -> float | None:
    text = re.sub(r"[,\s]", "", str(raw or ""))
    match = re.search(r"-?\d+(?:\.\d+)?", text)
    if not match:
        return None
    try:
        return float(match.group(0))
    except ValueError:
        return None


def _build_stats_html(attrs: str, inner: str) -> str:
    """<stats>/<stat> 블록을 핵심 숫자 카드 HTML로 변환한다."""
    raw_title = clean(_diagram_attr("title", attrs))[:60]
    stats: list[tuple[str, str]] = []
    for stat_match in re.finditer(
        r"<stat\b([^>]*)>(.*?)</stat>", str(inner or ""), re.I | re.S
    ):
        label = clean(_diagram_attr("label", stat_match.group(1)))[:48]
        value = clean(re.sub(r"<[^>]+>", " ", stat_match.group(2)))[:32]
        if not value:
            continue
        stats.append((value, label))
        if len(stats) >= 4:
            break
    if len(stats) < 2:
        return ""
    title = _visual_title_or_fallback(
        raw_title, _fallback_stats_title([label for _, label in stats])
    )
    title_html = (
        f'<figcaption class="diagram-title">{H.escape(title)}</figcaption>'
        if title
        else ""
    )
    cards = "".join(
        '<div class="stat-card">'
        f'<div class="stat-value">{H.escape(value)}</div>'
        + (f'<div class="stat-label">{H.escape(label)}</div>' if label else "")
        + "</div>"
        for value, label in stats
    )
    return (
        f'<figure class="news-stats">{title_html}'
        f'<div class="stats-grid">{cards}</div></figure>'
    )


def _build_bars_html(attrs: str, inner: str) -> str:
    """<bars>/<bar> 블록을 가로 막대 비교 HTML로 변환한다."""
    raw_title = clean(_diagram_attr("title", attrs))[:60]
    bars: list[tuple[str, float, str]] = []
    for bar_match in re.finditer(
        r"<bar\b([^>]*)>(.*?)</bar>", str(inner or ""), re.I | re.S
    ):
        bar_attrs = bar_match.group(1)
        label = clean(_diagram_attr("label", bar_attrs))[:48]
        raw_value = _diagram_attr("value", bar_attrs)
        display = clean(re.sub(r"<[^>]+>", " ", bar_match.group(2)))[:28]
        number = _parse_first_number(raw_value if raw_value else display)
        if number is None or number < 0 or not label:
            continue
        if not display:
            display = raw_value or f"{number:g}"
        bars.append((label, number, display))
        if len(bars) >= 5:
            break
    if len(bars) < 2:
        return ""
    max_value = max(value for _, value, _ in bars)
    if max_value <= 0:
        return ""
    title = _visual_title_or_fallback(
        raw_title, _fallback_bars_title([label for label, _, _ in bars])
    )
    title_html = (
        f'<figcaption class="diagram-title">{H.escape(title)}</figcaption>'
        if title
        else ""
    )
    rows: list[str] = []
    for label, value, display in bars:
        width = 0.0 if value <= 0 else max(0.0, min(100.0, (value / max_value) * 100.0))
        rows.append(
            '<div class="bar-row">'
            '<div class="bar-head">'
            f'<span class="bar-label">{H.escape(label)}</span>'
            f'<span class="bar-value">{H.escape(display)}</span>'
            "</div>"
            '<div class="bar-track">'
            f'<div class="bar-fill" style="width:{width:.1f}%;"></div>'
            "</div>"
            "</div>"
        )
    return (
        f'<figure class="news-bars">{title_html}'
        f'<div class="bars-list">{"".join(rows)}</div></figure>'
    )


def _normalize_easy_table(raw: str) -> str:
    """표 HTML에서 허용된 표 태그만 남기고, 표 제목(<caption>)을 항상 맨 위에 보장한다."""
    source = str(raw or "")
    raw_caption = ""
    caption_match = re.search(
        r"<caption\b[^>]*>(.*?)</caption>", source, re.I | re.S
    )
    if caption_match:
        raw_caption = clean(caption_match.group(1))[:60].strip()
    source = re.sub(
        r"<caption\b[^>]*>.*?</caption>", "", source, flags=re.I | re.S
    )
    tokens = re.split(r"(<[^>]+>)", source)
    out: list[str] = []
    for token in tokens:
        if not token:
            continue
        if not token.startswith("<"):
            out.append(re.sub(r"\s+", " ", token))
            continue
        lower = token.strip().lower()
        if lower.startswith("<br"):
            out.append(" ")
            continue
        match = _EASY_TABLE_TAG_RE.match(lower)
        if not match:
            continue
        closing, tag = bool(match.group(1)), match.group(2)
        if tag == "caption":
            continue
        if tag in _EASY_TABLE_TAGS:
            out.append(f"</{tag}>" if closing else f"<{tag}>")
    html = "".join(out)
    html = re.sub(r">\s+<", "><", html)
    if not re.search(r"<tr\b", html, re.I) or not re.search(r"<t[dh]\b", html, re.I):
        return ""
    headers = [
        clean(item)
        for item in re.findall(r"<th\b[^>]*>(.*?)</th>", html, re.I | re.S)
    ]
    caption = raw_caption if not _is_generic_visual_title(raw_caption) else ""
    if not caption:
        caption = _fallback_table_caption(headers)
    caption = clean(caption)[:60].strip()
    caption_html = f"<caption>{H.escape(caption)}</caption>" if caption else ""
    return re.sub(r"^<table>", f"<table>{caption_html}", html, count=1, flags=re.I)


def _normalize_article_markup(value: str) -> str:
    """모델 출력 HTML에서 <p>, 하이라이트 <span>, 굵게 강조 <span>만 남긴다."""
    tokens = re.split(r"(<[^>]+>)", str(value or ""))
    out: list[str] = []
    stack: list[str] = []
    for token in tokens:
        if not token:
            continue
        if not token.startswith("<"):
            out.append(token)
            continue
        lower = token.strip().lower()
        if lower.startswith("</p"):
            out.append("</p>")
        elif re.match(r"<p(?:\s[^>]*)?>", lower):
            out.append("<p>")
        elif lower.startswith("<br"):
            out.append("\n")
        elif re.match(r"<\s*/?\s*(?:table|thead|tbody|tfoot|tr|th|td|caption)(?:\s|>|/)", lower):
            table_match = _EASY_TABLE_TAG_RE.match(lower)
            if table_match:
                closing, tag = bool(table_match.group(1)), table_match.group(2)
                out.append(f"</{tag}>" if closing else f"<{tag}>")
        elif (
            lower.startswith("</span")
            or lower.startswith("</mark")
            or lower.startswith("</strong")
            or re.match(r"</b\s*>", lower)
        ):
            if stack:
                stack.pop()
                if not stack:
                    out.append("</span>")
        elif (
            lower.startswith("<span")
            or lower.startswith("<mark")
            or re.match(r"<strong(?:\s|>|$)", lower)
            or re.match(r"<b(?:\s|>|$)", lower)
        ):
            if lower.startswith("<mark") or "background" in lower or "color" in lower:
                kind = "highlight"
            else:
                kind = "bold"
            if not stack:
                out.append(
                    _HIGHLIGHT_SPAN_OPEN if kind == "highlight" else _BOLD_SPAN_OPEN
                )
            stack.append(kind)
        # 그 외 태그는 태그만 제거하고 안의 글자는 유지한다.
    if stack:
        out.append("</span>")
    return "".join(out)

def _plain_text_len(html: str) -> int:
    return len(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", str(html or ""))).strip())


def _split_html_sentences(html: str) -> list[str]:
    """강조 <span> 안쪽에서는 자르지 않고 문장 단위로 나눈다."""
    tokens = re.split(r"(<[^>]+>)", str(html or ""))
    sentences: list[str] = []
    buf: list[str] = []
    span_depth = 0
    for token in tokens:
        if not token:
            continue
        if token.startswith("<"):
            buf.append(token)
            lower = token.strip().lower()
            if lower.startswith("<span") or lower.startswith("<mark"):
                span_depth += 1
            elif lower.startswith("</span") or lower.startswith("</mark"):
                span_depth = max(0, span_depth - 1)
            continue
        quote: str | None = None
        for index, char in enumerate(token):
            buf.append(char)
            if char in "\"'“”‘’":
                if quote == char:
                    quote = None
                elif quote is None:
                    quote = char
                continue
            if (
                char in ".!?"
                and quote is None
                and span_depth == 0
                and (index + 1 >= len(token) or token[index + 1].isspace())
            ):
                sentence = "".join(buf).strip()
                if sentence:
                    sentences.append(sentence)
                buf = []
    leftover = "".join(buf).strip()
    if leftover:
        sentences.append(leftover)
    return sentences


def _clean_paragraph_html(html: str) -> str:
    value = re.sub(r"[ \t\r\n]+", " ", str(html or "")).strip()
    # 빈 강조 태그 제거
    value = re.sub(r"<span[^>]*>\s*</span>", "", value, flags=re.I)
    value = re.sub(r"\s+([,.!?])", r"\1", value)
    value = re.sub(r"(<p>|</p>)\s+", r"\1", value)
    return value.strip()


def _split_block_to_short_paragraphs(block: str) -> list[str]:
    value = _clean_paragraph_html(block)
    if not value or _plain_text_len(value) == 0:
        return []
    sentences = _split_html_sentences(value)
    if not sentences:
        return [value]
    intro_sentence = ""
    first_plain = re.sub(r"<[^>]+>", "", sentences[0]).strip()
    if re.match(r"^(?:이|이번)\s*기사는", first_plain):
        intro_sentence = sentences[0]
        sentences = sentences[1:]
    if not sentences:
        return [intro_sentence] if intro_sentence else [value]
    if not intro_sentence and len(sentences) <= 3 and _plain_text_len(value) <= 430:
        return [value]
    groups: list[str] = [intro_sentence] if intro_sentence else []
    for index in range(0, len(sentences), 2):
        group = " ".join(sentences[index : index + 2]).strip()
        if group:
            groups.append(_clean_paragraph_html(group))
    return [group for group in groups if _plain_text_len(group) > 0]


def _format_text_blocks(raw: str) -> list[str]:
    """표/도식이 아닌 일반 본문 조각을 문단과 표 HTML로 정리한다."""
    value = _normalize_article_markup(raw)
    if not value.strip():
        return []
    table_re = re.compile(r"(<table>.*?</table>)", re.I | re.S)
    parts: list[str] = []
    for part in table_re.split(value):
        if not part.strip():
            continue
        if part.lstrip().lower().startswith("<table"):
            table_html = _normalize_easy_table(part)
            if table_html:
                parts.append(table_html)
            continue
        text = re.sub(r"\s*</p>\s*<p>\s*", "\n\n", part, flags=re.I)
        text = text.replace("<p>", "\n\n").replace("</p>", "\n\n")
        raw_blocks = [block for block in re.split(r"\n+", text) if block.strip()]
        for block in raw_blocks:
            for paragraph in _split_block_to_short_paragraphs(block):
                parts.append(f"<p>{paragraph}</p>")
    return parts


def _reorder_visual_parts(parts: list[str]) -> list[str]:
    """소개 문단을 맨 앞에 두고 표·도식·통계·막대 시각화를 그 바로 뒤로 모은다."""
    intro = ""
    visuals: list[str] = []
    body: list[str] = []
    for part in parts:
        stripped = part.lstrip()
        if (
            not intro
            and stripped.lower().startswith("<p>")
            and re.match(r"<p>\s*(?:이|이번)\s*기사는", stripped, re.I)
        ):
            intro = part
        elif stripped.lower().startswith("<table") or re.match(
            r"<figure\b", stripped, re.I
        ):
            visuals.append(part)
        else:
            body.append(part)
    ordered: list[str] = []
    if intro:
        ordered.append(intro)
    ordered.extend(visuals)
    ordered.extend(body)
    return ordered


def _format_summary_paragraphs(summary: str) -> str:
    """쉬운 기사 본문을 짧은 <p> 문단, <table> 표, 도식 HTML로 정리한다."""
    raw = str(summary or "")
    if not raw.strip():
        return ""
    block_re = re.compile(
        r"(<diagram\b[^>]*>.*?</diagram>|<stats\b[^>]*>.*?</stats>|<bars\b[^>]*>.*?</bars>)",
        re.I | re.S,
    )
    pieces: list[tuple[str, str]] = []
    pos = 0
    for match in block_re.finditer(raw):
        if match.start() > pos:
            pieces.append(("text", raw[pos : match.start()]))
        pieces.append(("block", match.group(1)))
        pos = match.end()
    if pos < len(raw):
        pieces.append(("text", raw[pos:]))
    if not pieces:
        pieces.append(("text", raw))

    parts: list[str] = []
    for kind, content in pieces:
        if kind == "block":
            figure_html = ""
            dm = re.match(
                r"<diagram\b([^>]*)>(.*?)</diagram>", content, re.I | re.S
            )
            if dm:
                figure_html = _build_diagram_html(dm.group(1), dm.group(2))
            else:
                sm = re.match(
                    r"<stats\b([^>]*)>(.*?)</stats>", content, re.I | re.S
                )
                if sm:
                    figure_html = _build_stats_html(sm.group(1), sm.group(2))
                else:
                    bm = re.match(
                        r"<bars\b([^>]*)>(.*?)</bars>", content, re.I | re.S
                    )
                    if bm:
                        figure_html = _build_bars_html(bm.group(1), bm.group(2))
            if figure_html:
                parts.append(figure_html)
            continue
        parts.extend(_format_text_blocks(content))
    return "\n\n".join(_reorder_visual_parts(parts))

def _ensure_intro_paragraph(summary_html: str, title: str, keyword: str) -> str:
    """첫 문단에 '이 기사는 ...에 대한 내용이에요.' 소개 문장을 보장한다."""
    value = str(summary_html or "").strip()
    paragraphs = re.findall(r"<p>(.*?)</p>", value, re.S | re.I)
    if paragraphs:
        first_plain = re.sub(r"<[^>]+>", "", paragraphs[0]).strip()
        if re.match(r"^(?:이|이번)\s*기사는", first_plain):
            return value
    topic = clean(keyword) or derive_short_keyword(clean(title), 24)
    topic = re.sub(r"[\"']", "", topic).strip(" .,·-")
    if topic:
        intro = f"이 기사는 {topic}에 대한 내용이에요."
    else:
        intro = "이 기사는 오늘의 주요 소식을 알려주는 내용이에요."
    if not value:
        return f"<p>{intro}</p>"
    return f"<p>{intro}</p>\n\n{value}"


def _add_inline_span_to_paragraph(
    paragraph: str,
    terms: list[str],
    used_terms: set[str],
    span_open: str,
    max_marks: int = 1,
    skip_marker: str | None = None,
) -> tuple[str, int]:
    if max_marks <= 0:
        return paragraph, 0
    if skip_marker and skip_marker in paragraph:
        return paragraph, 0
    remaining_terms = [term for term in terms if term not in used_terms]
    if not remaining_terms:
        return paragraph, 0
    segments = re.split(r"(<[^>]+>)", paragraph)
    inside = [False] * len(segments)
    state = False
    for index, segment in enumerate(segments):
        if index % 2 == 1:
            lower = segment.strip().lower()
            if (
                lower.startswith("<span")
                or lower.startswith("<mark")
                or lower.startswith("<strong")
                or re.match(r"<b(?:\s|>|$)", lower)
            ):
                if not lower.endswith("/>"):
                    state = True
            elif (
                lower.startswith("</span")
                or lower.startswith("</mark")
                or lower.startswith("</strong")
                or re.match(r"</b\s*>", lower)
            ):
                state = False
        else:
            inside[index] = state

    added = 0
    for index, segment in enumerate(segments):
        if added >= max_marks:
            break
        if index % 2 == 1 or inside[index] or not segment.strip():
            continue
        candidates: list[tuple[int, int, str, int, int]] = []
        for term in remaining_terms:
            if term in {item[2] for item in candidates}:
                continue
            chars = [re.escape(ch) for ch in term if not ch.isspace()]
            if not chars:
                continue
            pattern = re.compile(
                r"(?<![가-힣A-Za-z0-9])" + r"\s*".join(chars), re.I
            )
            for match in pattern.finditer(segment):
                matched = match.group(0).strip()
                if len(matched) < 2:
                    continue
                candidates.append(
                    (
                        match.start(),
                        -(match.end() - match.start()),
                        term,
                        match.start(),
                        match.end(),
                    )
                )
                break
        if not candidates:
            continue
        selected: list[tuple[int, int, str]] = []
        occupied: list[tuple[int, int]] = []
        for _start, _neg_len, term, seg_start, seg_end in sorted(candidates):
            if term in {item[2] for item in selected}:
                continue
            if any(not (seg_end <= a or seg_start >= b) for a, b in occupied):
                continue
            selected.append((seg_start, seg_end, term))
            occupied.append((seg_start, seg_end))
            if len(selected) >= max_marks - added:
                break
        if not selected:
            continue
        selected.sort(key=lambda item: item[0])
        parts: list[str] = []
        last = 0
        for seg_start, seg_end, term in selected:
            while seg_start > 0 and _SPAN_EDGE_WORD_RE.match(segment[seg_start - 1]):
                seg_start -= 1
            while seg_end < len(segment) and _SPAN_EDGE_WORD_RE.match(segment[seg_end]):
                seg_end += 1
            parts.append(segment[last:seg_start])
            parts.append(f"{span_open}{segment[seg_start:seg_end]}</span>")
            last = seg_end
            used_terms.add(term)
            added += 1
        parts.append(segment[last:])
        segments[index] = "".join(parts)
    return "".join(segments), added


def _is_weak_single_word(words: list[str]) -> bool:
    if len(words) != 1:
        return False
    word = words[0]
    base = _strip_korean_particle(word)
    return (
        word.lower() in _HIGHLIGHT_WEAK_TERMS
        or base.lower() in _HIGHLIGHT_WEAK_TERMS
        or word.lower() in _HIGHLIGHT_STOPWORDS
        or base.lower() in _HIGHLIGHT_STOPWORDS
    )


def _is_valid_highlight_text(inner_html: str) -> bool:
    plain = clean(re.sub(r"<[^>]+>", " ", inner_html))
    if len(plain) < 2:
        return False
    if re.fullmatch(r"[\d\s.,%↑↓+\-~()]+", plain):
        return False
    if len(plain) <= 3 and re.search(r"\d", plain):
        return False
    return not _is_weak_single_word(plain.split())


def _is_valid_emphasis_text(inner_html: str) -> bool:
    """굵게 강조할 단어/숫자 검증. 중요한 숫자는 허용한다."""
    plain = clean(re.sub(r"<[^>]+>", " ", inner_html))
    if len(plain) < 2:
        return False
    if not re.search(r"[가-힣A-Za-z]", plain):
        # 숫자와 기호만 있는 경우: 의미 있는 자릿수/비율이면 허용 (7% 같은 한 자리는 제외)
        if not re.fullmatch(r"\d[\d,.]*(?:%|％)?", plain):
            return False
        return len(re.sub(r"[^\d]", "", plain)) >= 2
    if re.fullmatch(r"[\d\s.,%↑↓+\-~()]+", plain):
        return False
    return not _is_weak_single_word(plain.split())


_EASY_INLINE_SPAN_RE = re.compile(r"<span\b([^>]*)>(.*?)</span>", re.I | re.S)


def _clean_inline_spans(
    paragraph: str,
    seen_highlights: set[str],
    seen_bold: set[str],
) -> tuple[str, int, int]:
    """하이라이트와 굵은 강조를 구분해 정리한다. 갯수 제한은 없다."""
    hl_kept = 0
    bold_kept = 0

    def replace(match: re.Match[str]) -> str:
        nonlocal hl_kept, bold_kept
        attrs = match.group(1)
        inner = match.group(2)
        plain_inner = re.sub(r"<[^>]+>", "", inner)
        plain = clean(re.sub(r"<[^>]+>", " ", inner))
        key = re.sub(r"\s+", " ", plain).strip().lower()
        is_highlight = (
            "background" in attrs.lower() or "color" in attrs.lower()
        )
        if is_highlight:
            if not _is_valid_highlight_text(inner) or key in seen_highlights:
                return plain_inner
            seen_highlights.add(key)
            hl_kept += 1
            return f"{_HIGHLIGHT_SPAN_OPEN}{plain_inner}</span>"
        if not _is_valid_emphasis_text(inner) or key in seen_bold:
            return plain_inner
        seen_bold.add(key)
        bold_kept += 1
        return f"{_BOLD_SPAN_OPEN}{plain_inner}</span>"

    return _EASY_INLINE_SPAN_RE.sub(replace, paragraph), hl_kept, bold_kept


def _ensure_summary_highlights(summary: str, keyword: str, title: str) -> str:
    """핵심 문구 하이라이트와 중요 단어 굵은 강조를 각각 유지·정리한다. 표는 그대로 보존한다."""
    value = str(summary or "")
    if not value:
        return value
    token_re = re.compile(
        r"(<table>.*?</table>|<figure class=\"news-(?:diagram|stats|bars)[^>]*>.*?</figure>|<p>.*?</p>)",
        re.I | re.S,
    )
    blocks: list[tuple[str, str]] = []
    pos = 0
    for match in token_re.finditer(value):
        if match.start() > pos:
            stray = value[pos : match.start()]
            if stray.strip():
                blocks.append(("p", stray.strip()))
        token = match.group(1)
        if token.lstrip().lower().startswith("<table"):
            table_html = _normalize_easy_table(token)
            if table_html:
                blocks.append(("table", table_html))
        elif token.lstrip().lower().startswith("<figure"):
            blocks.append(("figure", token.strip()))
        else:
            inner_match = re.match(r"<p>(.*?)</p>", token, re.S | re.I)
            if inner_match:
                blocks.append(("p", inner_match.group(1)))
        pos = match.end()
    if pos < len(value):
        stray = value[pos:]
        if stray.strip():
            blocks.append(("p", stray.strip()))
    if not blocks:
        blocks = [
            ("p", paragraph.strip())
            for paragraph in re.split(r"\n+", value)
            if paragraph.strip()
        ]

    seen_highlights: set[str] = set()
    seen_bold: set[str] = set()
    result: list[tuple[str, str]] = []
    intro_indices: set[int] = set()
    highlight_total = 0
    bold_total = 0
    for idx, (kind, content) in enumerate(blocks):
        if kind != "p":
            result.append((kind, content))
            continue
        plain_paragraph = re.sub(r"<[^>]+>", "", content).strip()
        if idx == 0 and re.match(r"^(?:이|이번)\s*기사는", plain_paragraph):
            intro_indices.add(idx)
            result.append(("p", plain_paragraph))
            continue
        content = _expand_spans_to_words_and_merge(content)
        cleaned, hl_kept, bold_kept = _clean_inline_spans(
            content, seen_highlights, seen_bold
        )
        highlight_total += hl_kept
        bold_total += bold_kept
        result.append(("p", cleaned))

    terms = _highlight_terms(keyword, title)

    def body_terms() -> list[str]:
        counts: dict[str, int] = {}
        for idx, (kind, inner) in enumerate(result):
            if kind != "p" or idx in intro_indices:
                continue
            plain = clean(re.sub(r"<[^>]+>", " ", inner))
            for raw_token in re.findall(r"[가-힣A-Za-z]{2,}", plain):
                token = _strip_korean_particle(raw_token)
                low = token.lower()
                if (
                    len(token) < 2
                    or low in _HIGHLIGHT_STOPWORDS
                    or low in _HIGHLIGHT_WEAK_TERMS
                    or low in _KEY_STOPWORDS
                    or re.search(
                        r"(?:이에요|예요|해요|했어요|였어요|었어요|았어요|입니다|합니다|는다|었다|았다|한다|된다)$",
                        token,
                    )
                ):
                    continue
                counts[token] = counts.get(token, 0) + 1
        ordered = sorted(
            counts, key=lambda token: (-len(token), -counts[token], token)
        )
        return ordered[:8]

    def add_fallback(span_open: str, fallback_terms: list[str]) -> int:
        nonlocal result
        used_terms: set[str] = set()
        next_result: list[tuple[str, str]] = []
        added_total = 0
        for idx, (kind, inner) in enumerate(result):
            if kind != "p":
                next_result.append((kind, inner))
                continue
            if idx in intro_indices:
                next_result.append((kind, inner))
                continue
            updated, added = _add_inline_span_to_paragraph(
                inner, fallback_terms, used_terms, span_open, max_marks=1
            )
            added_total += added
            next_result.append(("p", updated))
        result = next_result
        return added_total

    def add_sentence_highlight() -> int:
        nonlocal result
        term_keys = [term.lower() for term in terms if len(term) >= 2]
        candidates: list[tuple[int, int, int, str, str]] = []
        plain_candidates: list[tuple[int, int, str, str]] = []
        for idx, (kind, inner) in enumerate(result):
            if kind != "p" or idx in intro_indices:
                continue
            has_span = "<span" in inner
            for sentence in re.split(r"(?<=[.!?])\s+", inner):
                plain = clean(re.sub(r"<[^>]+>", " ", sentence))
                words = plain.split()
                if len(words) < 3 or len(words) > 32 or len(plain) > 140:
                    continue
                if not has_span:
                    score = sum(1 for term in term_keys if term in plain.lower())
                    if score > 0:
                        candidates.append((score, -len(plain), idx, sentence, inner))
                    plain_candidates.append((0, -len(plain), idx, sentence, inner))
        chosen = None
        if candidates:
            chosen = max(candidates, key=lambda item: (item[0], item[1]))
        elif plain_candidates:
            chosen = max(plain_candidates, key=lambda item: item[1])
        if chosen is None:
            return 0
        idx = chosen[2]
        sentence = chosen[3]
        inner = chosen[4]
        trailing = re.match(r"^(.*?)([.!?]+)$", sentence.strip(), re.S)
        if trailing:
            body, punct = trailing.group(1), trailing.group(2)
        else:
            body, punct = sentence.strip(), ""
        replacement = f"{_HIGHLIGHT_SPAN_OPEN}{body}</span>{punct}"
        updated_inner = inner.replace(sentence, replacement, 1)
        if updated_inner == inner:
            return 0
        result[idx] = ("p", updated_inner)
        return 1

    if highlight_total == 0:
        highlight_total += add_sentence_highlight()
        if highlight_total == 0:
            highlight_total += add_fallback(_HIGHLIGHT_SPAN_OPEN, terms)

    if bold_total == 0:
        bold_terms = _emphasis_terms(keyword, title)
        if bold_terms:
            bold_total += add_fallback(_BOLD_SPAN_OPEN, bold_terms)
        if bold_total == 0:
            bold_total += add_fallback(_BOLD_SPAN_OPEN, body_terms())

    return "\n\n".join(
        inner if kind != "p" else f"<p>{inner}</p>"
        for kind, inner in result
    )

MIN_SUMMARY_SOURCE_CHARS = 120
INVENTORY_CANDIDATE_BUFFER = 8
_NON_ORIGINAL_CONTENT_SOURCES = {
    "meta",
    "feed_summary",
    "summary",
    "snippet",
    "feed",
    "none",
}


def _has_original_content(obj: dict) -> bool:
    """실제 원문 기사 본문이 있는 항목인지 판별한다.

    피드 요약, 페이지 메타 설명, 너무 짧은 발췌만 있는 기사는 AI 원고를 작성하지 않는다.
    """
    if not isinstance(obj, dict):
        return False
    content = clean(str(obj.get("content") or ""))
    if len(content) < MIN_SUMMARY_SOURCE_CHARS:
        return False
    source = str(obj.get("contentSource") or "").strip().lower()
    if source in _NON_ORIGINAL_CONTENT_SOURCES:
        return False
    return True


def _has_valid_ai_summary(obj: dict) -> bool:
    """원문 본문이 있고 유효한 AI 제목/요약이 붙은 이슈인지 판별한다.

    본문 요약이 없거나 원문이 아닌 메타/피드 설명만 있는 기사는 이슈에서 제외한다.
    """
    if not isinstance(obj, dict):
        return False
    if not _has_original_content(obj):
        return False
    summary = str(obj.get("aiSummary") or "").strip()
    title = str(obj.get("aiTitle") or "").strip()
    if not summary or not title:
        return False
    return not _ai_payload_invalid(title, summary)


def _row_has_valid_summary(row: dict) -> bool:
    if not isinstance(row, dict):
        return False
    data = row.get("data") if isinstance(row.get("data"), dict) else {}
    return _has_valid_ai_summary(data)


def _clear_ai_summary_fields(obj: dict) -> None:
    for key in (
        "aiSummary",
        "aiTitle",
        "aiSummaryVersion",
        "aiSummaryModel",
        "aiSummaryAt",
    ):
        obj.pop(key, None)


def _apply_ai_summaries(
    targets: list[dict],
    budget: float | None = None,
    max_workers: int | None = None,
) -> dict:
    stats = {
        "items": 0,
        "unique": 0,
        "generated": 0,
        "cached": 0,
        "failed": 0,
        "errors": [],
    }
    if not _summary_enabled():
        stats["disabled"] = True
        return stats

    cache = _load_summary_cache()
    entries: list[tuple[str, str, dict]] = []
    valid_keys: set[str] = set()
    for obj in targets:
        if not isinstance(obj, dict):
            continue
        try:
            obj_version = int(obj.get("aiSummaryVersion") or 0)
        except (TypeError, ValueError):
            obj_version = 0
        existing_summary = str(obj.get("aiSummary") or "").strip()
        existing_title = str(obj.get("aiTitle") or "").strip()
        has_original = _has_original_content(obj)
        if (
            has_original
            and obj_version >= SUMMARY_CACHE_VERSION
            and existing_summary
            and existing_title
            and not _ai_payload_invalid(existing_title, existing_summary)
        ):
            stats["items"] += 1
            continue
        if not has_original:
            # 원문 본문이 없는 기사는 AI 제목/요약을 새로 작성하지 않는다.
            continue
        text = clean(str(obj.get("content") or ""))
        if not text:
            continue
        obj_title = str(obj.get("title") or obj.get("keyword") or "").strip()
        key = _summary_cache_key(text, obj_title)
        entries.append((key, text, obj))
        valid_keys.add(key)

    models = _summary_models()
    pending: dict[str, tuple[str, str]] = {}
    for key, text, obj in entries:
        entry = cache.get(key)
        usable = (
            isinstance(entry, dict)
            and entry.get("version") == SUMMARY_CACHE_VERSION
            and bool(str(entry.get("summary") or "").strip())
            and bool(str(entry.get("title") or "").strip())
            and not _ai_payload_invalid(
                str(entry.get("title") or ""), str(entry.get("summary") or "")
            )
        )
        if usable:
            continue
        if key not in pending:
            title = str(obj.get("title") or obj.get("keyword") or "").strip()
            pending[key] = (title, text)

    errors: list[str] = []
    generated_keys: set[str] = set()
    if pending and models:
        deadline = time.time() + max(1.0, float(budget if budget is not None else _summary_budget()))
        worker_count = max(
            1,
            min(8, int(max_workers if max_workers is not None else _summary_workers()), len(pending)),
        )
        timeout = _summary_timeout()
        executor = ThreadPoolExecutor(max_workers=worker_count)
        futures = {
            executor.submit(_generate_summary_with_fallback, title, text, timeout): key
            for key, (title, text) in pending.items()
        }
        try:
            for future in as_completed(futures, timeout=max(0.1, deadline - time.time())):
                key = futures[future]
                try:
                    ai_title, summary, model_used = future.result()
                    cache[key] = {
                        "title": ai_title,
                        "summary": summary,
                        "model": model_used,
                        "version": SUMMARY_CACHE_VERSION,
                        "at": time.time(),
                        "updatedAt": now_kst().isoformat(timespec="seconds"),
                    }
                    generated_keys.add(key)
                except Exception as exc:
                    errors.append(str(exc)[:220])
        except FutureTimeoutError:
            errors.append("요약 생성 시간 초과")
        finally:
            executor.shutdown(wait=False, cancel_futures=True)
    elif pending and not models:
        errors.append("사용 가능한 무료 요약 모델이 없습니다")

    if generated_keys:
        if len(cache) > 2000:
            recent = sorted(
                cache.items(),
                key=lambda pair: float((pair[1] or {}).get("at") or 0),
                reverse=True,
            )[:2000]
            cache = dict(recent)
        _save_summary_cache(cache)

    iso_now = now_kst().isoformat(timespec="seconds")
    applied_keys: set[str] = set()
    for key, _text, obj in entries:
        entry = cache.get(key)
        if not _has_original_content(obj):
            continue
        if not (
            isinstance(entry, dict)
            and entry.get("version") == SUMMARY_CACHE_VERSION
            and str(entry.get("summary") or "").strip()
            and str(entry.get("title") or "").strip()
            and not _ai_payload_invalid(
                str(entry.get("title") or ""), str(entry.get("summary") or "")
            )
        ):
            continue
        summary = str(entry.get("summary") or "").strip()
        ai_title = str(entry.get("title") or "").strip()
        obj["aiTitle"] = ai_title or str(obj.get("title") or obj.get("keyword") or "").strip()
        formatted = _format_summary_paragraphs(summary)
        formatted = _ensure_intro_paragraph(
            formatted,
            str(obj.get("title") or obj.get("keyword") or ""),
            str(obj.get("keyword") or ""),
        )
        highlighted = _ensure_summary_highlights(
            formatted,
            str(obj.get("keyword") or ""),
            str(obj.get("title") or ""),
        )
        obj["aiSummary"] = highlighted
        obj["aiSummaryVersion"] = SUMMARY_CACHE_VERSION
        obj["aiSummaryModel"] = str(entry.get("model") or "")
        obj["aiSummaryAt"] = str(entry.get("updatedAt") or iso_now)
        stats["items"] += 1
        applied_keys.add(key)

    stats["unique"] = len(valid_keys)
    stats["generated"] = len(generated_keys & applied_keys)
    stats["cached"] = len(applied_keys - generated_keys)
    stats["failed"] = len(valid_keys - applied_keys)
    stats["errors"] = errors[:5]
    return stats


def summarize_contents(
    items: list[dict],
    search_items: list[dict],
    budget: float = SUMMARY_BUDGET_SECONDS,
    max_workers: int = SUMMARY_MAX_WORKERS,
) -> int:
    """기사 본문을 로컬 OpenCode API로 요약해 aiSummary 필드에 저장한다."""
    targets = [
        obj
        for obj in list(items or []) + list(search_items or [])
        if isinstance(obj, dict) and _has_original_content(obj)
    ]
    if not targets:
        return 0
    stats = _apply_ai_summaries(targets, budget=budget, max_workers=max_workers)
    if stats.get("disabled"):
        return sum(1 for obj in targets if str(obj.get("aiSummary") or "").strip())
    print(
        "[summaries] "
        f"{stats['items']}개 준비 (신규 {stats['generated']} / 캐시 {stats['cached']} / 실패 {stats['failed']})",
        flush=True,
    )
    for error in list(stats.get("errors") or [])[:2]:
        print(f"[summaries] 실패: {error}", file=sys.stderr, flush=True)
    return int(stats["items"])


def backfill_inventory_summaries(
    budget: float = SUMMARY_BUDGET_SECONDS,
    max_workers: int = SUMMARY_MAX_WORKERS,
    refresh: bool = False,
) -> dict:
    """이미 저장된 Supabase 인벤토리 행 중 aiSummary가 없는 항목만 백필한다.
    기존 요약이 있는 행은 보존하고, refresh=True일 때만 새 형식으로 다시 만든다."""
    url, key = _supabase_config()
    if not url or not key:
        return {"ok": False, "error": "Supabase 설정(.env.local) 없음"}
    try:
        rows = _supabase_request(
            url,
            key,
            "/rest/v1/inventory_items?select=mode,keyword,data",
        )
    except Exception as exc:
        return {"ok": False, "error": f"인벤토리 조회 실패: {exc}"}
    if not isinstance(rows, list):
        return {"ok": False, "error": "인벤토리 조회 실패"}

    targets: list[dict] = []
    pairs: list[tuple[dict, dict]] = []
    content_fallbacks: list[dict] = []
    existing = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        data = row.get("data")
        if not isinstance(data, dict):
            continue
        try:
            data_version = int(data.get("aiSummaryVersion") or 0)
        except (TypeError, ValueError):
            data_version = 0
        has_summary = bool(
            _has_original_content(data)
            and str(data.get("aiSummary") or "").strip()
            and str(data.get("aiTitle") or "").strip()
            and not _ai_payload_invalid(
                str(data.get("aiTitle") or ""), str(data.get("aiSummary") or "")
            )
        )
        if has_summary and (
            not refresh or data_version >= SUMMARY_CACHE_VERSION
        ):
            existing += 1
            continue
        copied = dict(data)
        if not has_summary:
            existing_summary = str(copied.get("aiSummary") or "").strip()
            existing_title = str(copied.get("aiTitle") or "").strip()
            if (existing_summary or existing_title) and (
                not _has_original_content(copied)
                or _ai_payload_invalid(existing_title, existing_summary)
            ):
                _clear_ai_summary_fields(copied)
        if not _has_original_content(copied):
            # 원문 본문이 없으면 기존 AI 원고는 지우고, 원문을 다시 확보해 본 뒤에만 작성한다.
            _clear_ai_summary_fields(copied)
            keyword = str(copied.get("keyword") or row.get("keyword") or "").strip()
            has_url = any(
                str(copied.get(key) or "").startswith(("http://", "https://"))
                for key in ("url", "originalUrl")
            )
            if has_url:
                content_fallbacks.append(copied)
            else:
                hit = None
                if keyword:
                    try:
                        hit = _fetch_article_from_naver(keyword)
                    except Exception:
                        hit = None
                if (
                    hit
                    and hit.get("url")
                    and _text_matches_issue(
                        str(copied.get("title") or keyword),
                        keyword,
                        candidate_title=str(hit.get("title") or ""),
                    )
                ):
                    copied["url"] = hit["url"]
                    copied["urlSource"] = hit.get("urlSource", "naver")
                    copied.pop("originalUrl", None)
                    content_fallbacks.append(copied)
        targets.append(copied)
        pairs.append((row, copied))

    if content_fallbacks:
        try:
            enrich_contents(content_fallbacks, [], budget=15)
        except Exception:
            pass

    if not targets:
        return {
            "ok": True,
            "total": len(rows),
            "existing": existing,
            "updated": 0,
            "generated": 0,
            "cached": 0,
            "failed": 0,
            "errors": [],
        }

    stats = _apply_ai_summaries(targets, budget=budget, max_workers=max_workers)
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    updated = 0
    patch_errors: list[str] = []
    for row, copied in pairs:
        try:
            copied_version = int(copied.get("aiSummaryVersion") or 0)
        except (TypeError, ValueError):
            copied_version = 0
        has_ai = bool(
            copied_version >= SUMMARY_CACHE_VERSION
            and _has_original_content(copied)
            and str(copied.get("aiSummary") or "").strip()
            and str(copied.get("aiTitle") or "").strip()
            and not _ai_payload_invalid(
                str(copied.get("aiTitle") or ""), str(copied.get("aiSummary") or "")
            )
        )
        original_data = row.get("data") if isinstance(row.get("data"), dict) else {}
        had_ai = any(
            str(original_data.get(key) or "").strip()
            for key in ("aiSummary", "aiTitle")
        )
        if not has_ai and not had_ai:
            continue
        mode = str(row.get("mode") or "news")
        keyword = str(row.get("keyword") or "").strip()
        if not keyword:
            continue
        encoded = urllib.parse.quote(keyword, safe="")
        try:
            _supabase_request(
                url,
                key,
                f"/rest/v1/inventory_items?mode=eq.{mode}&keyword=eq.{encoded}",
                method="PATCH",
                payload={"data": copied, "updated_at": now_iso},
            )
            updated += 1
        except Exception as exc:
            patch_errors.append(f"{keyword}: {str(exc)[:120]}")
    print(
        "[summaries] 백필 "
        f"{updated}개 갱신 (신규 {stats['generated']} / 캐시 {stats['cached']} / 실패 {stats['failed']})",
        flush=True,
    )
    errors = list(stats.get("errors") or []) + patch_errors
    return {
        "ok": True,
        "total": len(rows),
        "existing": existing,
        "updated": updated,
        "generated": stats["generated"],
        "cached": stats["cached"],
        "failed": int(stats["failed"]) + len(patch_errors),
        "errors": errors[:5],
    }


def clean_title(text: str) -> str:
    return clean(text)[:160]


def titles_match(a: str, b: str) -> bool:
    """두 기사 제목이 같은 기사를 가리키는지 비교한다."""
    ca = re.sub(r"[^가-힣A-Za-z0-9]", "", str(a or "")).lower()
    cb = re.sub(r"[^가-힣A-Za-z0-9]", "", str(b or "")).lower()
    if not ca or not cb:
        return False
    if ca == cb:
        return True
    if min(len(ca), len(cb)) >= 10 and (ca in cb or cb in ca):
        return True
    try:
        return keyword_similarity(str(a), str(b)) >= 0.65
    except Exception:
        return False


def _issue_title_tokens(title: str, keyword: str = "") -> set[str]:
    return extract_key_tokens(str(title or "")) | extract_key_tokens(str(keyword or ""))


def _text_matches_issue(
    target_title: str,
    keyword: str = "",
    *,
    candidate_title: str = "",
    snippet: str = "",
    content: str = "",
) -> bool:
    """제목/키워드와 후보 기사 제목·검색 스니펫·본문이 같은 이슈인지 교차검증한다."""
    title_value = clean(str(target_title or ""))
    keyword_value = clean(str(keyword or ""))
    title_tokens = extract_key_tokens(title_value)
    keyword_tokens = extract_key_tokens(keyword_value)
    target_tokens = title_tokens | keyword_tokens
    ct = clean(candidate_title)
    if ct:
        if title_value and titles_match(title_value, ct):
            return True
        ct_tokens = extract_key_tokens(ct)
        if target_tokens and issues_similar_tokens(target_tokens, ct_tokens):
            return True
        compact_ct = compact_keyword(ct)
        if len(keyword_tokens) == 1:
            token = next(iter(keyword_tokens))
            if len(token) >= 2 and token in compact_ct:
                return True
        if keyword_tokens:
            compact_kw = compact_keyword(keyword_value)
            if len(compact_kw) >= 3 and compact_kw in compact_ct:
                return True
        if title_tokens:
            compact_target = compact_keyword(title_value)
            if len(compact_target) >= 4 and compact_target in compact_ct:
                return True
        if target_tokens:
            return False
        compact_kw = compact_keyword(keyword_value)
        if len(compact_kw) >= 2 and compact_kw in compact_ct:
            return True
        compact_title = compact_keyword(title_value)
        return len(compact_title) >= 2 and compact_title in compact_ct

    haystack = clean(f"{snippet} {content[:1500]}")
    if not haystack:
        return False
    compact_hay = compact_keyword(haystack[:2000])
    if not target_tokens:
        compact_kw = compact_keyword(keyword_value)
        compact_title = compact_keyword(title_value)
        return (
            len(compact_kw) >= 2 and compact_kw in compact_hay
        ) or (
            len(compact_title) >= 4 and compact_title in compact_hay
        )
    haystack_tokens = extract_key_tokens(haystack)
    if issues_similar_tokens(target_tokens, haystack_tokens):
        return True
    if len(keyword_tokens) == 1:
        token = next(iter(keyword_tokens))
        if len(token) >= 2 and token in compact_hay:
            return True
    if title_tokens:
        compact_title = compact_keyword(title_value)
        if len(compact_title) >= 4 and compact_title in compact_hay:
            return True
    return False


def _content_matches_target(
    target_title: str,
    keyword: str,
    content: str,
) -> bool:
    title_value = clean(str(target_title or ""))
    keyword_value = clean(str(keyword or ""))
    title_tokens = extract_key_tokens(title_value)
    keyword_tokens = extract_key_tokens(keyword_value)
    target_tokens = title_tokens | keyword_tokens
    value = clean(content)
    if not value:
        return False
    sample = value[:3000]
    compact_sample = compact_keyword(sample)
    if not target_tokens:
        compact_kw = compact_keyword(keyword_value)
        compact_title = compact_keyword(title_value)
        return (
            len(compact_kw) >= 2 and compact_kw in compact_sample
        ) or (
            len(compact_title) >= 4 and compact_title in compact_sample
        )
    content_tokens = extract_key_tokens(sample)
    if issues_similar_tokens(target_tokens, content_tokens):
        return True
    common_title = title_tokens & content_tokens
    common_keyword = keyword_tokens & content_tokens
    if title_tokens and any(len(token) >= 3 for token in common_title):
        if (
            not keyword_tokens
            or bool(title_tokens & keyword_tokens)
            or issues_similar_tokens(keyword_tokens, content_tokens)
            or any(len(token) >= 3 for token in common_keyword)
        ):
            return True
    if keyword_tokens and any(len(token) >= 3 for token in common_keyword):
        if not title_tokens or issues_similar_tokens(title_tokens, content_tokens):
            return True
    if len(keyword_tokens) == 1:
        token = next(iter(keyword_tokens))
        if len(token) >= 2 and token in compact_sample:
            return True
    if keyword_tokens:
        compact_kw = compact_keyword(keyword_value)
        if len(compact_kw) >= 3 and compact_kw in compact_sample:
            return True
    if title_tokens:
        compact_title = compact_keyword(title_value)
        if len(compact_title) >= 4 and compact_title in compact_sample:
            return True
    return False

def _page_matches_issue(
    target_title: str,
    keyword: str,
    page_title: str,
    content: str,
) -> bool:
    """페이지 제목뿐 아니라 실제로 뽑은 본문 내용까지 이슈와 일치하는지 확인한다."""
    if not _content_matches_target(target_title, keyword, content):
        return False
    if page_title:
        pt_tokens = extract_key_tokens(page_title)
        if pt_tokens and not _text_matches_issue(
            target_title,
            keyword,
            candidate_title=page_title,
        ):
            # 페이지 제목이 사이트 공통 섹션명일 수 있으므로 본문에 핵심 토큰이
            # 2개 이상 겹치면 같은 기사로 인정한다.
            target_tokens = _issue_title_tokens(target_title, keyword)
            content_tokens = extract_key_tokens(clean(content)[:3000])
            if len(target_tokens & content_tokens) < 2:
                return False
    return True


def extract_json_array(text: str, key: str):
    """페이지에 박힌 JSON 배열을 문자열/중괄호 깊이를 추적해 꺼낸다."""
    marker = f'"{key}":['
    pos = text.find(marker)
    if pos < 0:
        return None
    start = pos + len(marker) - 1
    depth = 0
    in_str = False
    escaped = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start : i + 1])
                except json.JSONDecodeError:
                    return None
    return None


def uniq_titles(rows, limit: int):
    seen = set()
    out = []
    for title in rows:
        t = clean_title(title)
        if len(t) < 8 or t in seen:
            continue
        seen.add(t)
        out.append(t)
        if len(out) >= limit:
            break
    return out


def uniq_docs(rows, limit: int):
    """제목 기준 중복 제거. 실제 기사 URL/사진/언론사를 함께 보존한다."""
    seen = set()
    out = []
    for row in rows:
        if _is_blocked_url(str(row.get("url", ""))):
            continue
        title = clean_title(row.get("title", ""))
        if len(title) < 8 or title in seen:
            continue
        seen.add(title)
        entry = {"title": title, "url": clean(row.get("url", ""))}
        image = clean(row.get("image", ""))
        provider = clean(row.get("provider", ""))
        if image:
            entry["image"] = image
        if provider:
            entry["provider"] = provider
        out.append(entry)
        if len(out) >= limit:
            break
    return out


_CATEGORY_HANJA_MAP = str.maketrans(
    {
        "美": "미",
        "李": "이",
        "李": "이",
        "尹": "윤",
        "曺": "조",
        "故": "고",
        "韓": "한",
        "靑": "청",
        "與": "여",
        "野": "야",
    }
)


def _category_weight_map(entries: list[tuple[int, str]]) -> dict[str, int]:
    weights: dict[str, int] = {}
    for weight, words in entries:
        for raw in words.split():
            term = raw.strip().lower().replace("_", " ")
            if term:
                weights[term] = max(weights.get(term, 0), weight)
    return weights


CATEGORY_WEIGHTS: dict[str, dict[str, int]] = {
    "politics": _category_weight_map(
        [
            (10, "탄핵 탄핵소추 탄핵심판 계엄 내란"),
            (
                8,
                "헌법재판소 헌재 대법원장 특검 윤석열 이재명 조희대 "
                "민주당 더불어민주당 국민의힘 국힘 조국혁신당 개혁신당 "
                "김민석 한준호 이종섭 김어준 진중권 당선무효 "
                "당선_무효 윤_복귀 이당선무효 특별검사",
            ),
            (
                6,
                "대통령 대통령실 청와대 국회 국회의원 국정감사 "
                "한동훈 장동혁 이준석 홍익표 김상환 국방부 법무부 "
                "사법부 법관 대법관 헌법 개헌 행정수도 세종시 "
                "국토균형발전 여당 야당 정당 공천 국무회의 "
                "시위 집회 고공시위 점거 국민명령서",
            ),
            (
                4,
                "정부 선거 투표 개표 후보 장관 총리 통일부 북한 "
                "국방 외교 이대통령 윤대통령",
            ),
        ]
    ),
    "world": _category_weight_map(
        [
            (9, "트럼프 바이든 시진핑 푸틴 우크라이나 이스라엘 팔레스타인 하마스"),
            (
                7,
                "나토 유럽연합 eu g20 g7 교황 바티칸 난징 "
                "국제사회 외교부 대사관 영사관",
            ),
            (
                5,
                "러시아 이란 중동 남미 아프리카 정상회담 "
                "국제 외신 유엔",
            ),
            (
                3,
                "미국 중국 일본 호주 영국 프랑스 독일 인도 캐나다 "
                "멕시코 브라질 세계 글로벌",
            ),
        ]
    ),
    "tech": _category_weight_map(
        [
            (
                9,
                "인공지능 ai ai_작성 ai_생성 생성형 스페이스x 스타십 "
                "오픈ai 챗gpt 딥시크 자율주행 로봇 해킹",
            ),
            (
                7,
                "반도체 우주 위성 로켓 바이오 백신 사이버 "
                "클라우드 빅데이터 스타트업 소프트웨어 "
                "엔비디아 리벨리온",
            ),
            (
                5,
                "삼성전자 sk하이닉스 애플 구글 테슬라 전기차 "
                "배터리 이차전지 원전 핵연료 과학 기술 특허 "
                "연구 발명 탐지",
            ),
            (3, "게임 플랫폼 발사"),
        ]
    ),
    "culture": _category_weight_map(
        [
            (9, "e스포츠 lck 롤드컵 페이커 쵸비 젠지"),
            (
                8,
                "박스오피스 손흥민 이강인 김도영 류현진 "
                "k리그 프로야구 올림픽 월드컵",
            ),
            (
                7,
                "드라마 영화 예능 컴백 신곡 앨범 콘서트 "
                "시상식 흥행 개봉 캐스팅 열애 "
                "축구 야구 농구 배구 배드민턴 테니스 골프 "
                "홈런 타율 토트넘 프리미어리그 "
                "메이저리그 mlb nba kbo",
            ),
            (
                5,
                "가수 배우 아이돌 방송 출연 공연 수상 감독 "
                "배역 결혼 이혼 임신 신랑 신부 커플 "
                "스타 트로트 선수 구단 결승 우승 "
                "리그 시즌 어워드",
            ),
            (3, "연예인 엔터테인먼트 예능프로그램 jtbc bbc"),
        ]
    ),
    "economy": _category_weight_map(
        [
            (10, "역외탈세"),
            (
                9,
                "코스피 코스닥 증시 주식 배당 배당금 "
                "환율 금리",
            ),
            (
                8,
                "수출통제 탈세 국세청 세무조사 소비심리 "
                "대출 관세",
            ),
            (
                6,
                "투자 은행 연금 재테크 펀드 상장 물가 "
                "유가 무역 통상 세금 소비 가계 실적 "
                "영업이익 매출 재벌 사택 회삿돈 "
                "암호화폐 비트코인 고용 일자리 연봉 "
                "빚을 빚이 빚_중 월수입 수출국",
            ),
            (
                4,
                "경제 산업 수출 수입 기업 자산 법인 자금 "
                "창업 코인 방산 보험 총수 원자재 지갑",
            ),
        ]
    ),
    "realestate": _category_weight_map(
        [
            (10, "재개발 재건축 청약"),
            (9, "부동산 집값 전셋값 매매가 전세 월세 아파트"),
            (
                8,
                "매매 분양 입주 주택 주택연금 오피스텔 상가 토지",
            ),
            (6, "건설 시공사 대출 규제대출"),
            (4, "아파트값 집값_상승"),
        ]
    ),
    "health": _category_weight_map(
        [
            (10, "감염병 독감 코로나19 코로나 응급실"),
            (
                9,
                "건강 의료 병원 의사 간호사 질병 치료제 백신 환자 수술",
            ),
            (
                8,
                "제약 의약품 건강검진 암 치매 우울증 자살 예방접종 "
                "임상시험",
            ),
            (6, "증상 부작용 병상 약국 의료진"),
            (4, "영양제 다이어트 웰빙"),
        ]
    ),
    "education": _category_weight_map(
        [
            (10, "교육부 교육청 수능 입시 대입"),
            (
                9,
                "학교 대학 내신 학원 교사 교수 학생 대학생 "
                "초등학교 중학교 고등학교 유치원 학부모 등록금",
            ),
            (
                8,
                "교육과정 학사 학위 전공 편입 재수 정시 수시 장학금",
            ),
            (5, "교육 학생회 동아리"),
        ]
    ),
    "society": _category_weight_map(
        [
            (
                9,
                "학폭 학교폭력 성폭력 불법촬영 마약 음주운전 "
                "조폭 조직폭력 스토킹",
            ),
            (
                8,
                "화재 살해 검거 체포 성범죄 고공시위 "
                "현행범 대입 시험 부정행위 전공시험 "
                "채권추심 콜레스테롤",
            ),
            (
                7,
                "사망 숨진 숨져 소방 추락 구속 폭발 "
                "폭행 흉기 실종 교사 대설 한파 "
                "태풍 지진 재난 직장인 팀장 갑질 "
                "괴롭힘 은폐 탈의실 모텔 점거 "
                "병장 육군 군인 민속",
            ),
            (
                5,
                "사고 부상 경찰 경찰관 수사 재판 의료 병원 "
                "간호 건강 질병 혈관 교육 학교 학생 "
                "대학 대학생 교수 입시 졸업 날씨 폭우 "
                "폭설 교통 지하철 버스 택시 주민 집회 "
                "노동 직장 회사 알바 파업 공항 관광 "
                "축제 추모 범죄 사기 도박 육군 군대 "
                "복권 당첨 사연 갈등",
            ),
            (
                3,
                "검찰 법원 영장 피해 여성 아동 음식 아파트 "
                "논란",
            ),
        ]
    ),
}

_CATEGORY_PRIORITY = [
    "politics",
    "economy",
    "realestate",
    "society",
    "health",
    "education",
    "tech",
    "culture",
    "world",
]


def _normalize_category_text(text: object) -> str:
    value = H.unescape(re.sub(r"<[^>]+>", " ", str(text or "")))
    return re.sub(r"\s+", " ", value.translate(_CATEGORY_HANJA_MAP)).strip().lower()


def _category_term_match(term: str, text: str) -> bool:
    if not term or not text:
        return False
    if re.fullmatch(r"[a-z0-9][a-z0-9+.#-]*", term):
        return re.search(
            rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])", text
        ) is not None
    return term in text


def _categorize_texts(primary: str, body: str = "") -> str:
    ptext = _normalize_category_text(primary)
    btext = _normalize_category_text(body)
    scores = {category: 0 for category in _CATEGORY_PRIORITY}
    for category, terms in CATEGORY_WEIGHTS.items():
        total = 0
        for term, weight in terms.items():
            if ptext and _category_term_match(term, ptext):
                total += weight * 2
            if btext and _category_term_match(term, btext):
                total += weight
        scores[category] = total
    best = max(
        _CATEGORY_PRIORITY,
        key=lambda category: (
            scores.get(category, 0),
            -_CATEGORY_PRIORITY.index(category),
        ),
    )
    if scores.get(best, 0) < 3:
        return "etc"
    return best


def _collapse_category(category: object) -> str:
    key = str(category or "").strip()
    if key in MERGED_TO_ETC_KEYS:
        return "etc"
    return key if key in CATEGORY_KEYS else "etc"


def categorize(*parts: str) -> str:
    return _collapse_category(
        _categorize_texts(" ".join(str(part) for part in parts if part))
    )


def _strip_article_recommendations(text: object) -> str:
    """기사 하단의 추천·관련기사 링크 목록이 카테고리 판별을 흐리지 않게 자른다."""
    value = str(text or "")
    for marker in (
        "☞",
        "관련기사",
        "관련 기사",
        "많이 본 뉴스",
        "많이본뉴스",
        "추천 기사",
        "추천기사",
    ):
        index = value.find(marker)
        if index >= 0:
            value = value[:index]
    return value


def categorize_item(item: dict) -> str:
    """기사 본문·AI 요약까지 포함해 카테고리를 판별한다."""
    if not isinstance(item, dict):
        return "etc"
    primary = " ".join(
        str(item.get(key) or "").strip()
        for key in ("keyword", "title", "aiTitle")
        if str(item.get(key) or "").strip()
    )
    related = item.get("related") if isinstance(item.get("related"), list) else []
    related_titles = " ".join(
        str(entry.get("title") or "")
        for entry in related
        if isinstance(entry, dict)
    )
    body = " ".join(
        [
            _strip_article_recommendations(item.get("content")),
            str(item.get("aiSummary") or ""),
            str(item.get("summary") or ""),
            related_titles,
        ]
    )
    return _collapse_category(_categorize_texts(primary, body))


# ---------------------------------------------------------------- 5-source crawling pipeline
_KO_PARTICLES = sorted(
    {
        "에서는", "으로는", "에게는", "까지는", "부터는", "이라는", "이라고",
        "라면서", "하면서", "하지만", "이지만", "이며", "하며", "에서", "에게",
        "한테", "으로", "보다", "처럼", "같이", "까지", "부터", "라며", "라는",
        "하고", "와의", "과의", "에서도", "으로도", "에서의", "에게도",
        "을", "를", "이", "가", "은", "는", "의", "에", "서", "로", "와",
        "과", "도", "만", "나", "께",
    },
    key=len,
    reverse=True,
)
_KEY_STOPWORDS = {
    "속보", "단독", "종합", "영상", "포토", "오늘", "내일", "결국", "충격",
    "논란", "한국", "미국", "기자", "앵커", "사진", "뉴스", "기사", "정부",
    "국민", "발표", "결정", "상황", "가능", "예정", "최근", "모두", "다시",
    "이후", "앞서", "대해", "위해", "통해", "관련", "대한", "이번", "지난",
    "현재", "단상", "현장", "인터뷰", "단독입수", "종합2보", "속보2보",
    "세계", "국제", "사회", "경제", "정치", "문화", "스포츠", "연예",
    "오전", "오후", "어제", "오늘의", "가장", "매우", "매일", "자체",
    # 사건·상태·역할을 나타내는 일반 명사 (기사 간 우연한 연결 방지)
    "사망", "사망자", "숨짐", "숨진", "숨졌다", "부상", "부상자", "중상", "경상",
    "발생", "발생한", "발견", "확인", "확인된", "확인됐", "조사", "수사", "검거",
    "체포", "구속", "기소", "재판", "선고", "징역", "벌금", "집행유예", "혐의",
    "의혹", "비판", "반박", "반발", "주장", "입장", "발언", "해명", "사과", "요구",
    "촉구", "강조", "지적", "설명", "밝힘", "밝혀", "밝혔", "공개", "발표", "계획",
    "추진", "검토", "시작", "종료", "마감", "돌입", "착수", "중단", "취소", "연기",
    "개최", "진행", "운영", "실시", "마련", "제공", "지원", "확대", "축소", "강화",
    "개선", "해결", "방안", "대책", "대응", "조치", "영향", "피해", "가해", "가해자",
    "피의자", "용의자", "피해자", "관계자", "담당자", "당국", "경찰", "검찰", "법원",
    "국회", "청와대", "대통령실", "대통령", "여당", "야당", "정치권", "시민", "주민",
    "학생", "학생들", "교사", "교수", "연구원", "전문가", "전문", "매체", "언론",
    "보도", "취재", "특보", "그래픽", "자료", "화면", "장면", "모습", "사건", "사고",
    "문제", "경우", "사실", "내용", "이유", "원인", "결과", "과정", "경위", "배경",
    "전말", "진상", "규명", "수습", "복구", "보상", "처벌", "처분", "면담", "회동",
    "회담", "정상회담", "만남", "방문", "출국", "입국", "귀국", "이동", "행진",
    "집회", "시위", "성명", "논평", "기자회견", "브리핑", "토론", "설문", "투표",
    "연구", "분석", "전망", "평가", "진단", "예측", "우려", "기대", "관심", "주목",
    "화제", "이슈", "트렌드", "검색어", "키워드", "랭킹", "순위", "주요", "핵심",
    "긴급", "현지", "현지시간", "외신", "정리", "요약", "알려진", "알려졌", "전해진",
    "전해졌", "나타난", "나타나", "드러난", "드러났", "이어지는", "이어진", "이어지며",
    "예정인", "예정된", "관련한", "관련된", "따른", "의한", "위한", "통한",
    # 시간·부사·기능어
    "만에", "이번엔", "이날", "당시", "이전", "직후", "직전", "동안", "사이", "부터",
    "까지", "에서", "으로", "하고", "하며", "하지만", "그러나", "그런데", "그래서",
    "때문", "때문에", "또한", "이어", "이어서", "이어져", "이어졌", "계속", "여전히",
    "너무", "정말", "자주", "한번", "두번", "첫", "최초", "마지막", "유일", "최고",
    "최저", "역대", "사상", "처음", "새", "새로운", "다른", "같은", "이런", "그런",
    "저런", "어떤", "모든", "여러", "많은", "적지", "상당", "일부", "전체", "각", "매",
    "때", "것", "수", "등", "등등", "따라", "의해", "있어", "있습니다", "있었다",
    "없다", "없어", "없습니다", "했다", "한다", "한다는", "했다는", "됩니다", "됐다",
    "됐습니다", "이다", "입니다", "이라고", "라는", "라며", "하면서", "보다", "처럼",
    "같이", "더", "덜", "잘", "못", "안", "밖", "앞", "뒤", "위", "아래", "안팎",
    "가운데", "측", "측은", "이대로면", "거론한", "암울한", "떨었었는데", "잊지",
    "못해", "숨지자", "드러나", "전했", "덧붙였", "숨졌", "사라져", "사라졌", "늘어",
    "늘었다", "줄어", "줄었다", "오르며", "내리며", "올랐", "내렸", "치솟자", "찾았다",
    "찾아나선", "막아선", "내밀었다", "공감했지", "뒷받침", "이유가", "뭐길래", "줄줄",
    "지금", "사람", "사람들", "여성", "남성", "아이", "어린이", "청소년", "노인",
    "장년", "누구", "무엇", "어디", "언제", "어떻게", "왜", "아주", "조금",
    "올해", "내년", "지난해", "매년", "이달", "이번달", "지난달", "다음달",
    "새벽", "아침", "점심", "저녁", "밤", "낮", "주말", "평일", "휴일", "연휴",
    # 넓은 지역·범위 (특정 사건 연결 고리로 쓰이지 않도록)
    "서울", "경기", "지역", "전국", "지방", "수도권", "온라인", "오프라인", "국내",
    "해외", "상반기", "하반기", "대한민국",
    # 영문 일반 스포츠·미디어 단어
    "live", "match", "matches", "stats", "score", "scores", "updates", "commentary",
    "text", "premier", "league", "football", "soccer", "sport", "sports", "video",
    "watch", "result", "results", "highlights", "team", "teams", "player", "players",
    "coach", "manager", "season", "game", "games", "goal", "goals", "assist", "win",
    "wins", "loss", "draw", "vs", "the", "and", "for", "with", "from", "this", "that",
    "after", "before", "over", "into", "out", "new", "top", "best", "how", "why",
    "what", "who", "when", "where", "is", "are", "was", "were", "be", "been", "has",
    "have", "had", "will", "can", "may", "not", "but", "its", "his", "her", "their",
    "our", "your", "more", "most", "all", "one", "two", "three", "first", "last",
    "next", "update", "breaking", "exclusive", "report", "reports", "latest", "today",
    "now", "than", "then", "also", "just", "about", "against", "between", "during",
    "under", "again", "only", "very", "much", "many", "some", "any", "each", "other",
    "such",
}
_HIGHLIGHT_SPAN_OPEN = (
    '<span style="background:rgba(56,189,248,0.14);color:#7dd3fc;'
    'padding:1px 4px;border-radius:4px;font-weight:700;">'
)
_BOLD_SPAN_OPEN = '<span style="font-weight:700;">'


def _strip_korean_particle(word: str) -> str:
    for suffix in _KO_PARTICLES:
        if word.endswith(suffix) and len(word) - len(suffix) >= 2:
            return word[: -len(suffix)]
    return word


_KEY_WORD_ALIASES = {
    "티비": "tv",
    "텔레비전": "tv",
}
_NUMERIC_COUNTER_CHARS_RE = re.compile(
    r"[년월일시분초명개곳건회차위등표원억만천조대세층호점배주살달러째쪽번편팀골정도]"
)
_NUMERIC_UNIT_WORD_RE = re.compile(
    r"^(?:kg|km|cm|mm|gb|tb|mb|kb|m|g|k|p)$"
)


def _normalize_numeric_token(word: str) -> str:
    """숫자·단위만으로 된 토큰은 버리고, 고유 명칭(7만전자 등)은 유지한다."""
    if not re.search(r"\d", word):
        return word
    remainder = re.sub(r"\d+", "", word)
    remainder = _NUMERIC_COUNTER_CHARS_RE.sub("", remainder)
    remainder = re.sub(r"[%％.,+~\-/]", "", remainder)
    if _NUMERIC_UNIT_WORD_RE.match(remainder):
        return ""
    if len(remainder) < 2 or not re.search(r"[가-힣a-z]{2,}", remainder):
        return ""
    if remainder in _KEY_STOPWORDS:
        return ""
    return word


def extract_key_tokens(text: str) -> set[str]:
    """제목/키워드에서 말머리·특수문자·조사·불용어·숫자/단위를 제거한 핵심어 집합."""
    value = clean(str(text or ""))
    value = re.sub(r"[^\w가-힣\s]", " ", value, flags=re.UNICODE)
    tokens: set[str] = set()
    for raw_word in value.split():
        raw_low = raw_word.lower().strip("_")
        if not raw_low:
            continue
        word = _KEY_WORD_ALIASES.get(raw_low, raw_low)
        # 조사를 먼저 떼어낸 뒤, 단어 뒤에 붙은 숫자와 숫자·단위 토큰을 정리한다.
        # (예: 굿파트너2 → 굿파트너, 38점으로 → 38점 → 제거)
        word = _strip_korean_particle(word)
        word = re.sub(r"(?<=[가-힣a-z])\d+$", "", word)
        word = _normalize_numeric_token(word)
        if len(word) < 2 or word.isdigit():
            continue
        if word in _KEY_STOPWORDS:
            continue
        tokens.add(word)
    return tokens


def issues_similar_tokens(a: set[str], b: set[str]) -> bool:
    if not a or not b:
        return False
    common = a & b
    if len(common) >= 2:
        return True
    if (len(a) <= 2 or len(b) <= 2) and any(len(token) >= 3 for token in common):
        return True
    return False


def readable_trend_keyword(keyword: str) -> bool:
    """한국어 대시보드에서 읽을 수 있는 한글/영문 검색어만 트렌드로 사용한다."""
    value = clean(str(keyword or ""))
    if not value:
        return False
    if any("가" <= ch <= "힣" for ch in value):
        return True
    if not re.search(r"[A-Za-z]", value):
        return False
    # 영문·숫자·일반 문장부호만 허용 (태국어·한자·키릴 문자 등 제외)
    return not re.search(r"[^\x00-\x7F\uac00-\ud7a3]", value)


def trend_news_matches_keyword(keyword: str, title: str) -> bool:
    """구글 트렌드 RSS의 뉴스 제목이 실제로 그 검색어와 관련 있는지 검증한다."""
    kw = clean(str(keyword or ""))
    ct = clean(str(title or ""))
    if not kw or not ct:
        return False
    if titles_match(kw, ct):
        return True
    kt = extract_key_tokens(kw)
    tt = extract_key_tokens(ct)
    if not kt or not tt:
        return False
    if issues_similar_tokens(kt, tt):
        return True
    compact_kw = compact_keyword(kw)
    compact_title = compact_keyword(ct)
    if len(compact_kw) >= 3 and compact_kw in compact_title:
        return True
    if len(kt) == 1:
        token = next(iter(kt))
        if len(token) >= 2 and token in compact_title:
            return True
    return False

def _cluster_rank(value) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 9999


def _cluster_match_score(a: set[str], b: set[str]) -> tuple[int, float, float] | None:
    if not issues_similar_tokens(a, b):
        return None
    common = a & b
    return (
        len(common),
        round(len(common) / max(1, len(b)), 4),
        round(len(common) / max(1, len(a | b)), 4),
    )


def cluster_entries(entries: list[dict]) -> list[list[dict]]:
    """트렌드/뉴스 앵커와 직접 겹치는 항목만 같은 이슈로 묶는다.

    연결 관계를 연쇄적으로 합치는 union-find 대신, 먼저 처리한 트렌드 키워드나
    최상위 기사 제목을 앵커로 고정한다. 새 항목은 앵커와 직접 핵심 토큰이
    겹칠 때만 합류하므로 일반 단어를 매개로 한 무관 기사 혼입을 막는다.
    """
    trend_entries = [e for e in entries if e.get("kind") == "trend"]
    indexed_news = [
        (index, entry)
        for index, entry in enumerate(entries)
        if entry.get("kind") != "trend"
    ]
    indexed_news.sort(
        key=lambda pair: (
            _cluster_rank(pair[1].get("rank")),
            _source_priority(str(pair[1].get("source") or "")),
            pair[0],
        )
    )
    ordered = trend_entries + [entry for _, entry in indexed_news]

    clusters: list[dict] = []
    for entry in ordered:
        tokens = set(entry.get("tokens") or set())
        if not tokens:
            continue
        best_cluster: dict | None = None
        best_score: tuple[int, float, float] | None = None
        for cluster in clusters:
            for anchor in cluster["anchors"]:
                score = _cluster_match_score(tokens, anchor)
                if score is None:
                    continue
                if best_score is None or score > best_score:
                    best_score = score
                    best_cluster = cluster
        if best_cluster is None:
            clusters.append({"anchors": [tokens], "members": [entry]})
            continue
        best_cluster["members"].append(entry)
        if entry.get("kind") == "trend" and tokens not in best_cluster["anchors"]:
            best_cluster["anchors"].append(tokens)
    return [cluster["members"] for cluster in clusters]


def derive_short_keyword(title: str, max_len: int = 20) -> str:
    text = clean(title)
    text = re.sub(r"^[^>]{1,18}>\s*", "", text)
    text = re.sub(r"^(?:\s*(?:\[[^\]]{1,18}\]|\([^)]{1,18}\)))+\s*", "", text)
    text = re.sub(r"^(?:\[[^\]]{1,18}\]|\([^)]{1,18}\))\s*", "", text)
    text = re.sub(r"\s*[-–—]\s*[^-–—]{1,20}$", "", text)
    text = re.sub(r"[\"'“”‘’]", "", text)
    text = re.split(r"[.!?]|…|\.{2,}", text)[0]
    text = re.sub(r"\s+", " ", text).strip(" ,·-—:;")
    if len(text) > max_len:
        cut = text[:max_len]
        space = cut.rfind(" ")
        text = cut[:space] if space >= 8 else cut
        text = text.rstrip(" ,·-—:;")
    return text or clean(title)[:max_len]


def _outlet_or_source(entry: dict) -> str:
    outlet = clean(str(entry.get("outlet") or ""))
    if outlet:
        return outlet
    url = str(entry.get("url") or "")
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
        if host.startswith("www."):
            host = host[4:]
        if host:
            return host
    except Exception:
        pass
    return SOURCE_NAMES.get(str(entry.get("source") or ""), str(entry.get("source") or "출처"))


def _source_priority(source: str) -> int:
    try:
        return SOURCE_ORDER.index(source)
    except ValueError:
        return len(SOURCE_ORDER)


def _representative_entry(
    members: list[dict],
    focus_token_sets: list[set[str]] | None = None,
) -> dict | None:
    """이슈 중심성이 가장 높은 기사를 대표로 고른다.

    트렌드 이슈(search)는 트렌드 키워드와 핵심 토큰이 가장 많이 겹치는 기사를,
    뉴스 클러스터는 다른 멤버들과 가장 넓게 연결된 기사를 우선한다.
    제목 알파벳순 같은 무작위 기준은 사용하지 않는다.
    """
    if not members:
        return None
    indexed = list(enumerate(members))
    news = [
        (index, m)
        for index, m in indexed
        if m.get("kind") == "news" and m.get("url")
    ]
    candidates = (
        news
        or [(index, m) for index, m in indexed if m.get("url")]
        or indexed
    )

    def rank_key(m: dict, index: int) -> tuple[int, int, int]:
        return (
            -_cluster_rank(m.get("rank")),
            -_source_priority(str(m.get("source") or "")),
            -index,
        )

    if focus_token_sets:
        anchors = [set(tokens) for tokens in focus_token_sets if tokens]
        if anchors:
            def focus_key(pair: tuple[int, dict]):
                index, member = pair
                tokens = set(member.get("tokens") or set())
                best = (0, 0.0, 0.0)
                for anchor in anchors:
                    common = tokens & anchor
                    if not common:
                        continue
                    score = (
                        len(common),
                        round(len(common) / max(1, len(anchor)), 4),
                        round(len(common) / max(1, len(tokens | anchor)), 4),
                    )
                    if score > best:
                        best = score
                return (*best, *rank_key(member, index))

            return max(candidates, key=focus_key)[1]

    def centrality_key(pair: tuple[int, dict]):
        index, member = pair
        tokens = set(member.get("tokens") or set())
        support = 0
        similarity_sum = 0.0
        overlap_sum = 0
        for other_index, other in indexed:
            if other_index == index:
                continue
            other_tokens = set(other.get("tokens") or set())
            if not other_tokens:
                continue
            common = tokens & other_tokens
            if common and issues_similar_tokens(tokens, other_tokens):
                support += 1
                overlap_sum += len(common)
                similarity_sum += len(common) / max(1, len(tokens | other_tokens))
        return (
            support,
            round(similarity_sum, 4),
            overlap_sum,
            *rank_key(member, index),
        )

    return max(candidates, key=centrality_key)[1]


def _cluster_metrics(members: list[dict]) -> tuple[float, int, int, int]:
    sources = {str(m.get("source") or "") for m in members if m.get("source")}
    outlets = {
        _outlet_or_source(m)
        for m in members
        if m.get("kind") == "news" and _outlet_or_source(m)
    }
    rank_bonus = 0
    for member in members:
        try:
            rank = int(member.get("rank") or 0)
        except (TypeError, ValueError):
            rank = 0
        if 1 <= rank <= 5:
            rank_bonus += 10 - rank
    source_count = len(sources)
    outlet_count = min(len(outlets), 10)
    score = (
        source_count * 40
        + outlet_count * 8
        + rank_bonus
        + (30 if source_count >= 2 else 0)
    )
    return float(score), source_count, len(outlets), rank_bonus


def _cluster_category(
    keyword: str, rep: dict | None, members: list[dict]
) -> str:
    rep_title = str((rep or {}).get("title") or "")
    return categorize(
        keyword,
        rep_title,
        " ".join(str(m.get("title") or "") for m in (members or [])[:5]),
    )


def _build_cluster_item(
    members: list[dict],
    *,
    keyword: str,
    mode: str,
    rep: dict | None = None,
    category: str | None = None,
) -> dict:
    if rep is None:
        focus_sets = (
            [set(m.get("tokens") or set()) for m in members if m.get("kind") == "trend"]
            if mode == "search"
            else None
        )
        rep = _representative_entry(members, focus_token_sets=focus_sets) or {}
    rep = rep or {}
    rep_url = str(rep.get("url") or "").strip()
    rep_title = clean_title(str(rep.get("title") or keyword or ""))
    score, source_count, outlet_count, rank_bonus = _cluster_metrics(members)
    sorted_members = sorted(
        members,
        key=lambda m: (
            int(m.get("rank") or 9999),
            _source_priority(str(m.get("source") or "")),
        ),
    )
    alt_urls: list[str] = []
    related: list[dict] = []
    seen_urls = {rep_url} if rep_url else set()
    seen_titles: set[str] = set()
    for member in sorted_members:
        url = str(member.get("url") or "").strip()
        if url and url not in seen_urls:
            seen_urls.add(url)
            alt_urls.append(url)
        title = clean_title(str(member.get("title") or ""))
        if (
            member is not rep
            and member.get("kind") == "news"
            and title
            and title not in seen_titles
            and len(related) < 4
        ):
            seen_titles.add(title)
            entry = {
                "source": str(member.get("source") or ""),
                "title": title,
                "url": url,
            }
            if member.get("outlet"):
                entry["provider"] = str(member.get("outlet"))
            related.append(entry)
    source_list = [
        source
        for source in SOURCE_ORDER
        if any(str(m.get("source") or "") == source for m in members)
    ]
    signal_members = sorted(
        [m for m in members if m.get("source") == "signal"],
        key=lambda m: int(m.get("rank") or 9999),
    )
    state_source = signal_members[0] if signal_members else rep
    if category is None:
        category = categorize(
            keyword,
            rep_title,
            " ".join(str(m.get("title") or "") for m in members[:5]),
        )
    else:
        category = _collapse_category(category)
    item = {
        "keyword": keyword,
        "title": rep_title or keyword,
        "url": rep_url,
        "urlSource": str(rep.get("source") or ""),
        "alt_urls": alt_urls,
        "related": related,
        "sources": source_list,
        "sourceCount": source_count,
        "outletCount": outlet_count,
        "rankBonus": rank_bonus,
        "agreement": len(source_list),
        "mentions": len(members),
        "score": round(score, 2),
        "summary": "",
        "state": str(state_source.get("state") or "STEADY"),
        "delta": int(state_source.get("delta") or 0),
        "category": category,
        "categoryLabel": CATEGORY_LABELS.get(category, "기타"),
    }
    if mode == "search":
        source_ranks = {}
        for source in SOURCE_ORDER:
            ranks = [
                int(m.get("rank") or 0)
                for m in members
                if m.get("source") == source and int(m.get("rank") or 0) > 0
            ]
            if ranks:
                source_ranks[source] = min(ranks)
        item["sourceRanks"] = source_ranks
        if rep.get("traffic"):
            item["traffic"] = str(rep.get("traffic"))
    else:
        item["baseSource"] = str(rep.get("source") or "")
        item["baseRank"] = int(rep.get("rank") or 0)
        item["zum_rank"] = 0
    return item


def _fetch_nate_interest_news() -> list[dict]:
    page = http_get(NATE_INTEREST_URL, decode="euc-kr", timeout=12)
    rows: list[dict] = []
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()

    def add_row(rank: int, title_html: str, raw_url: str, outlet_html: str) -> None:
        title = clean_title(H.unescape(re.sub(r"<[^>]+>", "", title_html or "")))
        if len(title) < 4:
            return
        url = H.unescape(str(raw_url or "").strip())
        if url.startswith("//"):
            url = "https:" + url
        if not url.startswith(("http://", "https://")):
            return
        if url in seen_urls or title in seen_titles or _is_blocked_url(url):
            return
        outlet = clean(H.unescape(re.sub(r"<[^>]+>", "", outlet_html or "")))
        outlet = re.sub(r"\s*\d{4}-\d{2}-\d{2}\s*$", "", outlet).strip()
        seen_urls.add(url)
        seen_titles.add(title)
        rows.append(
            {
                "source": "nate",
                "kind": "news",
                "rank": rank,
                "title": title,
                "url": url,
                "outlet": outlet,
            }
        )

    # 1~5위: 제목+요약형 블록
    for block in re.split(r'<div class="mduSubjectList f_clear">', page)[1:]:
        rm = re.search(r'<dl class="mduRank rank(\d+)"', block)
        tm = re.search(r'<h2 class="tit">(.*?)</h2>', block, re.S)
        hm = re.search(r'href="(//news\.nate\.com/view/[^"]+)"', block)
        if not (rm and tm and hm):
            continue
        pm = re.search(r'<span class="medium">(.*?)</span>', block, re.S)
        add_row(
            int(rm.group(1)),
            tm.group(1),
            hm.group(1),
            pm.group(1) if pm else "",
        )

    # 6위 이하: 제목형 목록 (최대 40위)
    tail_match = re.search(r'id="postRankSubject"(.*)', page, re.S)
    tail = tail_match.group(1) if tail_match else page
    for li in re.findall(r"<li>(.*?)</li>", tail, re.S):
        rm = re.search(r'<dl class="mduRank rank(\d+)"', li)
        hm = re.search(r"<h2[^>]*>(.*?)</h2>", li, re.S)
        um = re.search(r'href="(//news\.nate\.com/view/[^"]+)"', li)
        if not (rm and hm and um):
            continue
        rank = int(rm.group(1))
        if rank > 40:
            continue
        pm = re.search(r'<span class="medium">(.*?)</span>', li, re.S)
        add_row(rank, hm.group(1), um.group(1), pm.group(1) if pm else "")

    rows.sort(key=lambda row: int(row.get("rank") or 9999))
    rows = rows[:40]
    if not rows:
        raise RuntimeError("네이트 관심뉴스를 파싱하지 못했습니다")
    for idx, row in enumerate(rows, 1):
        row["rank"] = idx
    return rows

def _fetch_naver_press_ranking() -> list[dict]:
    page = http_get(NAVER_URL, decode="euc-kr", timeout=12)
    blocks = re.split(r'<div class="rankingnews_box">', page)[1:]
    rows: list[dict] = []
    seen: set[str] = set()
    for block in blocks:
        pm = re.search(r'<strong class="rankingnews_name">(.*?)</strong>', block, re.S)
        outlet = clean(H.unescape(re.sub(r"<[^>]+>", "", pm.group(1)))) if pm else ""
        taken = 0
        for li in re.findall(r"<li>(.*?)</li>", block, re.S):
            rm = re.search(r'<em class="list_ranking_num">\s*(\d+)', li)
            tm = re.search(
                r'<a href="(https://n\.news\.naver\.com/article/[^"]+)"[^>]*class="list_title[^"]*"[^>]*>(.*?)</a>',
                li,
                re.S,
            )
            if not tm:
                continue
            raw_url, title_html = tm.group(1), tm.group(2)
            title = clean_title(H.unescape(re.sub(r"<[^>]+>", "", title_html)))
            url = H.unescape(raw_url).split("#", 1)[0]
            if len(title) < 4 or not url or url in seen or _is_blocked_url(url):
                continue
            try:
                rank = int(rm.group(1)) if rm else taken + 1
            except (TypeError, ValueError):
                rank = taken + 1
            seen.add(url)
            rows.append(
                {
                    "source": "naver",
                    "kind": "news",
                    "rank": rank if 1 <= rank <= 3 else taken + 1,
                    "title": title,
                    "url": url,
                    "outlet": outlet,
                }
            )
            taken += 1
            if taken >= 3:
                break
    if len(rows) < 3:
        # 페이지 구조 변경 시 기존 파서 결과라도 사용
        legacy = fetch_naver()
        for row in legacy[:40]:
            rows.append(
                {
                    "source": "naver",
                    "kind": "news",
                    "rank": len(rows) + 1,
                    "title": clean_title(str(row.get("title") or "")),
                    "url": clean(str(row.get("url") or "")),
                    "outlet": "",
                }
            )
    if not rows:
        raise RuntimeError("네이버 언론사별 랭킹을 파싱하지 못했습니다")
    return rows[:300]

def _fetch_gnews_ranking() -> list[dict]:
    page = http_get(GNEWS_URL, timeout=12)
    rows: list[dict] = []
    seen: set[str] = set()
    for block in re.findall(r"<item>(.*?)</item>", page, re.S):
        tm = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", block, re.S)
        lm = re.search(r"<link>(.*?)</link>", block, re.S)
        if not tm or not lm:
            continue
        title = clean(H.unescape(tm.group(1)))
        if not title or title == "Google 뉴스" or _is_blocked_title(title):
            continue
        title = re.sub(r"\s+-\s+[^-]{2,24}$", "", title)
        url = clean(H.unescape(lm.group(1)))
        if not url or url in seen or _is_blocked_url(url):
            continue
        sm = re.search(r"<source[^>]*>(.*?)</source>", block, re.S)
        outlet = clean(H.unescape(re.sub(r"<[^>]+>", "", sm.group(1)))) if sm else ""
        seen.add(url)
        rows.append(
            {
                "source": "gnews",
                "kind": "news",
                "rank": len(rows) + 1,
                "title": clean_title(title),
                "url": url,
                "outlet": outlet,
            }
        )
        if len(rows) >= 30:
            break
    if not rows:
        raise RuntimeError("구글 뉴스 KR RSS를 파싱하지 못했습니다")
    return rows


def _fetch_signal_trends() -> list[dict]:
    payload = json.loads(http_get(SIGNAL_URL, decode="utf-8", timeout=12))
    rows: list[dict] = []
    for row in payload.get("top10") or []:
        if not isinstance(row, dict):
            continue
        keyword = clean(str(row.get("keyword") or ""))
        if not keyword:
            continue
        try:
            rank = int(row.get("rank") or 0)
        except (TypeError, ValueError):
            rank = 0
        code = str(row.get("state") or "")
        state = {"s": "STEADY", "+": "RISING", "-": "FALLING", "n": "NEW"}.get(
            code, "STEADY"
        )
        delta = 0
        try:
            delta = int(row.get("delta") or 0)
        except (TypeError, ValueError):
            delta = 0
        rows.append(
            {
                "source": "signal",
                "kind": "trend",
                "rank": rank or len(rows) + 1,
                "keyword": keyword,
                "title": keyword,
                "url": "",
                "outlet": "",
                "state": state,
                "delta": delta,
            }
        )
    rows.sort(key=lambda r: int(r.get("rank") or 9999))
    rows = rows[:10]
    if not rows:
        raise RuntimeError("시그널 실시간 검색어가 비어 있습니다")
    for idx, row in enumerate(rows, 1):
        row["rank"] = idx
    return rows


_gnews_search_cache: dict[str, list[dict]] = {}


def _google_news_search_items(keyword: str, limit: int = 8, timeout: float = 8) -> list[dict]:
    key = clean(str(keyword or ""))
    if not key:
        return []
    cached = _gnews_search_cache.get(key)
    if cached is not None:
        return cached[:limit]
    try:
        page = http_get(
            GNEWS_SEARCH_URL.format(query=urllib.parse.quote(key)),
            decode="utf-8",
            timeout=timeout,
        )
    except Exception:
        _gnews_search_cache[key] = []
        return []
    rows: list[dict] = []
    seen: set[str] = set()
    for block in re.findall(r"<item>(.*?)</item>", page, re.S):
        tm = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", block, re.S)
        lm = re.search(r"<link>(.*?)</link>", block, re.S)
        if not tm or not lm:
            continue
        raw_title = clean(tm.group(1))
        if not raw_title or _is_blocked_title(raw_title):
            continue
        title = clean_title(re.sub(r"\s+-\s+[^-]{2,24}$", "", raw_title))
        url = H.unescape(lm.group(1).strip())
        if not title or not url or url in seen or _is_blocked_url(url):
            continue
        dm = re.search(
            r"<description>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</description>",
            block,
            re.S,
        )
        snippet = clean(H.unescape(dm.group(1))) if dm else ""
        seen.add(url)
        rows.append({"title": title, "url": url, "snippet": snippet})
        if len(rows) >= max(limit, 1):
            break
    _gnews_search_cache[key] = rows
    return rows[:limit]


def _fetch_google_trends_ranking() -> list[dict]:
    xml = http_get(GOOGLE_TRENDS_URL, decode="utf-8", timeout=12)
    root = ET.fromstring(xml)
    ns = {"ht": "https://trends.google.com/trending/rss"}
    rows: list[dict] = []
    for item in root.findall("./channel/item"):
        keyword = clean(item.findtext("title") or "")
        if not keyword or not readable_trend_keyword(keyword):
            continue
        traffic = clean(item.findtext("ht:approx_traffic", namespaces=ns) or "")
        candidates: list[tuple[str, str]] = []
        for news_item in item.findall("ht:news_item", ns):
            candidate_title = clean(
                news_item.findtext("ht:news_item_title", namespaces=ns) or ""
            )
            candidate_url = clean(
                news_item.findtext("ht:news_item_url", namespaces=ns) or ""
            )
            if candidate_title and candidate_url:
                candidates.append((candidate_title, candidate_url))

        chosen: tuple[str, str] | None = None
        for candidate_title, candidate_url in candidates:
            if trend_news_matches_keyword(keyword, candidate_title):
                chosen = (candidate_title, candidate_url)
                break
        if chosen is None:
            # 구글 트렌드 RSS가 다른 기사(예: 해외 스포츠 오매칭)를 붙이는 경우가 있어
            # 같은 검색어로 구글 뉴스 검색 결과를 교차 확인하고 실제 관련 기사만 쓴다.
            search_results = _google_news_search_items(keyword, limit=8, timeout=6)
            for candidate_title, candidate_url in candidates:
                for search_row in search_results:
                    if (
                        search_row.get("url") == candidate_url
                        or titles_match(candidate_title, str(search_row.get("title") or ""))
                        or SequenceMatcher(
                            None,
                            compact_keyword(candidate_title),
                            compact_keyword(str(search_row.get("title") or "")),
                        ).ratio()
                        >= 0.72
                    ):
                        chosen = (candidate_title, candidate_url)
                        break
                if chosen is not None:
                    break
            if chosen is None:
                for search_row in search_results:
                    result_title = str(search_row.get("title") or "")
                    result_url = str(search_row.get("url") or "")
                    if result_title and result_url and trend_news_matches_keyword(keyword, result_title):
                        chosen = (result_title, result_url)
                        break
        news_title, news_url = chosen if chosen else ("", "")
        rows.append(
            {
                "source": "gtrends",
                "kind": "trend",
                "rank": len(rows) + 1,
                "keyword": keyword,
                "title": news_title or keyword,
                "url": news_url,
                "outlet": "",
                "traffic": traffic,
                "state": "STEADY",
                "delta": 0,
            }
        )
        if len(rows) >= 20:
            break
    if not rows:
        raise RuntimeError("구글 트렌드 KR RSS를 파싱하지 못했습니다")
    return rows


def _clean_breaking_headline(title: str) -> str:
    """헤드라인 원문에서 [속보], [ 속 보 ] 같은 속보 표기만 제거하고 앞뒤 공백을 정리한다."""
    raw = str(title or "")
    value = re.sub(
        r"(?:[\[\(【〈<]\s*)?(?<![가-힣])속\s*보(?![가-힣])(?:\s*[\]\)】〉>])?",
        " ",
        raw,
    )
    value = (
        value.replace("\u00a0", " ")
        .replace("\u200b", "")
        .replace("\ufeff", "")
        .replace("\u3000", " ")
    )
    value = re.sub(r"\s+", " ", value)
    value = value.lstrip(" -–—:：,·]】〉> ")
    value = value.strip()
    return value or raw.strip()


def _fetch_breaking_news(limit: int | None = None) -> list[dict]:
    """실시간 속보 헤드라인을 최신순 설정 갯수만큼 수집한다.
    구글 뉴스 RSS '속보' 검색 결과를 우선 사용하고, 부족하면 네이버 뉴스 검색으로 보완한다.
    표시 제목은 언론사가 보여주는 원문 헤드라인 그대로 두고, 구글 뉴스가 붙인 언론사 suffix만 제거한다.
    """
    if limit is None:
        limit = get_breaking_settings()[0]
    resolved_limit = _clamp_breaking_limit(limit)
    now = datetime.datetime.now(datetime.timezone.utc)
    now_ts = now.timestamp()
    candidates: list[dict] = []
    errors: list[str] = []

    def rss_text(block: str, name: str) -> str:
        match = re.search(
            rf"<{name}(?:\s[^>]*)?>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</{name}>",
            block,
            re.S,
        )
        if not match:
            return ""
        value = H.unescape(match.group(1))
        value = re.sub(r"<[^>]+>", " ", value)
        return re.sub(r"\s+", " ", value).strip()

    try:
        # 구글 뉴스는 분 단위 when 필터를 지원하지 않아 1시간 범위로 받은 뒤
        # 정확한 발행 시각으로 최근 30분 이내 기사만 남긴다.
        query = urllib.parse.quote(f"속보 when:{BREAKING_QUERY_WINDOW}")
        xml = http_get(GNEWS_SEARCH_URL.format(query=query), decode="utf-8", timeout=12)
        for block in re.findall(r"<item>(.*?)</item>", xml, re.S):
            raw_title = rss_text(block, "title")
            link = rss_text(block, "link")
            pub_date = rss_text(block, "pubDate")
            source = rss_text(block, "source")
            if not raw_title or not link:
                continue
            if not re.search(r"속보|긴급|급보|\[\s*\d보\s*\]", raw_title):
                continue
            title = raw_title
            if source and title.endswith(" - " + source):
                title = title[: -(len(source) + 3)].rstrip()
            else:
                title = re.sub(r"\s+-\s+[^-]{2,30}$", "", title).rstrip()
            title = _clean_breaking_headline(title)
            if len(title) < 4:
                continue
            published_ts = 0.0
            try:
                dt = parsedate_to_datetime(pub_date)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=datetime.timezone.utc)
                published_ts = dt.timestamp()
            except Exception:
                continue
            age = now_ts - published_ts
            if age > BREAKING_MAX_AGE_SECONDS or age < -300:
                continue
            if _is_blocked_url(link) or _is_blocked_title(raw_title):
                continue
            tokens = extract_key_tokens(title)
            if not tokens:
                continue
            candidates.append(
                {
                    "title": title,
                    "link": link,
                    "source": source,
                    "publishedTs": published_ts,
                    "tokens": tokens,
                }
            )
    except Exception as exc:
        errors.append(f"gnews: {str(exc)[:120]}")

    candidates.sort(key=lambda item: (-float(item["publishedTs"]), item["title"]))
    selected: list[dict] = []
    selected_titles: list[str] = []
    for candidate in candidates:
        if any(
            issues_similar_tokens(candidate["tokens"], prev["tokens"])
            or titles_match(candidate["title"], prev["title"])
            for prev in selected
        ):
            continue
        selected.append(candidate)
        selected_titles.append(candidate["title"])
        selection_target = max(8, min(BREAKING_LIMIT_MAX + 3, resolved_limit + 3))
        if len(selected) >= selection_target:
            break

    def resolve_url(link: str) -> str:
        if _google_news_token(link):
            try:
                return decode_google_news_url(link, timeout=8)
            except Exception:
                return ""
        return link

    resolved: list[str] = []
    if selected:
        with ThreadPoolExecutor(max_workers=min(8, len(selected))) as executor:
            resolved = list(executor.map(resolve_url, [c["link"] for c in selected]))

    items: list[dict] = []
    seen_titles: list[str] = []
    for candidate, original_url in zip(selected, resolved):
        if not original_url or not original_url.startswith(("http://", "https://")):
            continue
        if _is_blocked_url(original_url):
            continue
        dt = datetime.datetime.fromtimestamp(
            float(candidate["publishedTs"]), tz=datetime.timezone.utc
        ).astimezone(now_kst().tzinfo)
        items.append(
            {
                "title": candidate["title"],
                "url": original_url,
                "source": candidate["source"],
                "publishedAt": dt.isoformat(timespec="seconds"),
            }
        )
        seen_titles.append(candidate["title"])
        if len(items) >= resolved_limit:
            break


    if not items and errors and not candidates:
        raise RuntimeError(" / ".join(errors))
    return items[:resolved_limit]


# ---------------------------------------------------------------- collectors
def fetch_zum() -> list[dict]:
    page = http_get(ZUM_URL)
    trends = extract_json_array(page, "issueTrends")
    if not trends:
        # 구형/축소 페이지 폴백: 정규식으로 직접 긁기
        trends = []
        for m in re.finditer(
            r'"keyword":"([^"]+)","rank":(\d+)(?:,"state":"([^"]+)")?,"delta":(-?\d+)',
            page,
        ):
            trends.append(
                {
                    "keyword": m.group(1),
                    "rank": int(m.group(2)),
                    "state": m.group(3) or "STEADY",
                    "delta": int(m.group(4)),
                }
            )
    issues = []
    for o in trends:
        kw = clean(o.get("keyword", ""))
        if not kw:
            continue
        card = o.get("card") or {}
        news = o.get("news") or []
        issues.append(
            {
                "keyword": kw,
                "rank": int(o.get("rank") or 0),
                "state": (o.get("state") or "STEADY").upper(),
                "delta": int(o.get("delta") or 0),
                "title": clean(card.get("title") or ""),
                "summary": clean(card.get("summary") or ""),
                "news": [clean_title(n.get("title", "")) for n in news[:3] if n.get("title")],
            }
        )
    if not issues:
        raise RuntimeError("Zum 이슈를 파싱하지 못했습니다")
    return issues


def fetch_naver() -> list[dict]:
    page = http_get(NAVER_URL, decode="euc-kr")
    rows = []
    for m in re.finditer(
        r'<a href="(https://n\.news\.naver\.com/article/[^"]+)"[^>]*class="list_title[^"]*"[^>]*>(.*?)</a>',
        page,
        re.S,
    ):
        title = clean(H.unescape(re.sub(r"<[^>]+>", "", m.group(2))))
        if title:
            rows.append({"title": title, "url": H.unescape(m.group(1))})
    if len(rows) < 5:
        # 구조가 바뀌었을 때는 기존처럼 제목만이라도 확보한다.
        titles = re.findall(r'class="list_tit[^>]*>\s*([^<]{4,160})', page)
        if len(titles) < 5:
            titles = re.findall(r'class="[^"]*list_tit[^"]*"[^>]*>\s*([^<]{4,160})', page)
        rows.extend({"title": t, "url": ""} for t in titles)
    return uniq_docs(rows, 40)


def fetch_nate() -> list[str]:
    today = now_kst()
    for delta in (0, 1):
        date = (today - datetime.timedelta(days=delta)).strftime("%Y%m%d")
        page = http_get(NATE_URL.format(date=date), decode="euc-kr")
        titles = re.findall(r'class="[^"]*tit[^"]*"[^>]*>([^<]{6,140})<', page)
        out = uniq_titles(titles, 30)
        if len(out) >= 5:
            return out
    return []


def fetch_gnews() -> list[dict]:
    page = http_get(GNEWS_URL)
    rows = []
    for block in re.findall(r"<item>(.*?)</item>", page, re.S):
        tm = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", block, re.S)
        lm = re.search(r"<link>(.*?)</link>", block, re.S)
        if not tm:
            continue
        title = clean(tm.group(1))
        if not title or title == "Google 뉴스":
            continue
        if _is_blocked_title(title):
            continue
        title = re.sub(r"\s+-\s+[^-]{2,24}$", "", title)  # 끝 언론사명 제거
        url = H.unescape(lm.group(1).strip()) if lm else ""
        if _is_blocked_url(url):
            continue
        rows.append({"title": title, "url": url})
    return uniq_docs(rows, 40)


def fetch_msn() -> list[dict]:
    """MSN 뉴스 상단 기사 목록. MSN 공개 피드 API에서 제목/URL/대표 이미지/언론사를 읽는다."""
    params = {
        "query": "topstories",
        "ocid": "anaheim-ntp-bn",
        "apikey": MSN_FEED_APIKEY,
        "market": "ko-kr",
        "$top": "40",
    }
    url = MSN_FEED_URL + "?" + urllib.parse.urlencode(params)
    try:
        payload = json.loads(http_get(url, decode="utf-8", timeout=10))
    except Exception:
        return []

    rows = []
    seen_urls = set()

    def add_card(card):
        if not isinstance(card, dict) or card.get("type") != "article":
            return
        title = clean_title(card.get("title", ""))
        article_url = clean(card.get("url", ""))
        if not title or not article_url or "/ar-" not in article_url:
            return
        if article_url in seen_urls:
            return
        seen_urls.add(article_url)
        images = card.get("images") or []
        image = ""
        if images and isinstance(images[0], dict):
            image = clean(images[0].get("url", ""))
        provider = clean((card.get("provider") or {}).get("name", ""))
        rows.append({"title": title, "url": article_url, "image": image, "provider": provider})

    for item in payload.get("value", []) if isinstance(payload, dict) else []:
        add_card(item)
        for sub in item.get("subCards", []) if isinstance(item, dict) else []:
            add_card(sub)

    return uniq_docs(rows, 40)


_search_article_cache: dict[str, dict | None] = {}
_title_article_cache: dict[str, dict | None] = {}


def _fetch_articles_from_naver(keyword: str, limit: int = 1) -> list[dict]:
    """네이버 뉴스 검색 결과에서 실제 기사 링크/제목 후보를 찾는다."""
    try:
        page = http_get(
            NAVER_NEWS_SEARCH_URL.format(query=urllib.parse.quote(keyword)),
            decode="utf-8",
            timeout=8,
        )
    except Exception:
        return []
    seen: set[str] = set()
    out: list[dict] = []
    for m in re.finditer(
        r'<a[^>]+href="(https://n\.news\.naver\.com/(?:mnews/)?article/[^"]+)"[^>]*>(.*?)</a>',
        page,
        re.S,
    ):
        url = H.unescape(m.group(1)).split("#", 1)[0]
        if _is_blocked_url(url) or url in seen:
            continue
        raw = clean(H.unescape(re.sub(r"<[^>]+>", " ", m.group(2))))
        title = raw.replace("네이버뉴스", " ").replace("새 창 열림", " ").strip()
        title = re.sub(r"\s+", " ", title)
        if len(title) < 4:
            continue
        if not _text_matches_issue(keyword, keyword, candidate_title=title):
            continue
        seen.add(url)
        out.append({"title": title[:160], "url": url, "urlSource": "naver"})
        if len(out) >= limit:
            break
    return out


def _fetch_article_from_naver(keyword: str) -> dict | None:
    hits = _fetch_articles_from_naver(keyword, limit=1)
    return hits[0] if hits else None


def _fallback_article_matches(
    item_title: str, keyword: str, candidate_title: str
) -> bool:
    """대체 기사가 현재 대표 기사 제목과도 같은 기사인지 추가 검증한다."""
    if not _text_matches_issue(
        item_title, keyword, candidate_title=candidate_title
    ):
        return False
    old = clean(str(item_title or ""))
    kw = clean(str(keyword or ""))
    ct = clean(str(candidate_title or ""))
    if not old or not ct:
        return False
    if kw and titles_match(old, kw):
        return True
    old_tokens = extract_key_tokens(old)
    ct_tokens = extract_key_tokens(ct)
    if old_tokens and ct_tokens and issues_similar_tokens(old_tokens, ct_tokens):
        return True
    return titles_match(old, ct)


def enrich_missing_images_via_naver(
    items: list[dict], search_items: list[dict], budget: float = 15
) -> int:
    """이미지가 없는 항목에 이미지를 보완한다.

    - 기사 URL이 있는 항목: 반드시 그 URL의 원문 페이지만 다시 확인한다.
      (다른 검색 결과의 이미지를 붙이지 않는다)
    - URL이 없는 트렌드 항목: 제목/키워드와 검증된 기사 후보를 찾은 경우에만
      기사 URL·제목·이미지를 한 세트로 함께 채운다.
    """
    cache = _load_image_cache()
    changed = False
    targets = [
        it
        for it in list(items or []) + list(search_items or [])
        if not str(it.get("image") or "").startswith(("http://", "https://"))
    ]
    deadline = time.time() + max(1.0, float(budget))

    def verified_image(entry: dict) -> str:
        image = clean(str(entry.get("image") or ""))
        if (
            image.startswith(("http://", "https://"))
            and not _looks_like_logo(image)
            and entry.get("verified") is True
            and int(entry.get("version") or 0) >= IMAGE_CACHE_VERSION
        ):
            return image
        return ""

    def apply_entry(item: dict, url: str, entry: dict) -> bool:
        image = verified_image(entry)
        if not image:
            return False
        item["image"] = image
        item.pop("imageOrigin", None)
        publisher = clean(str(entry.get("publisher") or ""))
        if publisher.startswith(("http://", "https://")) and not _is_blocked_url(publisher):
            item["originalUrl"] = publisher
        else:
            item.pop("originalUrl", None)
        return True

    for item in targets:
        if time.time() > deadline:
            break
        own_url = clean(str(item.get("url") or ""))
        if own_url.startswith(("http://", "https://")) and not _is_blocked_url(own_url):
            cached_entry = cache.get(own_url) or {}
            hint_title = clean(str(item.get("title") or item.get("keyword") or ""))
            cached_page_title = clean(str(cached_entry.get("pageTitle") or ""))
            use_cache = bool(cached_entry)
            if use_cache:
                cached_image = str(cached_entry.get("image") or "")
                if not (
                    cached_image.startswith(("http://", "https://"))
                    and cached_entry.get("verified") is True
                    and int(cached_entry.get("version") or 0)
                    >= IMAGE_CACHE_VERSION
                    and time.time() - float(cached_entry.get("at") or 0)
                    < IMAGE_CACHE_TTL
                ):
                    use_cache = False
            if (
                use_cache
                and hint_title
                and cached_page_title
                and not (
                    titles_match(hint_title, cached_page_title)
                    or _text_matches_issue(
                        hint_title, "", candidate_title=cached_page_title
                    )
                )
            ):
                use_cache = False
            entry = resolve_article_image(
                own_url, cached_entry if use_cache else {}
            )
            cache[own_url] = entry
            changed = True
            if apply_entry(item, own_url, entry):
                item.pop("imageProvider", None)
            continue

        keyword = clean(str(item.get("keyword") or ""))
        item_title = clean(str(item.get("title") or ""))
        search_query = keyword or item_title
        if not search_query:
            continue
        candidates = _fetch_articles_from_naver(search_query, limit=5)
        if not candidates:
            google_hit = fetch_article_for_keyword(search_query)
            if google_hit:
                candidates = [google_hit]
        for cand in candidates:
            if time.time() > deadline:
                break
            url = clean(str(cand.get("url") or ""))
            ctitle = clean(str(cand.get("title") or ""))
            if not url or _is_blocked_url(url) or not ctitle:
                continue
            if not _text_matches_issue(
                item_title or keyword, keyword, candidate_title=ctitle
            ):
                continue
            if (
                item_title
                and keyword
                and not titles_match(item_title, keyword)
                and not _fallback_article_matches(item_title, keyword, ctitle)
            ):
                continue
            entry = resolve_article_image(url, cache.get(url) or {})
            cache[url] = entry
            changed = True
            if not apply_entry(item, url, entry):
                continue
            item["imageProvider"] = "네이버 뉴스 검색"
            item["url"] = url
            item["urlSource"] = str(cand.get("urlSource") or "naver")
            if not item_title or titles_match(item_title, keyword):
                item["title"] = clean_title(ctitle)
            break

    if changed:
        _save_image_cache(cache)
    return sum(
        1
        for it in list(items or []) + list(search_items or [])
        if str(it.get("image") or "").startswith(("http://", "https://"))
    )


def _fallback_search_queries(keyword: str) -> list[str]:
    base = clean(str(keyword or ""))
    if not base:
        return []
    plain = re.sub(r"[^\w가-힣\s]", " ", base)
    plain = re.sub(r"\s+", " ", plain).strip()
    raw_words: list[str] = []
    for word in re.findall(r"[가-힣A-Za-z0-9]{2,}", plain):
        if word in raw_words:
            continue
        if not extract_key_tokens(word):
            continue
        raw_words.append(word)
    queries: list[str] = []
    candidates = [base, plain]
    if raw_words:
        for other in raw_words[1:3]:
            candidates.append(f"{raw_words[0]} {other}")
        if len(raw_words) >= 3:
            candidates.append(f"{raw_words[1]} {raw_words[2]}")
        candidates.extend(raw_words[:4])
    for candidate in candidates:
        value = clean(candidate)
        if value and value not in queries:
            queries.append(value)
    return queries[:8]


def _clear_content_cache_errors(urls: list[str]) -> None:
    cache = _load_content_cache()
    changed = False
    for url in urls:
        url = str(url or "").strip()
        if not url:
            continue
        entry = cache.get(url)
        if isinstance(entry, dict) and not entry.get("content") and entry.get("error"):
            cache.pop(url, None)
            changed = True
    if changed:
        _save_content_cache(cache)


def _repair_trend_article_fallbacks(
    search_items: list[dict], budget: float = 12
) -> int:
    """본문/이미지를 못 구한 검색 이슈에 접근 가능한 관련 기사를 다시 연결한다."""
    targets = [
        it
        for it in (search_items or [])
        if isinstance(it, dict)
        and clean(str(it.get("keyword") or ""))
        and (
            not str(it.get("image") or "").startswith(("http://", "https://"))
            or len(clean(str(it.get("content") or ""))) < 120
        )
    ]
    if not targets:
        return 0
    content_cache = _load_content_cache()
    image_cache = _load_image_cache()
    changed = False
    repaired = 0
    deadline = time.time() + max(1.0, float(budget))

    for item in targets:
        if time.time() > deadline:
            break
        keyword = clean(str(item.get("keyword") or ""))
        keyword_tokens = extract_key_tokens(keyword)
        title = clean(str(item.get("title") or keyword))
        sources = set(str(s) for s in (item.get("sources") or []))
        trend_only = (
            not (sources & {"nate", "naver", "gnews"})
            or titles_match(title, keyword)
        )
        current_url = clean(str(item.get("url") or ""))
        seen_urls: set[str] = {current_url}
        chosen: dict | None = None

        for query in _fallback_search_queries(keyword):
            if chosen is not None or time.time() > deadline:
                break
            candidates = list(_fetch_articles_from_naver(query, limit=5))
            if not candidates:
                google_hit = fetch_article_for_keyword(query)
                if google_hit:
                    candidates = [google_hit]
            for cand in candidates:
                if time.time() > deadline:
                    break
                url = clean(str(cand.get("url") or ""))
                ctitle = clean(str(cand.get("title") or ""))
                if (
                    not url
                    or not ctitle
                    or url in seen_urls
                    or _is_blocked_url(url)
                ):
                    continue
                seen_urls.add(url)
                strict = _fallback_article_matches(title, keyword, ctitle)

                c_entry = content_cache.get(url) or {}
                if not c_entry.get("content") or c_entry.get("error"):
                    c_entry = resolve_article_content(url, {})
                else:
                    c_entry = resolve_article_content(url, c_entry)
                content_cache[url] = c_entry
                changed = True
                page_title = clean(str(c_entry.get("pageTitle") or ""))
                content = clean(str(c_entry.get("content") or ""))
                if not content:
                    continue

                if not strict:
                    if not trend_only or not keyword_tokens or not issues_similar_tokens(
                        keyword_tokens,
                        extract_key_tokens(ctitle) | extract_key_tokens(content),
                    ):
                        continue
                keyword_check = keyword if strict else ""
                if not (
                    _page_matches_issue(ctitle, keyword_check, page_title, content)
                    or _page_matches_issue(ctitle, "", page_title, content)
                ):
                    continue

                i_entry = image_cache.get(url) or {}
                if not str(i_entry.get("image") or "").startswith(("http://", "https://")):
                    i_entry = resolve_article_image(url, {})
                else:
                    i_entry = resolve_article_image(url, i_entry)
                image_cache[url] = i_entry
                changed = True
                image = clean(str(i_entry.get("image") or ""))
                if not (
                    image.startswith(("http://", "https://"))
                    and not _looks_like_logo(image)
                    and i_entry.get("verified") is True
                ):
                    continue
                image_title = clean(str(i_entry.get("pageTitle") or ""))
                if image_title and not (
                    titles_match(ctitle, image_title)
                    or _text_matches_issue(ctitle, "", candidate_title=image_title)
                ):
                    continue
                raw_videos = c_entry.get("videos")
                chosen = {
                    "url": url,
                    "title": ctitle,
                    "urlSource": str(cand.get("urlSource") or ""),
                    "content": content,
                    "contentSource": str(c_entry.get("contentOrigin") or "article"),
                    "sourceCategory": str(c_entry.get("sourceCategory") or ""),
                    "sourceCategoryLabel": str(c_entry.get("sourceCategoryLabel") or ""),
                    "sourceCategoryChecked": bool(c_entry.get("sourceCategoryChecked")),
                    "videos": [v for v in raw_videos if isinstance(v, dict)]
                    if isinstance(raw_videos, list)
                    else [],
                    "image": image,
                    "publisher": str(i_entry.get("publisher") or c_entry.get("publisher") or ""),
                }
                break

        if chosen is None:
            continue
        old_url = current_url
        alts = item.get("alt_urls") if isinstance(item.get("alt_urls"), list) else []
        alts = [
            str(a).strip()
            for a in alts
            if str(a).strip() and str(a).strip() != chosen["url"]
        ]
        if old_url and old_url != chosen["url"] and old_url not in alts:
            alts.append(old_url)
        item["alt_urls"] = alts
        item["url"] = chosen["url"]
        host = (urllib.parse.urlparse(chosen["url"]).hostname or "").lower()
        if chosen["urlSource"]:
            item["urlSource"] = chosen["urlSource"]
        elif "nate.com" in host:
            item["urlSource"] = "nate"
        elif "naver.com" in host:
            item["urlSource"] = "naver"
        elif "google.com" in host:
            item["urlSource"] = "gnews"
        item["title"] = clean_title(chosen["title"])
        item["content"] = chosen["content"]
        item["contentSource"] = chosen.get("contentSource") or "article"
        if chosen.get("sourceCategoryChecked"):
            item["sourceCategoryChecked"] = True
            if chosen.get("sourceCategory"):
                item["sourceCategory"] = chosen["sourceCategory"]
            else:
                item.pop("sourceCategory", None)
            if chosen.get("sourceCategoryLabel"):
                item["sourceCategoryLabel"] = chosen["sourceCategoryLabel"]
            else:
                item.pop("sourceCategoryLabel", None)
        if chosen.get("videos"):
            item["videos"] = chosen["videos"]
        else:
            item.pop("videos", None)
        item["image"] = chosen["image"]
        publisher = clean(chosen["publisher"])
        if publisher.startswith(("http://", "https://")) and not _is_blocked_url(publisher):
            item["originalUrl"] = publisher
        item.pop("summary", None)
        item.pop("imageOrigin", None)
        item["imageProvider"] = "네이버 뉴스 검색"
        repaired += 1

    if changed:
        _save_content_cache(content_cache)
        _save_image_cache(image_cache)
    return repaired

def fetch_article_for_keyword(keyword: str) -> dict | None:
    """URL이 없는 키워드에 대해 구글뉴스 → 네이버 뉴스 검색 순으로 실제 기사 링크를 보완한다."""
    key = clean(keyword)
    if not key:
        return None
    if key in _search_article_cache:
        return _search_article_cache[key]
    hit = None
    try:
        page = http_get(
            GNEWS_SEARCH_URL.format(query=urllib.parse.quote(key)),
            decode="utf-8",
            timeout=6,
        )
    except Exception:
        page = ""
    for block in re.findall(r"<item>(.*?)</item>", page, re.S)[:5]:
        tm = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", block, re.S)
        lm = re.search(r"<link>(.*?)</link>", block, re.S)
        if not tm or not lm:
            continue
        raw_title = clean(tm.group(1))
        if _is_blocked_title(raw_title):
            continue
        title = re.sub(r"\s+-\s+[^-]{2,24}$", "", raw_title)
        url = H.unescape(lm.group(1).strip())
        if _is_blocked_url(url):
            continue
        dm = re.search(r"<description>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</description>", block, re.S)
        snippet = clean(H.unescape(dm.group(1))) if dm else ""
        if title and url and _text_matches_issue(
            keyword, keyword, candidate_title=title, snippet=snippet
        ):
            hit = {"title": title, "url": url, "urlSource": "gnews"}
            break
    if hit is None:
        hit = _fetch_article_from_naver(key)
    _search_article_cache[key] = hit
    return hit


def fetch_article_for_title(title: str) -> dict | None:
    """URL이 없는 관련기사 제목으로 원문 후보를 찾는다. 제목이 비슷한 것만 채택."""
    wanted = clean_title(title)
    if len(wanted) < 8:
        return None
    key = "title:" + wanted
    if key in _title_article_cache:
        return _title_article_cache[key]
    try:
        page = http_get(
            GNEWS_SEARCH_URL.format(query=urllib.parse.quote(wanted)),
            decode="utf-8",
            timeout=8,
        )
    except Exception:
        return None
    best = None
    best_score = 0.0
    for block in re.findall(r"<item>(.*?)</item>", page, re.S)[:8]:
        tm = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", block, re.S)
        lm = re.search(r"<link>(.*?)</link>", block, re.S)
        if not tm or not lm:
            continue
        raw_title = clean(tm.group(1))
        if _is_blocked_title(raw_title):
            continue
        candidate = clean_title(re.sub(r"\s+-\s+[^-]{2,24}$", "", raw_title))
        url = H.unescape(lm.group(1).strip())
        if not candidate or not url or _is_blocked_url(url):
            continue
        score = SequenceMatcher(None, wanted, candidate).ratio()
        if wanted in candidate or candidate in wanted:
            score = max(score, 0.82)
        if score > best_score:
            best_score = score
            best = {"title": candidate, "url": url}
    hit = best if best and best_score >= 0.7 else None
    _title_article_cache[key] = hit
    return hit


def fetch_daum() -> list[str]:
    page = http_get(DAUM_URL)
    raw = re.findall(r'"title":"((?:[^"\\]|\\.){8,160})"', page)
    rows = []
    for t in raw:
        if "\\" in t:
            try:
                t = json.loads('"' + t + '"')
            except json.JSONDecodeError:
                pass
        t = clean(t)
        ko = sum(1 for c in t if "가" <= c <= "힣")
        if ko < len(t) * 0.3:
            continue
        rows.append(t)
    return uniq_titles(rows, 30)


SEARCH_SOURCE_WEIGHTS = {"daum": 1.0, "nate": 1.0, "google": 0.8, "naver": 0.7}
SEARCH_SOURCE_ORDER = {"daum": 0, "nate": 1, "google": 2, "naver": 3}


def momentum_score(state: str, delta: int) -> float:
    """급상승/하락 신호를 타일 크기용 점수로 변환."""
    if state == "NEW":
        return 12.0
    if delta > 0:
        return 10.0 + min(8, delta * 3)
    if delta < 0:
        return -min(8, abs(delta) * 2)
    if state == "RISING":
        return 8.0
    if state == "FALLING":
        return -4.0
    return 0.0


def compact_keyword(text: str) -> str:
    return re.sub(r"[^0-9a-z가-힣]", "", text.lower())


def keyword_tokens(text: str) -> set[str]:
    return set(re.findall(r"[가-힣]{2,}|[a-z]{2,}|[0-9]+", text.lower()))


def keyword_similarity(a: str, b: str) -> float:
    ca, cb = compact_keyword(a), compact_keyword(b)
    if not ca or not cb:
        return 0.0
    if ca == cb:
        return 1.0
    if min(len(ca), len(cb)) <= 3:
        return 0.0
    ratio = SequenceMatcher(None, ca, cb).ratio()
    ta, tb = keyword_tokens(a), keyword_tokens(b)
    overlap = 0.0
    if ta and tb:
        overlap = len(ta & tb) / min(len(ta), len(tb))
    return max(ratio, overlap)


def derive_naver_keyword(title: str) -> str:
    text = clean(title)
    first = re.split(r"[,，]", text)[0].strip()
    if 4 <= len(first) <= 24:
        text = first
    else:
        text = re.split(r"[·ㆍ|!?]", text)[0].strip()
    if len(text) > 28:
        cut = text[:28]
        space = cut.rfind(" ")
        text = cut[:space] if space >= 10 else cut
    return text.strip(" -—")


def derive_naver_news_keyword(title: str) -> str:
    """네이버 뉴스 많이 본 뉴스 제목에서 토픽 키워드(짧은 구)를 뽑는다."""
    text = clean(title)
    text = re.sub(r"^(?:\[[^\]]{1,16}\]\s*)+", "", text)
    text = re.sub(r"\s*\[[^\]]{1,16}\]\s*$", "", text)
    text = re.sub(r"\s*\((?:종합|속보|단독|영상)\)\s*$", "", text)
    text = (
        text.replace('"', " ")
        .replace("'", " ")
        .replace("“", " ")
        .replace("”", " ")
        .replace("‘", " ")
        .replace("’", " ")
    )
    parts = [
        clean(part).strip(" .,?!~·")
        for part in re.split(
            r"\.{2,}|…+|‥+|⋯+|·{2,}|:{1,2}|\s+-\s+|\|", text
        )
    ]
    parts = [
        part
        for part in parts
        if len(re.findall(r"[가-힣A-Za-z0-9]", part)) >= 4
    ]
    if not parts:
        parts = [clean(text)]
    best = max(parts, key=lambda part: min(len(part), 24))
    best = re.sub(r"\s+", " ", best).strip(" .,?!~·,")
    if len(best) > 22:
        cut = best[:22]
        space = cut.rfind(" ")
        best = cut[:space] if space >= 8 else cut
    return best.strip(" .,?!~·,")


def fetch_naver_proxy_trends() -> dict:
    """AI마스터의 네이버 뉴스 기반 이슈 키워드(공식 키워드이 아닌 재구성)."""
    page = http_get(NAVER_PROXY_URL, decode="utf-8")
    heading = re.search(
        r"<h2[^>]*>네이버에 검색할만한 실시간 검색어</h2>", page
    )
    if not heading:
        raise RuntimeError("네이버 이슈 키워드 영역을 찾지 못했습니다")
    section = page[heading.end() : heading.end() + 30000]
    ol = re.search(r"<ol[^>]*>(.*?)</ol>", section, re.S)
    if not ol:
        raise RuntimeError("네이버 이슈 키워드 목록을 찾지 못했습니다")
    items = []
    for li in re.findall(r"<li[^>]*>(.*?)</li>", ol.group(1), re.S):
        rank_match = re.search(r"text-base font-bold[^>]*>(\d+)<", li)
        title_match = re.search(r"line-clamp-2 text-sm[^>]*>([^<]+)<", li)
        if not (rank_match and title_match):
            continue
        title = clean(H.unescape(title_match.group(1)))
        keyword = derive_naver_keyword(title)
        if not keyword:
            continue
        move = re.search(r'aria-label="(상승|하락|동일|신규)"', li)
        state = {
            "상승": "RISING",
            "하락": "FALLING",
            "신규": "NEW",
        }.get(move.group(1) if move else "", "STEADY")
        link = re.search(r'href="([^"]+)"', li)
        items.append(
            {
                "rank": int(rank_match.group(1)),
                "keyword": keyword,
                "title": title,
                "url": H.unescape(link.group(1)) if link else "",
                "state": state,
                "delta": 0,
                "status": "",
            }
        )
    items.sort(key=lambda x: x["rank"])
    items = items[:10]
    if not items:
        raise RuntimeError("네이버 이슈 키워드가 비어 있습니다")
    return {
        "source": "naver",
        "sourceName": "네이버 뉴스 이슈",
        "updatedAt": now_kst().isoformat(timespec="seconds"),
        "items": items,
    }


def combine_search(sources: list[dict]) -> dict:
    """여러 플랫폼 검색순위를 키워드 기준으로 묶어 통합 순위를 만든다."""
    entries = []
    for source in sources:
        if not source:
            continue
        src = source.get("source", "")
        for item in source.get("items", []):
            keyword = clean(item.get("keyword", ""))
            try:
                rank = int(item.get("rank") or 0)
            except (TypeError, ValueError):
                rank = 0
            if not keyword or rank <= 0:
                continue
            entries.append(
                {
                    "source": src,
                    "rank": rank,
                    "keyword": keyword,
                    "title": clean(item.get("title", "")),
                    "url": clean(item.get("url", "")),
                    "state": item.get("state", "STEADY"),
                    "delta": int(item.get("delta") or 0),
                    "traffic": clean(item.get("traffic", "")),
                }
            )
    entries.sort(key=lambda e: (e["rank"], SEARCH_SOURCE_ORDER.get(e["source"], 9)))
    clusters: list[dict] = []
    for entry in entries:
        best, best_sim = None, 0.0
        for cluster in clusters:
            sim = keyword_similarity(entry["keyword"], cluster["keyword"])
            if sim > best_sim:
                best, best_sim = cluster, sim
        if best is not None and best_sim >= 0.62:
            best["members"].append(entry)
        else:
            clusters.append({"keyword": entry["keyword"], "members": [entry]})

    combined = []
    for cluster in clusters:
        members = cluster["members"]
        by_source: dict[str, dict] = {}
        for entry in members:
            src = entry["source"]
            if src not in by_source or entry["rank"] < by_source[src]["rank"]:
                by_source[src] = entry
        display = min(
            members,
            key=lambda e: (e["rank"], SEARCH_SOURCE_ORDER.get(e["source"], 9)),
        )
        titled = [e for e in members if e.get("title")]
        title_entry = min(
            titled,
            key=lambda e: (e["rank"], SEARCH_SOURCE_ORDER.get(e["source"], 9)),
        ) if titled else display
        url_entry = next((e for e in members if e.get("url") and e["source"] == "naver"), None)
        if url_entry is None:
            url_entry = next((e for e in members if e.get("url")), None)
        # 제목과 URL은 반드시 같은 기사 항목에서 함께 가져온다.
        if url_entry is not None and url_entry.get("title"):
            title_entry = url_entry
        base = sum(
            (11 - entry["rank"]) * SEARCH_SOURCE_WEIGHTS.get(src, 1.0)
            for src, entry in by_source.items()
        )
        base += 4 * (len(by_source) - 1)
        momentum = sum(
            momentum_score(entry["state"], entry["delta"])
            for entry in by_source.values()
        )
        score = base * 1.6 + momentum
        source_ranks = {
            src: entry["rank"]
            for src, entry in sorted(
                by_source.items(), key=lambda kv: SEARCH_SOURCE_ORDER.get(kv[0], 9)
            )
        }
        combined.append(
            {
                "keyword": display["keyword"],
                "title": title_entry.get("title") or display["keyword"],
                "url": url_entry.get("url", "") if url_entry else "",
                "urlSource": url_entry.get("source", "") if url_entry else "",
                "state": display["state"],
                "delta": display["delta"],
                "traffic": display.get("traffic", ""),
                "sources": list(source_ranks.keys()),
                "sourceRanks": source_ranks,
                "score": round(score, 2),
                "_best_rank": display["rank"],
            }
        )

    combined.sort(key=lambda x: (-x["score"], x["_best_rank"], -len(x["sources"])))
    _, search_limit = get_inventory_limits()
    # 차단 도메인 제외 후에도 설정 갯수를 채우기 위해 여유분을 함께 둔다
    items = combined[: search_limit + 5]
    for rank, item in enumerate(items, 1):
        item["rank"] = rank
        item.pop("_best_rank", None)
    updated_values = [
        source.get("updatedAt")
        for source in sources
        if source and source.get("updatedAt")
    ]
    return {
        "source": "combined",
        "sourceName": "다음 · 네이트 · 구글 · 네이버 통합",
        "updatedAt": max(updated_values) if updated_values else None,
        "items": items,
    }


def fetch_google_trends() -> dict:
    """구글 트렌드 급상승 검색어 RSS (한국, 상위 10개)."""
    xml = http_get(GOOGLE_TRENDS_URL, decode="utf-8")
    root = ET.fromstring(xml)
    ns = {"ht": "https://trends.google.com/trending/rss"}
    items = []
    first_pub = ""
    for item in root.findall("./channel/item"):
        keyword = clean(item.findtext("title") or "")
        if not keyword or not readable_trend_keyword(keyword):
            continue
        traffic = clean(item.findtext("ht:approx_traffic", namespaces=ns) or "")
        news_title = ""
        news_url = ""
        for news_item in item.findall("ht:news_item", ns):
            candidate_title = clean(
                news_item.findtext("ht:news_item_title", namespaces=ns) or ""
            )
            candidate_url = clean(
                news_item.findtext("ht:news_item_url", namespaces=ns) or ""
            )
            if (
                candidate_title
                and candidate_url
                and trend_news_matches_keyword(keyword, candidate_title)
            ):
                news_title, news_url = candidate_title, candidate_url
                break
        pub = item.findtext("pubDate") or ""
        if not first_pub:
            first_pub = pub
        items.append(
            {
                "rank": len(items) + 1,
                "keyword": keyword,
                "title": news_title or keyword,
                "url": news_url,
                "traffic": traffic,
                "state": "STEADY",
                "delta": 0,
                "status": "",
            }
        )
        if len(items) >= 10:
            break
    if not items:
        raise RuntimeError("구글 트렌드 검색어를 파싱하지 못했습니다")
    updated = now_kst()
    if first_pub:
        try:
            updated = parsedate_to_datetime(first_pub).astimezone(now_kst().tzinfo)
        except (TypeError, ValueError):
            pass
    return {
        "source": "google",
        "sourceName": "구글 급상승 검색어",
        "updatedAt": updated.isoformat(timespec="seconds"),
        "items": items,
    }


def fetch_nate_trends() -> dict:
    """네이트 첫 화면의 '실시간 이슈 키워드' 상위 10개."""
    page = http_get(NATE_HOME_URL, decode="utf-8")
    ver_match = re.search(r"var verIssueKeyword\s*=\s*'([^']+)'", page)
    version = ver_match.group(1) if ver_match else ""
    url = NATE_KEYWORD_URL.format(version=version)
    text = http_get(url, decode="euc-kr")
    try:
        rows = json.loads(text)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"네이트 실시간 이슈 JSON 파싱 실패: {exc}")
    items = []
    for row in rows:
        if not isinstance(row, list) or len(row) < 5:
            continue
        try:
            rank = int(row[0])
        except (TypeError, ValueError):
            continue
        keyword = clean(row[4]) or clean(row[1])
        if not keyword:
            continue
        code = str(row[2] or "")
        try:
            amount = int(row[3] or 0)
        except (TypeError, ValueError):
            amount = 0
        state = {"s": "STEADY", "+": "RISING", "-": "FALLING", "n": "NEW"}.get(
            code, "STEADY"
        )
        delta = amount if code == "+" else (-amount if code == "-" else 0)
        items.append(
            {
                "rank": rank,
                "keyword": keyword,
                "title": clean(row[1]),
                "state": state,
                "delta": delta,
                "status": code,
            }
        )
    items.sort(key=lambda x: x["rank"])
    items = items[:10]
    if not items:
        raise RuntimeError("네이트 실시간 이슈에 표시할 키워드가 없습니다")
    updated = now_kst()
    if version:
        try:
            updated = datetime.datetime.strptime(version, "%Y%m%d%H%M").replace(
                tzinfo=now_kst().tzinfo
            )
        except ValueError:
            pass
    return {
        "source": "nate",
        "sourceName": "네이트 실시간 이슈",
        "updatedAt": updated.isoformat(timespec="seconds"),
        "items": items,
    }


def fetch_daum_trends() -> dict:
    """다음 첫 화면의 '실시간 트렌드' 상위 10개 검색 키워드."""
    page = http_get(DAUM_TREND_URL, decode="utf-8")
    marker = page.find('"REALTIME_TREND_TOP"')
    if marker < 0:
        raise RuntimeError("다음 실시간 트렌드 영역을 찾지 못했습니다")
    section = page[marker : marker + 50000]
    arr = extract_json_array(section, "keywords")
    if not arr:
        raise RuntimeError("다음 실시간 트렌드 키워드를 파싱하지 못했습니다")
    updated = re.search(r'"updatedAt":"([^"]+)"', section)
    items = []
    seen = set()
    for obj in arr:
        keyword = clean(obj.get("keyword", ""))
        if not keyword or keyword in seen:
            continue
        seen.add(keyword)
        try:
            rank = int(obj.get("displayRank") or obj.get("rank") or 0)
        except (TypeError, ValueError):
            rank = 0
        if rank <= 0:
            continue
        status = str(obj.get("status") or "")
        items.append(
            {
                "rank": rank,
                "keyword": keyword,
                "state": "NEW" if status.lower() == "new" else "STEADY",
                "status": status,
            }
        )
    items.sort(key=lambda x: x["rank"])
    items = items[:10]
    if not items:
        raise RuntimeError("다음 실시간 트렌드에 표시할 키워드가 없습니다")
    return {
        "source": "daum",
        "sourceName": "다음 실시간 트렌드",
        "updatedAt": updated.group(1) if updated else now_kst().isoformat(timespec="seconds"),
        "items": items,
    }


# ---------------------------------------------------------------- matching
def compact(text: str) -> str:
    return re.sub(r"[^가-힣A-Za-z0-9]", "", text)


def bigrams(text: str) -> set[str]:
    c = compact(text)
    if not c:
        return set()
    if len(c) == 1:
        return {c}
    return {c[i : i + 2] for i in range(len(c) - 1)}


def build_idf(texts: list[str]) -> dict[str, float]:
    df: Counter[str] = Counter()
    for text in texts:
        df.update(bigrams(text))
    total = len(texts) + 1
    return {g: math.log((total + 1) / (c + 0.5)) + 0.15 for g, c in df.items()}


def weighted_vec(text: str, idf: dict[str, float], boost: float = 1.0) -> dict[str, float]:
    return {g: (idf.get(g, 0.15) * boost) for g in bigrams(text)}


def cosine(a: dict[str, float], b: dict[str, float]) -> float:
    if not a or not b:
        return 0.0
    dot = sum(w * b.get(g, 0.0) for g, w in a.items())
    if dot <= 0:
        return 0.0
    na = math.sqrt(sum(w * w for w in a.values()))
    nb = math.sqrt(sum(w * w for w in b.values()))
    return dot / (na * nb + 1e-9)


def match_docs(issues: list[dict], docs: list[dict], threshold: float = 0.14):
    """각 기사 제목을 가장 잘 맞는 줌 이슈 하나에만 배정한다."""
    texts = [i["keyword"] for i in issues] + [d["title"] for d in docs]
    idf = build_idf(texts)
    issue_vecs = []
    for issue in issues:
        # 키워드는 핵심 신호라 2배, 카드 제목은 보조 신호로 1배
        vec = weighted_vec(issue["keyword"], idf, 2.2)
        if issue["title"]:
            for g, w in weighted_vec(issue["title"], idf, 1.0).items():
                vec[g] = vec.get(g, 0.0) + w
        issue_vecs.append(vec)
    doc_vecs = [weighted_vec(d["title"], idf) for d in docs]

    matched: dict[int, list[dict]] = {i: [] for i in range(len(issues))}
    details = []
    for doc, dvec in zip(docs, doc_vecs):
        best_idx, best_sim = -1, 0.0
        for idx, ivec in enumerate(issue_vecs):
            sim = cosine(ivec, dvec)
            if sim > best_sim:
                best_idx, best_sim = idx, sim
        if best_idx >= 0 and best_sim >= threshold:
            matched[best_idx].append(doc)
            details.append((doc, issues[best_idx]["keyword"], best_sim))
    return matched, details


# ---------------------------------------------------------------- aggregation
def build_data(debug: bool = False, include_breaking: bool = True) -> dict:
    """5개 소스 병렬 수집 → 핵심어 클러스터링 → 점수화/정렬 → 쉬운 기사 생성."""
    hot_limit, search_limit = get_inventory_limits()
    category_limits = get_category_limits()
    selected_categories = {
        key for key, value in category_limits.items() if value > 0
    }
    total_limit = sum(category_limits.values())
    breaking_limit, breaking_interval = get_breaking_settings()
    errors: list[str] = []
    status: dict = {}
    tasks = {
        "nate": _fetch_nate_interest_news,
        "naver": _fetch_naver_press_ranking,
        "gnews": _fetch_gnews_ranking,
        "signal": _fetch_signal_trends,
        "gtrends": _fetch_google_trends_ranking,
    }
    if include_breaking:
        tasks["breaking"] = lambda: _fetch_breaking_news(limit=breaking_limit)
    results: dict[str, list[dict]] = {}
    with ThreadPoolExecutor(max_workers=len(tasks)) as executor:
        futures = {executor.submit(fn): key for key, fn in tasks.items()}
        for future in as_completed(futures):
            key = futures[future]
            try:
                rows = future.result()
                results[key] = rows
                status[key] = {"ok": True, "count": len(rows)}
            except Exception as exc:
                results[key] = []
                status[key] = {"ok": False, "count": 0, "error": str(exc)[:160]}
                errors.append(f"{key}: {exc}")

    if not any(results.values()):
        raise RuntimeError("5개 소스 수집 실패 — 기존 keywords.json 유지")

    news_entries: list[dict] = []
    for source in NEWS_SOURCE_ORDER:
        for raw in results.get(source) or []:
            title = clean_title(str(raw.get("title") or ""))
            url = clean(str(raw.get("url") or ""))
            if len(title) < 4 or not url or _is_blocked_url(url):
                continue
            tokens = extract_key_tokens(title)
            if not tokens:
                continue
            news_entries.append(
                {
                    "source": source,
                    "kind": "news",
                    "rank": int(raw.get("rank") or len(news_entries) + 1),
                    "title": title,
                    "url": url,
                    "outlet": clean(str(raw.get("outlet") or "")),
                    "tokens": tokens,
                }
            )

    signal_entries: list[dict] = []
    gtrend_entries: list[dict] = []
    for source, bucket in (("signal", signal_entries), ("gtrends", gtrend_entries)):
        for raw in results.get(source) or []:
            keyword = clean(str(raw.get("keyword") or ""))
            if not keyword or not readable_trend_keyword(keyword):
                continue
            title = clean_title(str(raw.get("title") or keyword))
            tokens = extract_key_tokens(keyword) or extract_key_tokens(title)
            if not tokens:
                continue
            bucket.append(
                {
                    "source": source,
                    "kind": "trend",
                    "rank": int(raw.get("rank") or len(bucket) + 1),
                    "keyword": keyword,
                    "title": title,
                    "url": clean(str(raw.get("url") or "")),
                    "outlet": "",
                    "traffic": str(raw.get("traffic") or ""),
                    "state": str(raw.get("state") or "STEADY"),
                    "delta": int(raw.get("delta") or 0),
                    "tokens": tokens,
                }
            )
    trend_entries = signal_entries + gtrend_entries
    breaking_items = (
        list(results.get("breaking") or [])[:breaking_limit]
        if include_breaking
        else None
    )

    # ---------- 뉴스 모드: 네이트 + 네이버 + 구글 뉴스 클러스터링/점수화 ----------
    news_clusters: list[dict] = []
    for members in cluster_entries(news_entries):
        if not members:
            continue
        rep = _representative_entry(members)
        if not rep:
            continue
        title = str(rep.get("title") or "")
        keyword = derive_short_keyword(title, 20)
        if not keyword:
            continue
        score, source_count, outlet_count, rank_bonus = _cluster_metrics(members)
        news_clusters.append(
            {
                "members": members,
                "keyword": keyword,
                "rep": rep,
                "score": score,
                "source_count": source_count,
                "rep_rank": int(rep.get("rank") or 9999),
            }
        )
    news_clusters.sort(
        key=lambda c: (
            -c["score"],
            -c["source_count"],
            c["rep_rank"],
            str(c["rep"].get("title") or ""),
        )
    )
    items: list[dict] = []
    selected_news_tokens: list[set[str]] = []
    used_news_keywords: set[str] = set()
    news_pool_limit = total_limit + INVENTORY_CANDIDATE_BUFFER
    news_pool_counts: dict[str, int] = defaultdict(int)
    for cluster in news_clusters:
        if len(items) >= news_pool_limit:
            break
        keyword = clean(str(cluster["keyword"]))
        norm_kw = re.sub(r"\s+", " ", keyword).lower()
        if not norm_kw or norm_kw in used_news_keywords:
            continue
        cluster_category = _cluster_category(
            keyword, cluster.get("rep"), cluster.get("members") or []
        )
        category_limit = category_limits.get(cluster_category, 0)
        if cluster_category not in selected_categories or category_limit <= 0:
            continue
        if news_pool_counts[cluster_category] >= category_limit + 2:
            continue
        tokens = set(cluster["rep"].get("tokens") or set())
        if any(issues_similar_tokens(tokens, prev) for prev in selected_news_tokens):
            continue
        item = _build_cluster_item(
            cluster["members"],
            keyword=keyword,
            mode="news",
            rep=cluster.get("rep"),
            category=cluster_category,
        )
        used_news_keywords.add(norm_kw)
        selected_news_tokens.append(tokens)
        news_pool_counts[cluster_category] += 1
        items.append(item)
    for rank, item in enumerate(items, 1):
        item["rank"] = rank

    # ---------- 실시간 검색 모드: 뉴스 3곳 + 시그널 + 구글 트렌드 5곳 클러스터링 ----------
    search_candidates: list[dict] = []
    for members in cluster_entries(news_entries + signal_entries + gtrend_entries):
        if not members:
            continue
        signal_members = sorted(
            [m for m in members if m.get("source") == "signal"],
            key=lambda m: int(m.get("rank") or 9999),
        )
        gtrend_members = sorted(
            [m for m in members if m.get("source") == "gtrends"],
            key=lambda m: int(m.get("rank") or 9999),
        )
        has_signal = bool(signal_members)
        has_gtrends = bool(gtrend_members)
        # 키워드은 실제 실시간 검색/트렌드 키워드가 있는 클러스터만 수집한다.
        if not has_signal and not has_gtrends:
            continue
        priority = 0 if (has_signal and has_gtrends) else (1 if (has_signal or has_gtrends) else 2)
        focus_sets = [
            set(m.get("tokens") or set())
            for m in members
            if m.get("kind") == "trend" and m.get("tokens")
        ]
        rep = _representative_entry(members, focus_token_sets=focus_sets)
        rep_title = str(rep.get("title") if rep else "")
        if signal_members:
            keyword = clean(str(signal_members[0].get("keyword") or ""))
        elif gtrend_members:
            keyword = clean(str(gtrend_members[0].get("keyword") or ""))
        else:
            keyword = ""
        if not keyword:
            keyword = derive_short_keyword(rep_title, 20)
        if not keyword:
            continue
        score, source_count, outlet_count, rank_bonus = _cluster_metrics(members)
        tokens = set(rep.get("tokens") or set()) if rep else set()
        if not tokens:
            tokens = extract_key_tokens(keyword)
        search_candidates.append(
            {
                "members": members,
                "keyword": keyword,
                "rep": rep,
                "score": score,
                "source_count": source_count,
                "priority": priority,
                "rep_rank": int((rep or {}).get("rank") or 9999),
                "tokens": tokens,
            }
        )
    search_candidates.sort(
        key=lambda c: (
            c["priority"],
            -c["source_count"],
            -c["score"],
            c["rep_rank"],
            c["keyword"],
        )
    )
    sc_items: list[dict] = []
    used_search_keywords: set[str] = set()
    selected_search_tokens: list[set[str]] = []
    search_pool_limit = search_limit + INVENTORY_CANDIDATE_BUFFER
    for candidate in search_candidates:
        if len(sc_items) >= search_pool_limit:
            break
        keyword = clean(str(candidate["keyword"]))
        norm_kw = re.sub(r"\s+", " ", keyword).lower()
        if not norm_kw or norm_kw in used_search_keywords:
            continue
        candidate_category = _cluster_category(
            keyword, candidate.get("rep"), candidate.get("members") or []
        )
        if candidate_category not in selected_categories:
            continue
        if any(issues_similar_tokens(candidate["tokens"], prev) for prev in selected_search_tokens):
            continue
        item = _build_cluster_item(
            candidate["members"],
            keyword=keyword,
            mode="search",
            rep=candidate.get("rep"),
            category=candidate_category,
        )
        item["rank"] = len(sc_items) + 1
        used_search_keywords.add(norm_kw)
        selected_search_tokens.append(candidate["tokens"])
        sc_items.append(item)

    updated = now_kst().isoformat(timespec="seconds")
    search_combined = {
        "source": "combined",
        "sourceName": "시그널 · 구글 트렌드 · 네이트 · 네이버 · 구글 뉴스 통합",
        "updatedAt": updated,
        "items": sc_items,
    }

    # 기존 DB에 같은 키워드/URL/유사 이슈가 있으면 그 기사는 갱신하지 않으므로
    # 새로 들어갈 후보만 본문·이미지·AI 원고를 생성한다.
    try:
        existing_rows_by_mode = load_existing_inventory_rows()
    except Exception:
        existing_rows_by_mode = {}

    def matching_valid_row(mode: str, item: dict) -> dict | None:
        rows = existing_rows_by_mode.get(mode) or []
        for row in rows:
            if not _row_has_valid_summary(row):
                continue
            row_data = row.get("data") if isinstance(row.get("data"), dict) else {}
            row_category = str(row_data.get("category") or "").strip()
            if row_category and row_category not in selected_categories:
                continue
            if candidate_matches_existing_row(item, row):
                return row
        return None

    def hydrate_preserved(mode: str, pool: list[dict]) -> set[int]:
        preserved_ids: set[int] = set()
        for candidate in pool:
            row = matching_valid_row(mode, candidate)
            if row is None:
                continue
            preserved_ids.add(id(candidate))
            data = row.get("data") if isinstance(row.get("data"), dict) else {}
            for key, value in data.items():
                if key not in ("keyword", "rank"):
                    candidate[key] = value
        return preserved_ids

    preserved_news_ids = hydrate_preserved("news", items)
    preserved_search_ids = hydrate_preserved("search", sc_items)

    enrich_news = [it for it in items if id(it) not in preserved_news_ids]
    enrich_search = [it for it in sc_items if id(it) not in preserved_search_ids]

    image_count = 0
    content_count = 0
    summary_count = 0
    if enrich_news or enrich_search:
        try:
            image_count = enrich_images(enrich_news, enrich_search)
        except Exception as exc:
            errors.append(f"images: {exc}")
        try:
            content_count = enrich_contents(enrich_news, enrich_search)
        except Exception as exc:
            errors.append(f"contents: {exc}")
            content_count = 0
        # 본문 보완 과정에서 대표 URL이 바뀐 항목은 새 URL의 이미지로 다시 맞춘다.
        try:
            image_count = max(
                image_count, enrich_images(enrich_news, enrich_search)
            )
        except Exception as exc:
            errors.append(f"images refresh: {exc}")

        missing_news = [
            it
            for it in enrich_news
            if len(clean(str(it.get("content") or ""))) < 120
        ]
        missing_search = [
            it
            for it in enrich_search
            if len(clean(str(it.get("content") or ""))) < 120
        ]
        for label, missing in (("news", missing_news), ("search", missing_search)):
            if not missing:
                continue
            for it in missing:
                old_url = clean(str(it.get("url") or ""))
                hit = _fetch_article_from_naver(
                    str(it.get("keyword") or "")
                ) or fetch_article_for_keyword(str(it.get("keyword") or ""))
                if not hit or not hit.get("url"):
                    continue
                if not _fallback_article_matches(
                    str(it.get("title") or ""),
                    str(it.get("keyword") or ""),
                    str(hit.get("title") or ""),
                ):
                    continue
                if old_url and old_url != hit["url"]:
                    alts = it.get("alt_urls") if isinstance(it.get("alt_urls"), list) else []
                    if old_url not in alts:
                        alts.append(old_url)
                    it["alt_urls"] = alts
                    # 대표 URL이 바뀌면 이전 URL에서 가져온 이미지/본문/원문주소는 버린다.
                    it["image"] = ""
                    it.pop("imageProvider", None)
                    it.pop("imageOrigin", None)
                    it.pop("originalUrl", None)
                    it.pop("summary", None)
                if old_url != hit["url"]:
                    it.pop("content", None)
                it["url"] = hit["url"]
                it["urlSource"] = hit.get("urlSource", "naver")
                it["title"] = clean_title(
                    str(hit.get("title") or it.get("title") or it.get("keyword") or "")
                )
            retry_urls: list[str] = []
            for it in missing:
                for key in ("url", "originalUrl"):
                    value = str(it.get(key) or "").strip()
                    if value:
                        retry_urls.append(value)
                for alt_url in it.get("alt_urls") or []:
                    if isinstance(alt_url, str) and alt_url.strip():
                        retry_urls.append(alt_url.strip())
            _clear_content_cache_errors(retry_urls)
            try:
                if label == "search":
                    enrich_images([], missing, budget=12)
                    content_count += enrich_contents([], missing, budget=12)
                else:
                    image_count = max(
                        image_count, enrich_images(missing, [], budget=12)
                    )
                    content_count += enrich_contents(missing, [], budget=12)
            except Exception as exc:
                errors.append(f"{label} fallback: {exc}")

        try:
            _repair_trend_article_fallbacks(enrich_search, budget=12)
        except Exception as exc:
            errors.append(f"trend article repair: {exc}")

        try:
            image_count = max(
                image_count,
                enrich_missing_images_via_naver(enrich_news, enrich_search),
            )
        except Exception as exc:
            errors.append(f"naver image fallback: {exc}")

        try:
            summary_count = summarize_contents(enrich_news, enrich_search)
        except Exception as exc:
            errors.append(f"summaries: {exc}")
            summary_count = 0

    # 원문 기사 페이지에 표시된 섹션/카테고리를 우선 사용하고,
    # 원문에서 확인할 수 없을 때만 키워드 기반 분류로 보완한다.
    try:
        enrich_source_categories(list(items) + list(sc_items), budget=10)
    except Exception as exc:
        errors.append(f"source categories: {exc}")

    for pool in (items, sc_items):
        for item in pool:
            source_category = str(item.get("sourceCategory") or "").strip()
            if source_category:
                source_category = _collapse_category(source_category)
            if source_category in CATEGORY_KEYS:
                refined_category = source_category
                item["categorySource"] = "source"
            else:
                refined_category = _collapse_category(categorize_item(item))
                item["categorySource"] = "heuristic"
            item["category"] = refined_category
            item["categoryLabel"] = CATEGORY_LABELS.get(refined_category, "기타")

    # AI 본문 요약이 없는 기사(원문 없음/메타 설명만 있음/요약 실패)는 이슈에서 제외한다.
    # 여유 후보까지 남겨 두어 기존 행과의 중복 매칭/정리 후에도 정원을 채울 수 있게 한다.
    def cap_by_category(pool: list[dict]) -> list[dict]:
        counts: dict[str, int] = defaultdict(int)
        capped: list[dict] = []
        for it in pool:
            if not _has_valid_ai_summary(it):
                continue
            category = str(it.get("category") or "etc").strip()
            limit_value = category_limits.get(category, 0)
            if category not in selected_categories or limit_value <= 0:
                continue
            if counts[category] >= limit_value:
                continue
            counts[category] += 1
            capped.append(it)
        return capped

    items = cap_by_category(items)
    sc_items = [
        it
        for it in sc_items
        if _has_valid_ai_summary(it)
        and str(it.get("category") or "").strip() in selected_categories
    ][:search_limit]

    # 카테고리별로 수집한 항목 중 주요뉴스 갯수만큼 주요뉴스를 선별한다.
    def hot_sort_key(item: dict) -> tuple:
        try:
            score = float(item.get("score") or 0)
        except (TypeError, ValueError):
            score = 0.0
        sources = item.get("sources")
        source_count = len(sources) if isinstance(sources, list) else 0
        try:
            rank = int(item.get("rank") or 999)
        except (TypeError, ValueError):
            rank = 999
        return (-score, -source_count, rank)

    hot_ranked = sorted(items, key=hot_sort_key)[:hot_limit]
    hot_ids = {id(item) for item in hot_ranked}
    hot_ranks = {id(item): idx for idx, item in enumerate(hot_ranked, 1)}
    for item in items:
        item["hot"] = id(item) in hot_ids
        item["hotRank"] = hot_ranks.get(id(item))

    for rank, item in enumerate(items, 1):
        item["rank"] = rank
    for rank, item in enumerate(sc_items, 1):
        item["rank"] = rank
    search_combined["items"] = sc_items

    if debug:
        print(
            f"[crawl] news={len(news_entries)} trends={len(trend_entries)} "
            f"news_clusters={len(news_clusters)} search_clusters={len(search_candidates)}"
        )

    stats = {
        "docs": len(news_entries) + len(trend_entries),
        "issues": len(news_clusters),
        "topics": min(len(items), total_limit),
        "hot": min(len(hot_ranked), hot_limit),
        "matched": sum(1 for c in news_clusters if c["source_count"] >= 2),
        "search": min(len(sc_items), search_limit),
        "images": image_count,
        "contents": content_count,
        "summaries": summary_count,
    }
    if include_breaking:
        stats["breaking"] = len(breaking_items or [])
    result = {
        "updatedAt": updated,
        "source": "네이트 관심뉴스 × 네이버 언론사별 랭킹 × 구글 뉴스 KR",
        "sourceNames": SOURCE_NAMES,
        "items": items,
        "search": search_combined,
        "searchCombined": search_combined,
        "breakingSettings": {
            "limit": breaking_limit,
            "interval": breaking_interval,
        },
        "categoryLimits": category_limits,
        "crawlCategories": [
            key for key in CATEGORY_KEYS if key in selected_categories
        ],
        "stats": stats,
        "sourceStatus": status,
        "errors": errors,
    }
    if include_breaking:
        result["breaking"] = breaking_items or []
        result["breakingUpdatedAt"] = updated
    return result

def _load_local_env() -> None:
    env_file = BASE_DIR / ".env.local"
    if not env_file.exists():
        return
    try:
        for raw_line in env_file.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        pass


def _supabase_config() -> tuple[str, str]:
    _load_local_env()
    url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
        or ""
    ).strip().rstrip("/")
    key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or os.environ.get("SUPABASE_SECRET_KEY")
        or ""
    ).strip()
    return url, key


def _clamp_inventory_limit(value: object, default: int) -> int:
    if isinstance(value, bool):
        return default
    try:
        n = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(INVENTORY_MIN, min(INVENTORY_MAX, n))


def _clamp_category_limit(value: object, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        n = int(str(value).strip())
    except (TypeError, ValueError):
        return default
    return max(CATEGORY_LIMIT_MIN, n)


def normalize_category_limits(
    value: object, *, fallback: dict[str, int] | None = None
) -> dict[str, int]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            value = None
    base = dict(fallback or DEFAULT_CATEGORY_LIMITS)
    if not isinstance(value, dict):
        return base
    parsed: dict[str, int] = {}
    for key in CATEGORY_KEYS:
        if key in value:
            parsed[key] = _clamp_category_limit(value.get(key), 0)
        else:
            parsed[key] = 0
    legacy_sum = sum(
        _clamp_category_limit(value.get(key), 0)
        for key in MERGED_TO_ETC_KEYS
        if key in value
    )
    if legacy_sum:
        parsed["etc"] = parsed.get("etc", 0) + legacy_sum
    if sum(parsed.values()) <= 0:
        return base
    return parsed


def set_category_limits(limits: object) -> dict[str, int]:
    """운영툴 GUI에서 설정한 카테고리별 수집 갯수를 현재 프로세스에 적용한다."""
    global _RUNTIME_CATEGORY_LIMITS, _RUNTIME_CRAWL_CATEGORIES
    normalized = normalize_category_limits(limits)
    _RUNTIME_CATEGORY_LIMITS = normalized
    _RUNTIME_CRAWL_CATEGORIES = {
        key for key, value in normalized.items() if value > 0
    }
    return dict(normalized)


def get_category_limits() -> dict[str, int]:
    """운영툴이 저장한 카테고리별 갯수(inventory_state.meta.categoryLimits)를 읽는다."""
    global _RUNTIME_CATEGORY_LIMITS
    if _RUNTIME_CATEGORY_LIMITS is not None:
        return dict(_RUNTIME_CATEGORY_LIMITS)
    limits = dict(DEFAULT_CATEGORY_LIMITS)
    url, key = _supabase_config()
    if url and key:
        try:
            rows = _supabase_request(
                url,
                key,
                "/rest/v1/inventory_state?id=eq.1&select=meta",
            )
            if isinstance(rows, list) and rows and isinstance(rows[0], dict):
                meta = rows[0].get("meta")
                if isinstance(meta, dict) and "categoryLimits" in meta:
                    limits = normalize_category_limits(meta.get("categoryLimits"))
        except Exception as exc:
            print(
                f"[supabase] category limits read failed, using defaults: {exc}",
                file=sys.stderr,
                flush=True,
            )
    _RUNTIME_CATEGORY_LIMITS = limits
    return dict(_RUNTIME_CATEGORY_LIMITS)


def set_inventory_limits(news_limit: object, search_limit: object) -> tuple[int, int]:
    """운영툴 GUI에서 설정한 주요뉴스/키워드 갯수를 현재 프로세스 한도로 적용한다."""
    global _RUNTIME_LIMITS
    _RUNTIME_LIMITS = (
        _clamp_inventory_limit(news_limit, DEFAULT_NEWS_LIMIT),
        _clamp_inventory_limit(search_limit, DEFAULT_SEARCH_LIMIT),
    )
    return _RUNTIME_LIMITS


def get_inventory_limits() -> tuple[int, int]:
    """운영툴이 저장한 주요뉴스/키워드 갯수(app_settings 10~30)를 읽는다."""
    global _RUNTIME_LIMITS
    if _RUNTIME_LIMITS is not None:
        return _RUNTIME_LIMITS
    news_limit = DEFAULT_NEWS_LIMIT
    search_limit = DEFAULT_SEARCH_LIMIT
    url, key = _supabase_config()
    if url and key:
        try:
            rows = _supabase_request(
                url,
                key,
                "/rest/v1/app_settings?id=eq.1&select=news_limit,search_limit",
            )
            if isinstance(rows, list) and rows and isinstance(rows[0], dict):
                row = rows[0]
                news_limit = _clamp_inventory_limit(
                    row.get("news_limit"), DEFAULT_NEWS_LIMIT
                )
                search_limit = _clamp_inventory_limit(
                    row.get("search_limit"), DEFAULT_SEARCH_LIMIT
                )
        except Exception as exc:
            print(
                f"[supabase] limits read failed, using "
                f"{DEFAULT_NEWS_LIMIT}/{DEFAULT_SEARCH_LIMIT}: {exc}",
                file=sys.stderr,
                flush=True,
            )
    _RUNTIME_LIMITS = (news_limit, search_limit)
    return _RUNTIME_LIMITS


def normalize_crawl_categories(value: object) -> list[str]:
    """크롤링할 카테고리 목록을 정리한다. 비어 있거나 잘못되면 전체 카테고리."""
    if isinstance(value, str):
        raw = [part.strip() for part in value.split(",")]
    elif isinstance(value, (list, tuple, set)):
        raw = [str(part).strip() for part in value]
    else:
        raw = []
    selected = set(raw)
    normalized = [key for key in CATEGORY_KEYS if key in selected]
    return normalized or list(CATEGORY_KEYS)


def set_crawl_categories(categories: object) -> list[str]:
    """운영툴에서 선택한 크롤링 카테고리를 현재 프로세스에 적용한다."""
    global _RUNTIME_CRAWL_CATEGORIES
    normalized = normalize_crawl_categories(categories)
    _RUNTIME_CRAWL_CATEGORIES = set(normalized)
    return normalized


def get_crawl_categories() -> set[str]:
    """카테고리별 수집 갯수가 1개 이상인 카테고리 집합."""
    return {
        key for key, value in get_category_limits().items() if value > 0
    }


def _supabase_request(
    url: str,
    key: str,
    path_and_query: str,
    method: str = "GET",
    payload: object | None = None,
    timeout: int = 20,
) -> object | None:
    headers = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Accept": "application/json",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if method == "POST":
        headers["Prefer"] = "resolution=merge-duplicates,return=minimal"
    elif method in ("DELETE", "PATCH"):
        headers["Prefer"] = "return=minimal"
    req = urllib.request.Request(
        url + path_and_query, data=data, method=method, headers=headers
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if not (200 <= resp.status < 300):
            raise RuntimeError(f"HTTP {resp.status}")
        raw = resp.read()
        if not raw:
            return None
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            return None


def _inventory_urls(data: dict) -> set[str]:
    urls: set[str] = set()
    if not isinstance(data, dict):
        return urls
    for key in ("url", "originalUrl"):
        value = str(data.get(key) or "").strip()
        if value:
            urls.add(value)
    return urls

def _inventory_tokens(data: dict) -> set[str]:
    if not isinstance(data, dict):
        return set()
    return extract_key_tokens(str(data.get("title") or "")) | extract_key_tokens(
        str(data.get("keyword") or "")
    )


def candidate_matches_existing_row(item: dict, row: dict) -> bool:
    data = row.get("data") if isinstance(row.get("data"), dict) else {}
    row_keyword = str(row.get("keyword") or data.get("keyword") or "").strip()
    item_keyword = str(item.get("keyword") or "").strip()
    if (
        item_keyword
        and row_keyword
        and re.sub(r"\s+", " ", item_keyword).strip().lower()
        == re.sub(r"\s+", " ", row_keyword).strip().lower()
    ):
        return True
    item_urls = _inventory_urls(item)
    row_urls = _inventory_urls(data)
    if item_urls and row_urls and (item_urls & row_urls):
        return True
    item_tokens = _inventory_tokens(item)
    row_tokens = _inventory_tokens({**data, "keyword": row_keyword})
    if item_tokens and row_tokens and issues_similar_tokens(item_tokens, row_tokens):
        return True
    return False


def load_existing_inventory_rows() -> dict[str, list[dict]]:
    url, key = _supabase_config()
    if not url or not key:
        return {"news": [], "search": []}
    try:
        rows = _supabase_request(
            url,
            key,
            "/rest/v1/inventory_items?select=mode,keyword,position,rank,data,first_seen_at,updated_at",
        )
    except Exception:
        return {"news": [], "search": []}
    out: dict[str, list[dict]] = {"news": [], "search": []}
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and row.get("mode") in out:
                out[str(row["mode"])].append(row)
    return out


def _row_age_key(row: dict) -> tuple[str, str, int]:
    try:
        pos = int(row.get("position") or 0)
    except (TypeError, ValueError):
        pos = 0
    return (
        str(row.get("first_seen_at") or ""),
        str(row.get("updated_at") or ""),
        pos,
    )


def plan_inventory_sync(
    existing_rows: list[dict],
    items: list[dict],
    category_limits: object | None = None,
    *,
    total_limit: int | None = None,
) -> dict:
    """기존 DB 항목을 우선 보존하고 정원에 맞춰 새 항목을 배치한다.
    category_limits(dict)가 있으면 카테고리별 정원, total_limit만 있으면 전체 정원."""
    per_category = isinstance(category_limits, dict) and total_limit is None
    if per_category:
        limits = normalize_category_limits(category_limits)
        resolved_total = sum(limits.values())
    else:
        limits = {}
        resolved_total = max(
            0, min(INVENTORY_MAX, int(total_limit or 0))
        )

    all_rows = [
        row
        for row in (existing_rows or [])
        if isinstance(row, dict) and str(row.get("keyword") or "").strip()
    ]
    all_rows.sort(key=lambda row: int(row.get("position") or 0))

    matched_item_by_row: dict[int, dict] = {}

    def item_category(obj: dict) -> str:
        if not per_category:
            return "__all__"
        matched_item = matched_item_by_row.get(id(obj))
        if matched_item is not None:
            data = matched_item
        else:
            data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
        raw = str((data or {}).get("category") or "etc").strip()
        return raw if raw in CATEGORY_KEYS else "etc"

    def quota_for(category: str) -> int:
        if not per_category:
            return resolved_total
        return limits.get(category, 0)

    def row_valid(row: dict) -> bool:
        return _row_has_valid_summary(row)

    invalid_rows = [row for row in all_rows if not row_valid(row)]
    rows = [row for row in all_rows if row_valid(row)]

    matched_row_ids: set[int] = set()
    new_candidates: list[dict] = []
    accepted_tokens: list[set[str]] = []
    accepted_keywords: set[str] = set()
    accepted_urls: set[str] = set()
    for item in items or []:
        if not isinstance(item, dict):
            continue
        keyword = str(item.get("keyword") or "").strip()
        if not keyword:
            continue
        category = item_category(item)
        if quota_for(category) <= 0:
            continue
        matched = False
        for row in rows:
            if candidate_matches_existing_row(item, row):
                matched = True
                matched_row_ids.add(id(row))
                matched_item_by_row.setdefault(id(row), item)
        if matched:
            continue
        if not _has_valid_ai_summary(item):
            continue
        norm_keyword = re.sub(r"\s+", " ", keyword).strip().lower()
        if norm_keyword in accepted_keywords:
            continue
        item_urls = _inventory_urls(item)
        if item_urls and (item_urls & accepted_urls):
            continue
        tokens = _inventory_tokens(item)
        if tokens and any(issues_similar_tokens(tokens, prev) for prev in accepted_tokens):
            continue
        accepted_keywords.add(norm_keyword)
        accepted_urls.update(item_urls)
        if tokens:
            accepted_tokens.append(tokens)
        new_candidates.append(item)

    matched_counts: dict[str, int] = defaultdict(int)
    kept_matched_ids: set[int] = set()
    for row in rows:
        row_id = id(row)
        if row_id not in matched_row_ids:
            continue
        category = item_category(row)
        quota = quota_for(category)
        if matched_counts[category] >= quota:
            continue
        matched_counts[category] += 1
        kept_matched_ids.add(row_id)
    matched_row_ids = kept_matched_ids

    chosen_new: list[dict] = []
    chosen_counts: dict[str, int] = defaultdict(int, matched_counts)
    for item in new_candidates:
        category = item_category(item)
        quota = quota_for(category)
        if chosen_counts[category] >= quota:
            continue
        chosen_new.append(item)
        chosen_counts[category] += 1

    unmatched_rows = [row for row in rows if id(row) not in matched_row_ids]
    unmatched_by_category: dict[str, list[dict]] = defaultdict(list)
    for row in unmatched_rows:
        unmatched_by_category[item_category(row)].append(row)
    new_by_category: dict[str, int] = defaultdict(int)
    for item in chosen_new:
        new_by_category[item_category(item)] += 1

    removed_unmatched_ids: set[int] = set()
    for category, rows_category in unmatched_by_category.items():
        quota = quota_for(category)
        allowed_unmatched = max(
            0,
            quota
            - matched_counts.get(category, 0)
            - new_by_category.get(category, 0),
        )
        excess = max(0, len(rows_category) - allowed_unmatched)
        for row in sorted(rows_category, key=_row_age_key)[:excess]:
            removed_unmatched_ids.add(id(row))

    removed_rows = list(invalid_rows) + [
        row for row in rows if id(row) in removed_unmatched_ids
    ]
    kept_rows = [
        row for row in rows if id(row) not in removed_unmatched_ids
    ]

    seen_positions: set[int] = set()
    safe_kept: list[dict] = []
    for row in sorted(
        kept_rows,
        key=lambda r: int(r.get("position") or 0)
        if str(r.get("position") or "").lstrip("-").isdigit()
        else 0,
    ):
        try:
            pos = int(row.get("position"))
        except (TypeError, ValueError):
            pos = -1
        if id(row) in matched_row_ids:
            if 0 <= pos < resolved_total:
                seen_positions.add(pos)
                safe_kept.append(row)
            else:
                removed_rows.append(row)
        elif 0 <= pos < resolved_total and pos not in seen_positions:
            seen_positions.add(pos)
            safe_kept.append(row)
        else:
            removed_rows.append(row)
    kept_rows = safe_kept

    open_positions = [pos for pos in range(resolved_total) if pos not in seen_positions]
    removed_by_pos: dict[int, dict] = {}
    for row in removed_rows:
        try:
            pos = int(row.get("position"))
        except (TypeError, ValueError):
            continue
        removed_by_pos.setdefault(pos, row)

    assignments: list[tuple[int, dict, dict | None]] = []
    for pos, item in zip(open_positions, chosen_new):
        assignments.append((pos, item, removed_by_pos.pop(pos, None)))

    metadata_updates: list[tuple[dict, dict]] = []
    for row in kept_rows:
        matched_item = matched_item_by_row.get(id(row))
        if matched_item is None:
            continue
        old_data = row.get("data") if isinstance(row.get("data"), dict) else {}
        rank_changed = False
        try:
            if int(row.get("rank") or 0) != int(matched_item.get("rank") or 0):
                rank_changed = True
        except (TypeError, ValueError):
            rank_changed = True
        if rank_changed or any(
            old_data.get(field) != matched_item.get(field)
            for field in (
                "category",
                "categoryLabel",
                "categorySource",
                "sourceCategory",
                "sourceCategoryChecked",
            )
        ):
            metadata_updates.append((row, matched_item))

    return {
        "kept_rows": kept_rows,
        "removed_rows": removed_rows,
        "assignments": assignments,
        "metadata_updates": metadata_updates,
    }


def _fetch_archived_ids(url: str, key: str, ids: list[str]) -> set[str]:
    """articles 테이블에 이미 저장된 기사 id 집합을 조회한다."""
    archived: set[str] = set()
    unique_ids = list(dict.fromkeys(ids))
    for start in range(0, len(unique_ids), 80):
        chunk = unique_ids[start : start + 80]
        rows = _supabase_request(
            url,
            key,
            f"/rest/v1/articles?select=id&id=in.({','.join(chunk)})",
        )
        if not isinstance(rows, list):
            continue
        for row in rows:
            if isinstance(row, dict) and row.get("id"):
                archived.add(str(row["id"]))
    return archived


def _archive_inventory_rows(
    url: str,
    key: str,
    mode: str,
    rows: list[dict],
    now_iso: str,
) -> int:
    """아직 articles에 없는 수집 기사를 아카이브에 영구 저장한다.
    저장에 실패하면 예외를 올려 인벤토리 삭제/교체가 진행되지 않게 한다."""
    payload: list[dict] = []
    seen: set[str] = set()
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        keyword = str(row.get("keyword") or "").strip()
        data = row.get("data") if isinstance(row.get("data"), dict) else None
        if not keyword or not isinstance(data, dict):
            continue
        body = str(
            data.get("aiSummary") or data.get("content") or data.get("summary") or ""
        ).strip()
        if not body:
            continue
        article_id = hashlib.sha1(
            f"{mode}:{keyword.lower()}".encode("utf-8")
        ).hexdigest()[:16]
        if article_id in seen:
            continue
        seen.add(article_id)
        snapshot = dict(data)
        snapshot["keyword"] = keyword
        payload.append(
            {
                "id": article_id,
                "mode": mode,
                "keyword": keyword,
                "data": snapshot,
                "first_seen_at": row.get("first_seen_at") or now_iso,
                "updated_at": now_iso,
            }
        )
    if not payload:
        return 0
    archived_ids = _fetch_archived_ids(
        url, key, [entry["id"] for entry in payload]
    )
    missing = [entry for entry in payload if entry["id"] not in archived_ids]
    if not missing:
        return 0
    _supabase_request(
        url,
        key,
        "/rest/v1/articles?on_conflict=id",
        method="POST",
        payload=missing,
    )
    return len(missing)


def _sync_inventory_mode(
    url: str,
    key: str,
    mode: str,
    items: list[dict],
    now_iso: str,
    category_limits: object | None = None,
    *,
    total_limit: int | None = None,
) -> tuple[int, int]:
    """한 모드 인벤토리를 동기화한다.
    기존 항목(같은 키워드/URL/유사 이슈)은 그대로 유지하고, 새 항목은 빈
    position에만 넣는다. 정원을 초과할 때만 가장 오래된 기존 항목을 정리한다."""
    existing_rows = _supabase_request(
        url,
        key,
        f"/rest/v1/inventory_items?mode=eq.{mode}"
        "&select=keyword,position,rank,data,first_seen_at,updated_at",
    )
    if not isinstance(existing_rows, list):
        existing_rows = []

    plan = plan_inventory_sync(
        existing_rows,
        items,
        category_limits,
        total_limit=total_limit,
    )

    # 인벤토리에서 빠지거나 다른 키워드로 교체되기 전에 현재 재고와 새로
    # 편성되는 기사를 모두 아카이브에 먼저 보존한다. 한 번 수집한 기사는
    # 인벤토리에서 사라져도 articles에 남아 검색·영구 링크로 열 수 있다.
    new_archive_rows = [
        {
            "keyword": str(item.get("keyword") or "").strip(),
            "data": dict(item),
        }
        for _position, item, _occupant in plan["assignments"]
    ]
    _archive_inventory_rows(
        url,
        key,
        mode,
        [*existing_rows, *new_archive_rows],
        now_iso,
    )

    upserts: list[dict] = []
    replacements = 0
    used_occupants: set[int] = set()

    # 기존 행의 카테고리/원문 섹션 메타데이터가 바뀐 경우 본문은 유지하고 메타만 갱신한다.
    for row, matched_item in plan.get("metadata_updates", []):
        old_keyword = str(row.get("keyword") or "").strip()
        if not old_keyword:
            continue
        updated_data = dict(row.get("data") or {})
        for field in (
            "category",
            "categoryLabel",
            "categorySource",
            "sourceCategory",
            "sourceCategoryChecked",
        ):
            value = matched_item.get(field)
            if value is None or value == "":
                updated_data.pop(field, None)
            else:
                updated_data[field] = value
        encoded = urllib.parse.quote(old_keyword, safe="")
        update_payload: dict = {"data": updated_data}
        try:
            rank_value = int(matched_item.get("rank"))
            update_payload["rank"] = rank_value
        except (TypeError, ValueError):
            pass
        try:
            _supabase_request(
                url,
                key,
                f"/rest/v1/inventory_items?mode=eq.{mode}&keyword=eq.{encoded}",
                method="PATCH",
                payload=update_payload,
            )
        except Exception:
            pass

    for position, item, occupant in plan["assignments"]:
        keyword = str(item.get("keyword") or "").strip()
        if not keyword:
            continue
        rank = item.get("rank")
        try:
            rank_int = int(rank) if rank is not None else position + 1
        except (TypeError, ValueError):
            rank_int = position + 1
        row_data = dict(item)
        row_data["keyword"] = keyword
        if occupant is not None:
            old_keyword = str(occupant.get("keyword") or "").strip()
            if old_keyword:
                encoded = urllib.parse.quote(old_keyword, safe="")
                try:
                    _supabase_request(
                        url,
                        key,
                        f"/rest/v1/inventory_items?mode=eq.{mode}&keyword=eq.{encoded}",
                        method="PATCH",
                        payload={
                            "keyword": keyword,
                            "position": position,
                            "rank": rank_int,
                            "data": row_data,
                            "first_seen_at": now_iso,
                            "updated_at": now_iso,
                        },
                    )
                    used_occupants.add(id(occupant))
                    replacements += 1
                    continue
                except Exception:
                    pass
        upserts.append(
            {
                "mode": mode,
                "keyword": keyword,
                "position": position,
                "rank": rank_int,
                "data": row_data,
                "updated_at": now_iso,
            }
        )

    if upserts:
        _supabase_request(
            url,
            key,
            "/rest/v1/inventory_items?on_conflict=mode,keyword",
            method="POST",
            payload=upserts,
        )
    deleted = 0
    to_delete: list[str] = []
    for row in plan["removed_rows"]:
        if id(row) in used_occupants:
            continue
        keyword = str(row.get("keyword") or "").strip()
        if not keyword:
            continue
        to_delete.append(keyword)
    for keyword in to_delete:
        encoded = urllib.parse.quote(keyword, safe="")
        _supabase_request(
            url,
            key,
            f"/rest/v1/inventory_items?mode=eq.{mode}&keyword=eq.{encoded}",
            method="DELETE",
        )
        deleted += 1
    return len(upserts) + replacements, deleted

def sync_breaking_news(
    limit: int | None = None, interval: int | None = None
) -> dict:
    """속보만 별도 주기로 수집해 inventory_state.meta에 반영한다."""
    stored_limit, stored_interval = get_breaking_settings()
    resolved_limit = _clamp_breaking_limit(
        limit if limit is not None else stored_limit
    )
    resolved_interval = _clamp_breaking_interval(
        interval if interval is not None else stored_interval
    )
    url, key = _supabase_config()
    if not url or not key:
        return {"ok": False, "error": "Supabase 설정(.env.local) 없음"}
    fetch_error = ""
    items: list[dict] = []
    try:
        items = _fetch_breaking_news(limit=resolved_limit)
    except Exception as exc:
        fetch_error = str(exc)[:200]
    now_utc = datetime.datetime.now(datetime.timezone.utc).isoformat()
    now_local = now_kst().isoformat(timespec="seconds")
    try:
        rows = _supabase_request(
            url, key, "/rest/v1/inventory_state?id=eq.1&select=meta"
        )
        meta: dict = {}
        if isinstance(rows, list) and rows and isinstance(rows[0], dict):
            existing = rows[0].get("meta")
            if isinstance(existing, dict):
                meta = dict(existing)
        meta["breakingSettings"] = {
            "limit": resolved_limit,
            "interval": resolved_interval,
        }
        status = dict(meta.get("sourceStatus") or {}) if isinstance(
            meta.get("sourceStatus"), dict
        ) else {}
        if fetch_error:
            status["breaking"] = {"ok": False, "count": 0, "error": fetch_error}
            meta["sourceStatus"] = status
            _supabase_request(
                url,
                key,
                "/rest/v1/inventory_state?id=eq.1",
                method="PATCH",
                payload={"meta": meta},
            )
            return {"ok": False, "count": 0, "error": fetch_error}
        meta["breaking"] = items
        meta["breakingUpdatedAt"] = now_local
        stats = dict(meta.get("stats") or {}) if isinstance(meta.get("stats"), dict) else {}
        stats["breaking"] = len(items)
        meta["stats"] = stats
        status["breaking"] = {"ok": True, "count": len(items)}
        meta["sourceStatus"] = status
        _supabase_request(
            url,
            key,
            "/rest/v1/inventory_state?id=eq.1",
            method="PATCH",
            payload={"meta": meta, "synced_at": now_utc},
        )
        return {
            "ok": True,
            "count": len(items),
            "items": items,
            "updatedAt": now_local,
            "limit": resolved_limit,
            "interval": resolved_interval,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


def sync_to_supabase(data: dict) -> dict:
    """주요뉴스/검색순위 항목을 항목별 인벤토리 행으로 동기화한다.
    기존 항목 중 변하지 않은 행은 건드리지 않고, 추가/변경/삭제된 항목만 반영한다."""
    url, key = _supabase_config()
    if not url or not key:
        return {"ok": False, "skipped": True, "error": "Supabase 설정(.env.local) 없음"}
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    try:
        news_items = data.get("items") or []
        search_block = data.get("searchCombined") or data.get("search") or {}
        search_items = (
            search_block.get("items") if isinstance(search_block, dict) else []
        ) or []
        search_updated = (
            search_block.get("updatedAt")
            if isinstance(search_block, dict)
            else None
        ) or data.get("updatedAt")

        hot_limit, search_limit = get_inventory_limits()
        category_limits = (
            normalize_category_limits(data.get("categoryLimits"))
            if data.get("categoryLimits") is not None
            else get_category_limits()
        )
        news_upserts, news_removed = _sync_inventory_mode(
            url, key, "news", news_items, now_iso, category_limits
        )
        search_upserts, search_removed = _sync_inventory_mode(
            url,
            key,
            "search",
            search_items,
            now_iso,
            total_limit=search_limit,
        )

        include_breaking = "breaking" in data
        existing_meta: dict = {}
        if not include_breaking:
            try:
                state_rows = _supabase_request(
                    url, key, "/rest/v1/inventory_state?id=eq.1&select=meta"
                )
                if (
                    isinstance(state_rows, list)
                    and state_rows
                    and isinstance(state_rows[0], dict)
                    and isinstance(state_rows[0].get("meta"), dict)
                ):
                    existing_meta = dict(state_rows[0]["meta"])
            except Exception:
                existing_meta = {}
        breaking_items = (
            data.get("breaking") or []
            if include_breaking
            else existing_meta.get("breaking") or []
        )
        stats = dict(data.get("stats") or {})
        if not include_breaking:
            old_stats = existing_meta.get("stats")
            if isinstance(old_stats, dict) and "breaking" in old_stats:
                stats["breaking"] = old_stats.get("breaking")
        source_status = dict(data.get("sourceStatus") or {})
        if not include_breaking:
            old_status = existing_meta.get("sourceStatus")
            if isinstance(old_status, dict) and "breaking" in old_status:
                source_status["breaking"] = old_status.get("breaking")
        breaking_settings = data.get("breakingSettings")
        if not isinstance(breaking_settings, dict):
            breaking_settings = existing_meta.get("breakingSettings")
        if not isinstance(breaking_settings, dict):
            limit, interval = get_breaking_settings()
            breaking_settings = {"limit": limit, "interval": interval}
        breaking_updated_at = (
            data.get("breakingUpdatedAt")
            if include_breaking
            else existing_meta.get("breakingUpdatedAt") or data.get("updatedAt")
        )
        crawl_categories = data.get("crawlCategories")
        if not isinstance(crawl_categories, list) or not crawl_categories:
            crawl_categories = existing_meta.get("crawlCategories")
        if not isinstance(crawl_categories, list) or not crawl_categories:
            crawl_categories = sorted(get_crawl_categories())
        meta = {
            "updatedAt": data.get("updatedAt"),
            "newsUpdatedAt": data.get("updatedAt"),
            "searchUpdatedAt": search_updated,
            "source": data.get("source"),
            "searchSource": (
                search_block.get("source")
                if isinstance(search_block, dict)
                else None
            ),
            "searchSourceName": (
                search_block.get("sourceName")
                if isinstance(search_block, dict)
                else None
            ),
            "sourceNames": data.get("sourceNames"),
            "breaking": breaking_items,
            "breakingUpdatedAt": breaking_updated_at,
            "breakingSettings": breaking_settings,
            "categoryLimits": category_limits,
            "crawlCategories": [
                key
                for key in CATEGORY_KEYS
                if category_limits.get(key, 0) > 0
            ],
            "stats": stats,
            "sourceStatus": source_status,
            "errors": data.get("errors"),
        }
        state_row = {
            "id": 1,
            "updated_at": data.get("updatedAt"),
            "news_updated_at": data.get("updatedAt"),
            "search_updated_at": search_updated,
            "meta": meta,
            "synced_at": now_iso,
        }
        _supabase_request(
            url,
            key,
            "/rest/v1/inventory_state?on_conflict=id",
            method="POST",
            payload=[state_row],
        )
        print(
            "[supabase] inventory synced "
            f"(news upsert {news_upserts}, delete {news_removed} / "
            f"search upsert {search_upserts}, delete {search_removed})",
            flush=True,
        )
        return {
            "ok": True,
            "news_upsert": news_upserts,
            "news_delete": news_removed,
            "search_upsert": search_upserts,
            "search_delete": search_removed,
        }
    except Exception as exc:
        print(
            f"[supabase] sync failed (keywords.json 유지): {exc}",
            file=sys.stderr,
            flush=True,
        )
        return {"ok": False, "error": str(exc)}


def save_data(data: dict, path: Path = OUT_FILE) -> dict:
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)
    return sync_to_supabase(data)


def main() -> int:
    if "--backfill-summaries" in sys.argv or "--refresh-summaries" in sys.argv:
        refresh = "--refresh-summaries" in sys.argv
        result = backfill_inventory_summaries(refresh=refresh)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get("ok") else 1
    debug = "--debug" in sys.argv
    if hasattr(signal, "SIGALRM"):
        def _deadline(signum, frame):
            print("기한 초과로 기존 파일 유지", file=sys.stderr, flush=True)
            os._exit(0)
        signal.signal(signal.SIGALRM, _deadline)
        signal.alarm(270)
    try:
        data = build_data(debug=debug)
    except Exception as exc:
        print(f"수집 실패: {exc}", file=sys.stderr)
        return 1
    finally:
        try:
            signal.alarm(0)
        except Exception:
            pass
    save_data(data)
    backfill_result = backfill_inventory_summaries()
    print(f"AI 요약 백필: {json.dumps(backfill_result, ensure_ascii=False)}")
    print(
        f"saved {data['stats']['topics']} topics + "
        f"{data['stats'].get('search', 0)} search ranks from {data['stats']['docs']} docs"
    )
    print(f"교차검증: {data['stats']['matched']}건 매칭 · errors={data['errors']}")
    for item in data["items"]:
        print(
            f"{item['rank']:2d}. [{item['agreement']}곳/{item['mentions']}건] "
            f"{item['keyword']} {item['sources']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
