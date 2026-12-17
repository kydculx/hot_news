#!/usr/bin/env python3
"""
대한민국 실시간 핫이슈 수집기.

줌(Zum) 실시간 이슈 30개를 기준 토픽으로 잡고,
네이버·네이트·구글뉴스·MSN·다음의 기사 제목을 대조해
여러 매체가 동시에 다룬 토픽을 상위로 올린다.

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
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed, TimeoutError as FutureTimeoutError
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
OUT_FILE = BASE_DIR / "keywords.json"
CONTENT_CACHE_FILE = BASE_DIR / "content_cache.json"
CONTENT_MAX_CHARS = 1000
CONTENT_CACHE_CHARS = 3000
CONTENT_CACHE_VERSION = 3
CONTENT_BUDGET_SECONDS = 12
CONTENT_CACHE_TTL = 7 * 24 * 60 * 60
CONTENT_ERROR_TTL = 60 * 60
SUMMARY_CACHE_FILE = BASE_DIR / "summary_cache.json"
SUMMARY_CACHE_VERSION = 6
SUMMARY_MAX_CHARS = 1400
SUMMARY_BUDGET_SECONDS = 180
SUMMARY_MAX_WORKERS = 3
SUMMARY_TIMEOUT_SECONDS = 60
DEFAULT_SUMMARY_MODELS = (
    ("opencode-go", "beam-contributor"),
    ("opencode-go", "iceman-contributor-free"),
    ("opencode", "deepseek-v4.1-flash-free"),
)
INVENTORY_MIN = 10
INVENTORY_MAX = 30
DEFAULT_NEWS_LIMIT = 15
DEFAULT_SEARCH_LIMIT = 15
_RUNTIME_LIMITS: tuple[int, int] | None = None
IMAGE_CACHE_FILE = BASE_DIR / "image_cache.json"
IMAGE_BUDGET_SECONDS = 10
IMAGE_NEGATIVE_TTL = 6 * 60 * 60
IMAGE_MAX_BYTES = 8_000_000

BLOCKED_DOMAINS = ("investing.com",)
SOURCE_ORDER = ["zum", "naver", "nate", "gnews", "msn", "daum"]
SOURCE_NAMES = {
    "zum": "Zum 실시간",
    "naver": "네이버 랭킹",
    "nate": "네이트 랭킹",
    "gnews": "구글뉴스 KR",
    "msn": "MSN 뉴스",
    "daum": "다음 뉴스",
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

# 먼저 매칭되는 카테고리가 우선순위를 갖는다 (동점일 때).
CATEGORY_ORDER = ["politics", "world", "tech", "culture", "economy", "society"]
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
    "society": """공항 군용기 제주공항""".split(),
}

ZUM_URL = "https://search.zum.com/search.zum?method=uni&option=accu&qm=f_typing.top&query="
NAVER_URL = "https://news.naver.com/main/ranking/popularDay.naver"
NATE_URL = "https://news.nate.com/rank/interest?sc=all&p=q&date={date}"
NATE_HOME_URL = "https://www.nate.com/"
NATE_KEYWORD_URL = "https://www.nate.com/js/data/jsonLiveKeywordDataV1.js?v={version}"
GNEWS_URL = "https://news.google.com/rss?hl=ko&gl=KR&ceid=KR:ko"
GNEWS_SEARCH_URL = "https://news.google.com/rss/search?q={query}&hl=ko&gl=KR&ceid=KR:ko"
NAVER_NEWS_SEARCH_URL = "https://m.search.naver.com/search.naver?where=m_news&query={query}"
MSN_FEED_URL = "https://assets.msn.com/service/news/feed"
MSN_FEED_APIKEY = "0QfOX3Vn51YCzitbLaRkTTBadtWpgTN8NZLW0C1SEM"
GOOGLE_TRENDS_URL = "https://trends.google.com/trending/rss?geo=KR&hl=ko"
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
    low = url.lower()
    if re.search(r"ogtag|navernews_\d+x\d+|/static\.news/image/news/", low):
        return True
    # 기사 사진이 아니라 방송사 기본 로고로 확인된 이미지
    if "imgnews.pstatic.net/image/449/2026/12/14/0000370689_001_" in low:
        return True
    return bool(re.search(
        r"(?:^|[/_.-])(logo|logos|default|placeholder|noimage|no-image|sprite|favicon|icon)(?:[/_.-]|$)",
        low,
    ))


def _image_url_ok(url: str, timeout: int = 4) -> bool:
    """이미지 URL이 실제로 열리는 이미지인지 가볍게 확인한다."""
    if not url.startswith(("http://", "https://")):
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
            ctype = (res.headers.get("Content-Type") or "").lower()
            return res.status in (200, 206) and not ctype.startswith("text/")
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
        if entry.get("verified") is True:
            entry.update(
                {"image": image, "origin": image, "at": now, "error": "", "verified": True}
            )
            return entry
        if _image_url_ok(image):
            entry.update(
                {"image": image, "origin": image, "at": now, "error": "", "verified": True}
            )
            return entry
        image = ""
        entry["image"] = ""
        entry.pop("origin", None)
    if entry.get("error") and now - float(entry.get("at") or 0) < IMAGE_NEGATIVE_TTL:
        return entry

    if "msn.com" in article_url:
        entry.update({"publisher": article_url, "image": "", "error": "msn feed image only", "at": now})
        return entry
    if _is_blocked_url(article_url):
        entry.update({"publisher": article_url, "image": "", "error": "blocked domain", "blocked": True, "at": now})
        return entry

    publisher = str(entry.get("publisher") or "")
    if not publisher:
        publisher = decode_google_news_url(article_url) if _google_news_token(article_url) else article_url
    if not publisher:
        entry.update({"publisher": "", "image": "", "error": "decode failed", "at": now})
        return entry
    if _is_blocked_url(publisher):
        entry.update({"publisher": publisher, "image": "", "error": "blocked domain", "blocked": True, "at": now})
        return entry

    try:
        html, final_url = _http_get_document(
            publisher,
            timeout=8,
            referer="https://news.google.com/" if _google_news_token(article_url) else None,
        )
        chosen = _pick_article_image(html, final_url)
        if chosen:
            entry.update(
                {
                    "image": chosen,
                    "origin": chosen,
                    "publisher": final_url,
                    "at": now,
                    "error": "",
                    "verified": True,
                }
            )
        else:
            entry.update({"publisher": final_url, "image": "", "error": "no image meta", "at": now})
        return entry
    except Exception as exc:
        entry.update({"publisher": publisher, "image": "", "error": str(exc)[:160], "at": now})
        return entry


def enrich_images(items: list[dict], search_items: list[dict], budget: float = IMAGE_BUDGET_SECONDS,
                  max_workers: int = 4) -> int:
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

    def add(obj) -> None:
        if not isinstance(obj, dict):
            return
        supplied = str(obj.get("image") or "")
        if supplied.startswith(("http://", "https://")) and not _looks_like_logo(supplied):
            return
        url = url_of(obj)
        if url and url not in seen:
            seen.add(url)
            tasks.append(url)

    for item in items or []:
        add(item)
    for item in search_items or []:
        add(item)
    for item in items or []:
        for related in (item.get("related") or [])[:4]:
            add(related)

    pending: list[str] = []
    now = time.time()
    for url in tasks:
        entry = cache.get(url) or {}
        image = str(entry.get("image") or "")
        if (
            image.startswith(("http://", "https://"))
            and not _looks_like_logo(image)
            and entry.get("verified") is True
        ):
            continue
        if (
            entry.get("error")
            and not image
            and now - float(entry.get("at") or 0) < IMAGE_NEGATIVE_TTL
        ):
            continue
        pending.append(url)

    if pending:
        deadline = time.time() + max(1.0, float(budget))
        executor = ThreadPoolExecutor(max_workers=max(1, int(max_workers)))
        futures = {
            executor.submit(resolve_article_image, url, cache.get(url) or {}): url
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
        supplied = str(obj.get("image") or "")
        sourced = supplied.startswith(("http://", "https://")) and not _looks_like_logo(supplied)
        entry = cache.get(url_of(obj)) or {}
        image = supplied if sourced else str(entry.get("image") or "")
        if image.startswith(("http://", "https://")) and not _looks_like_logo(image):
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
        elif sourced and "msn.com" in str(obj.get("url") or ""):
            obj["originalUrl"] = obj["url"]
        else:
            obj.pop("originalUrl", None)

    for item in items or []:
        attach(item)
        for related in (item.get("related") or []):
            attach(related)
    for item in search_items or []:
        attach(item)

    return sum(1 for item in (items or []) if item.get("image"))


# ---------------------------------------------------------------- article content
# 원문 기사에서 5줄 내외의 본문 발췌(content)를 뽑아 인벤토리 항목에 붙인다.
_BODY_ATTR_RE = re.compile(
    r"(articlebody|article-body|article_body|articlebodycontent|dic_area|"
    r"newsct_article|article-view|article_content|articlecontent|"
    r"news_view|view-content|articleBodyContents)",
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
    r"기사의\s*본문\s*내용은\s*이\s*글자크기|기사\s*이해를\s*돕기\s*위한|"
    r"요약\s*기술의\s*특성상|전체\s*맥락을\s*이해하기\s*위해서는|"
    r"기사\s*본문\s*전체보기를\s*권장|해당\s*언론사의\s*분류를|"
    r"글자\s*크기\s*설정\s*시|현재\s*관심이\s*높아지고\s*있는\s*키워드)",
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


def _extract_article_content(html: str) -> str:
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
    if containers:
        parts.append(containers[0])
    elif script_texts:
        parts.append(script_texts[0])
    elif paragraphs and not parser.saw_container:
        # 본문 컨테이너가 있었는데 비어 있다면 페이지 하단의 추천기사/안내 문구를
        # 본문으로 오인하지 않도록 paragraph fallback을 하지 않는다.
        parts.append(" ".join(paragraphs))

    combined = " ".join(parts).strip()
    if len(combined) < 80:
        for candidate in jsonld + ([meta] if meta else []):
            if len(candidate) >= 40 and candidate[:40] not in combined:
                combined = f"{combined} {candidate}".strip()
            if len(combined) >= 120:
                break
    if len(combined) < 60 and meta:
        combined = meta
    if not combined:
        return ""
    return _trim_content(combined, CONTENT_CACHE_CHARS)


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
    final_url = publisher
    last_error = ""
    for try_url in try_urls:
        try:
            html, final_url = _http_get_document(
                try_url,
                timeout=8,
                referer="https://news.google.com/" if _google_news_token(article_url) else None,
            )
            text = _extract_article_content(html)
            if text:
                break
        except Exception as exc:
            last_error = str(exc)[:160]
    if text:
        entry.update(
            {
                "publisher": final_url,
                "content": text,
                "error": "",
                "version": CONTENT_CACHE_VERSION,
                "at": now,
            }
        )
    else:
        entry.update(
            {
                "publisher": final_url or publisher,
                "content": "",
                "error": last_error or "no content",
                "version": CONTENT_CACHE_VERSION,
                "at": now,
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
    for obj in list(items or []) + list(search_items or []):
        if not isinstance(obj, dict):
            continue
        url = str(obj.get("originalUrl") or obj.get("url") or "").strip()
        if url.startswith(("http://", "https://")):
            targets.append((obj, url))

    now = time.time()
    pending: list[str] = []
    seen: set[str] = set()
    for url in {url for _, url in targets}:
        entry = cache.get(url) or {}
        content = str(entry.get("content") or "")
        if (
            content
            and entry.get("version") == CONTENT_CACHE_VERSION
            and now - float(entry.get("at") or 0) < CONTENT_CACHE_TTL
        ):
            continue
        if (
            entry.get("error")
            and not content
            and now - float(entry.get("at") or 0) < CONTENT_ERROR_TTL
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
            pending.append(url)

    if pending:
        deadline = time.time() + max(1.0, float(budget))
        executor = ThreadPoolExecutor(max_workers=max(1, int(max_workers)))
        futures = {
            executor.submit(resolve_article_content, url, cache.get(url) or {}): url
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

    # 1차 본문이 짧거나 비어 있으면 같은 이슈의 관련 기사 원문으로 보완
    fallback_map: dict[str, list[str]] = {}
    fallback_urls: list[str] = []
    seen_fb: set[str] = set()
    for obj, url in targets:
        primary = clean(str((cache.get(url) or {}).get("content") or ""))
        if len(primary) >= 160:
            continue
        obj_title = str(obj.get("title") or "")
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
            if rurl == url or "msn.com" in rurl:
                continue
            rel_urls.append(rurl)
            if len(rel_urls) >= 2:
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
        candidates = [str((cache.get(url) or {}).get("content") or "")]
        for rurl in fallback_map.get(url, []):
            candidates.append(str((cache.get(rurl) or {}).get("content") or ""))
        best = max((clean(c) for c in candidates), key=len, default="")
        content = _trim_content(best)
        summary = clean(str(obj.get("summary") or ""))
        if content and summary and len(content) < 130 and summary[:25] not in content:
            content = _trim_content(f"{summary} {content}")
        if content:
            obj["content"] = content
            count += 1
        elif summary:
            obj["content"] = _trim_content(summary)
            count += 1
        else:
            obj.pop("content", None)
    return count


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
    body = str(text or "").strip()[:1800]
    return (
        "너는 '쉬운뉴스'의 뉴스 편집자다. 아래 기사 제목과 본문만 근거로 자극적인 제목과 쉬운 요약을 만들어라.\n"
        "규칙:\n"
        "- 제목은 사람들이 클릭하고 싶을 만큼 자극적이고 호기심을 끄는 한국어 제목으로 새로 써라.\n"
        "- 제목은 반드시 기사 원래 제목과 본문의 핵심 사건·주제를 유지해야 한다. 본문 일부 세부 내용만 따로 떼어 전혀 다른 기사처럼 보이는 제목은 만들지 마라.\n"
        "- 제목은 30자 이내, 따옴표나 이모지 없이 한 줄로 작성해라.\n"
        "- 본문에 없는 사실을 왜곡하거나 만들어내지 마라.\n"
        "- 요약은 기사를 처음 접하는 사람에게 옆에서 차분히 설명해주듯이 자연스러운 말투로 작성해라.\n"
        "- '~습니다', '~입니다' 같은 딱딱한 보도문 말투를 반복하지 말고, '~해요', '~예요', '~는데요'처럼 옆 사람에게 이야기하듯 부드러운 존댓말을 사용해라.\n"
        "- 첫 문장은 '이 기사는 ~에 대한 내용이에요'처럼 무엇에 관한 기사인지 설명하는 한 문장으로 쓰고, 그 문장만 첫 문단으로 분리한 뒤 <br><br>로 빈 줄을 넣어라.\n"
        "- 첫 문단 다음부터 기사 본문 설명을 시작해라. 나머지 설명 문단은 2문장 내외로 짧게 나누고, 문단이 바뀔 때마다 <br><br>로 빈 줄을 넣어라.\n"
        "- 문장을 '~다. ~다.'처럼 짧고 딱딱하게 마구 끊지 말고, '그런데', '이 때문에', '여기서', '즉', '결국' 같은 연결 표현을 자연스럽게 사용해 문장이 매끄럽게 이어지도록 해라.\n"
        "- 뉴스 보도문처럼 사실만 나열하지 말고, 왜 중요한 일인지 어떤 의미인지 옆 사람에게 알려주듯 풀어서 설명해라.\n"
        "- 어려운 용어가 나오면 '쉽게 말하면 ~예요'처럼 쉬운 말로 바꿔서 설명해라.\n"
        "- 요약은 너무 짧지 않게 8~10문장, 약 500~700자 분량으로 작성해라.\n"
        "- 문단 안에서는 문장을 한 줄에 하나씩 기계적으로 끊지 말고 자연스럽게 이어서 작성해라.\n"
        "- 요약에서 핵심 키워드나 중요한 구절을 각 문단마다 최소 1개 이상, 전체 4~6개를 <mark> 태그로 감싸서 강조해라.\n"
        "- 강조가 앞부분에만 몰리지 않도록 시작·중간·끝 문단에 고르게 배치해라.\n"
        "- 요약 HTML 태그는 <mark>, <br>만 사용할 수 있다. <p>, <strong> 태그는 쓰지 마라.\n"
        "- 출력은 반드시 아래 형식으로만 작성해라. 코드블록, 설명, 머리말을 붙이지 마라.\n"
        "제목: <자극적인 제목>\n"
        "요약: <요약 HTML>\n\n"
        f"제목: {safe_title}\n본문: {body}"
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
    model_ref: dict[str, str] = {"providerID": provider, "id": model_id}
    variant = os.environ.get("OPENCODE_SUMMARY_VARIANT", "low").strip()
    if variant:
        model_ref["variant"] = variant
    payload = json.dumps(
        {
            "prompt": prompt,
            "model": model_ref,
        },
        ensure_ascii=False,
    )
    command = [
        binary,
        "api",
        "post",
        "/api/experimental/generate/text",
        "--data",
        payload,
    ]
    try:
        proc = subprocess.run(
            command,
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
    if proc.returncode != 0:
        raise RuntimeError(_error_text(stdout or stderr) or f"HTTP {proc.returncode}")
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


def _generate_summary_with_fallback(
    title: str, text: str, timeout: float
) -> tuple[str, str, str]:
    prompt = _build_summary_prompt(title, text)
    failures: list[str] = []
    for provider, model_id in _summary_models():
        try:
            raw = _call_opencode_generate(prompt, provider, model_id, timeout)
            ai_title, summary = _parse_ai_summary_payload(raw, title)
            if summary:
                return ai_title, summary, f"{provider}/{model_id}"
            failures.append(f"{provider}/{model_id}: 빈 응답")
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


def _highlight_terms(keyword: str, title: str) -> list[str]:
    source = f"{keyword or ''} {title or ''}"
    tokens = re.findall(r"[가-힣A-Za-z0-9]{2,}", source)
    terms: list[str] = []
    seen: set[str] = set()
    for token in tokens:
        if token in _HIGHLIGHT_STOPWORDS:
            continue
        key = token.lower()
        if key in seen:
            continue
        seen.add(key)
        terms.append(token)
    # 너무 긴 문장형 제목 토큰은 제외하고 핵심어 위주로 사용
    return [term for term in terms if len(term) <= 14][:10]


def _add_marks_to_paragraph(
    paragraph: str,
    terms: list[str],
    used_terms: set[str],
    max_marks: int = 2,
) -> tuple[str, int]:
    if "<mark>" in paragraph or max_marks <= 0:
        return paragraph, 0
    segments = re.split(r"(<[^>]+>)", paragraph)
    inside = [False] * len(segments)
    state = False
    for index, segment in enumerate(segments):
        if index % 2 == 1:
            lower = segment.lower()
            if re.match(r"</?(?:mark|strong)\b", lower):
                if lower.startswith("</"):
                    state = False
                elif not lower.endswith("/>"):
                    state = True
        else:
            inside[index] = state

    added = 0
    term_groups = [
        [term for term in terms if term not in used_terms],
        [term for term in terms if term in used_terms],
    ]
    for group in term_groups:
        if added >= max_marks:
            break
        if not group:
            continue
        for index, segment in enumerate(segments):
            if added >= max_marks:
                break
            if index % 2 == 1 or inside[index] or not segment.strip():
                continue
            candidates: list[tuple[int, int, str, int, int]] = []
            for term in group:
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
                parts.append(segment[last:seg_start])
                parts.append(f"<mark>{segment[seg_start:seg_end]}</mark>")
                last = seg_end
                used_terms.add(term)
                added += 1
            parts.append(segment[last:])
            segments[index] = "".join(parts)
    return "".join(segments), added


def _ensure_summary_highlights(summary: str, keyword: str, title: str) -> str:
    """각 문단에 <mark> 강조가 골고루 들어가도록 보장한다."""
    value = str(summary or "")
    if not value:
        return value
    terms = _highlight_terms(keyword, title)
    paragraphs = value.split("<br><br>")
    used_terms: set[str] = set()
    result: list[str] = []
    for paragraph in paragraphs:
        if "<mark>" in paragraph:
            result.append(paragraph)
            continue
        updated, added = _add_marks_to_paragraph(
            paragraph, terms, used_terms, max_marks=1
        )
        if added == 0:
            plain = re.sub(r"<[^>]+>", " ", paragraph)
            tokens = [
                token
                for token in re.findall(r"[가-힣A-Za-z0-9]{2,}", plain)
                if token not in _HIGHLIGHT_STOPWORDS
            ]
            tokens.sort(key=len, reverse=True)
            updated, added = _add_marks_to_paragraph(
                paragraph, tokens[:4], used_terms, max_marks=1
            )
        result.append(updated)
    return "<br><br>".join(result)


def _split_summary_sentences(text: str) -> list[str]:
    """따옴표 안의 느낌표/마침표는 문장 경계로 자르지 않고 문장을 분리한다."""
    sentences: list[str] = []
    buffer: list[str] = []
    quote: str | None = None
    index = 0
    while index < len(text):
        char = text[index]
        if char in "\"'":
            if quote == char:
                quote = None
            elif quote is None:
                quote = char
            buffer.append(char)
        elif char in "“‘":
            if quote is None:
                quote = char
            buffer.append(char)
        elif char in "”’":
            if quote in ("“", "‘"):
                quote = None
            buffer.append(char)
        else:
            buffer.append(char)
            if quote is None and char in ".!?":
                if index + 1 >= len(text) or text[index + 1].isspace():
                    sentence = "".join(buffer).strip()
                    if sentence:
                        sentences.append(sentence)
                    buffer = []
                    while index + 1 < len(text) and text[index + 1].isspace():
                        index += 1
        index += 1
    leftover = "".join(buffer).strip()
    if leftover:
        sentences.append(leftover)
    return sentences


def _format_summary_paragraphs(summary: str) -> str:
    """첫 도입 문장을 별도 문단으로 두고, 본문은 2문장 내외의 짧은 문단으로 나눈다."""
    value = str(summary or "")
    value = re.sub(r"(?:<br\s*/?>\s*)+", " ", value, flags=re.I)
    value = re.sub(r"\s+", " ", value).strip()
    if not value:
        return ""
    sentences = _split_summary_sentences(value)
    if len(sentences) <= 2:
        return value
    intro = ""
    body = sentences
    first_plain = re.sub(r"<[^>]+>", "", sentences[0]).strip()
    if re.match(r"^(?:이|이번)\s*기사는\b", first_plain):
        intro = sentences[0]
        body = sentences[1:]
    if not body:
        return intro
    groups = [
        " ".join(body[index : index + 2])
        for index in range(0, len(body), 2)
    ]
    paragraphs = ([intro] if intro else []) + groups
    return "<br><br>".join(paragraphs)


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
        if (
            obj_version >= SUMMARY_CACHE_VERSION
            and str(obj.get("aiSummary") or "").strip()
            and str(obj.get("aiTitle") or "").strip()
        ):
            stats["items"] += 1
            continue
        text = str(obj.get("content") or obj.get("summary") or "").strip()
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
        if not (
            isinstance(entry, dict)
            and entry.get("version") == SUMMARY_CACHE_VERSION
            and str(entry.get("summary") or "").strip()
            and str(entry.get("title") or "").strip()
        ):
            continue
        summary = str(entry.get("summary") or "").strip()
        ai_title = str(entry.get("title") or "").strip()
        obj["aiTitle"] = ai_title or str(obj.get("title") or obj.get("keyword") or "").strip()
        formatted = _format_summary_paragraphs(summary)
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
        if isinstance(obj, dict)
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
) -> dict:
    """이미 저장된 Supabase 인벤토리 행 중 aiSummary가 없는 항목을 백필한다."""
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
        if (
            data_version >= SUMMARY_CACHE_VERSION
            and str(data.get("aiSummary") or "").strip()
            and str(data.get("aiTitle") or "").strip()
        ):
            existing += 1
            continue
        copied = dict(data)
        if not str(copied.get("content") or copied.get("summary") or "").strip():
            keyword = str(copied.get("keyword") or row.get("keyword") or "").strip()
            hit = None
            if keyword:
                try:
                    hit = _fetch_article_from_naver(keyword)
                except Exception:
                    hit = None
            if hit and hit.get("url"):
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
        if (
            copied_version < SUMMARY_CACHE_VERSION
            or not str(copied.get("aiSummary") or "").strip()
            or not str(copied.get("aiTitle") or "").strip()
        ):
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


def categorize(*parts: str) -> str:
    text = " ".join(p for p in parts if p).lower()
    best, best_score = "etc", 0
    for category in CATEGORY_ORDER:
        score = sum(1 for word in CATEGORY_RULES[category] if word.lower() in text)
        score += 10 * sum(1 for word in CATEGORY_STRONG[category] if word.lower() in text)
        if score > best_score:
            best, best_score = category, score
    return best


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
        seen.add(url)
        out.append({"title": title[:160], "url": url, "urlSource": "naver"})
        if len(out) >= limit:
            break
    return out


def _fetch_article_from_naver(keyword: str) -> dict | None:
    hits = _fetch_articles_from_naver(keyword, limit=1)
    return hits[0] if hits else None


def enrich_missing_images_via_naver(
    items: list[dict], search_items: list[dict], budget: float = 15
) -> int:
    """이미지가 없는 항목은 네이버 뉴스 검색으로 기사를 찾아 대표 이미지를 연결."""
    cache = _load_image_cache()
    changed = False
    targets = [
        it
        for it in list(items or []) + list(search_items or [])
        if not str(it.get("image") or "").startswith(("http://", "https://"))
    ]
    deadline = time.time() + max(1.0, float(budget))
    for item in targets:
        if time.time() > deadline:
            break
        keyword = clean(str(item.get("keyword") or item.get("title") or ""))
        if not keyword:
            continue
        candidates = _fetch_articles_from_naver(keyword, limit=3)
        if not candidates:
            google_hit = fetch_article_for_keyword(keyword)
            if google_hit:
                candidates = [google_hit]
        for cand in candidates:
            url = str(cand.get("url") or "")
            if not url or _is_blocked_url(url):
                continue
            entry = resolve_article_image(url, cache.get(url) or {})
            cache[url] = entry
            changed = True
            image = str(entry.get("image") or "")
            if image.startswith(("http://", "https://")):
                item["image"] = image
                if not item.get("imageProvider"):
                    item["imageProvider"] = "네이버 뉴스 검색"
                if not item.get("url") and not item.get("originalUrl"):
                    item["url"] = url
                    item["urlSource"] = str(cand.get("urlSource") or "naver")
                if not item.get("originalUrl"):
                    publisher = str(entry.get("publisher") or "")
                    if publisher.startswith(("http://", "https://")) and not _is_blocked_url(publisher):
                        item["originalUrl"] = publisher
                break
            if time.time() > deadline:
                break
    if changed:
        _save_image_cache(cache)
    return sum(
        1
        for it in list(items or []) + list(search_items or [])
        if str(it.get("image") or "").startswith(("http://", "https://"))
    )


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
        if title and url:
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
    """AI마스터의 네이버 뉴스 기반 이슈 키워드(공식 실검이 아닌 재구성)."""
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
        if not keyword:
            continue
        # 해외 스포츠 검색어 등 비한글 항목은 한국어 대시보드에서 제외
        if not any("가" <= ch <= "힣" for ch in keyword):
            continue
        traffic = clean(item.findtext("ht:approx_traffic", namespaces=ns) or "")
        news_title = clean(item.findtext("ht:news_item/ht:news_item_title", namespaces=ns) or "")
        news_url = clean(item.findtext("ht:news_item/ht:news_item_url", namespaces=ns) or "")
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
def build_data(debug: bool = False) -> dict:
    get_inventory_limits()
    issues: list[dict] = []
    docs: list[dict] = []
    status = {}
    errors = []
    previous: dict = {}
    if OUT_FILE.exists():
        try:
            previous = json.loads(OUT_FILE.read_text(encoding="utf-8"))
        except Exception:
            previous = {}

    def _safe_fetch(pair):
        name, fn = pair
        try:
            return name, fn(), None
        except Exception as exc:  # 한 곳이 죽어도 나머지로 계속
            return name, None, exc

    fetchers = (("zum", fetch_zum), ("naver", fetch_naver), ("nate", fetch_nate),
                ("gnews", fetch_gnews), ("msn", fetch_msn), ("daum", fetch_daum))
    fetched: dict[str, tuple] = {}
    with ThreadPoolExecutor(max_workers=len(fetchers)) as ex:
        futs = {ex.submit(_safe_fetch, pair): pair[0] for pair in fetchers}
        for fut, fname in futs.items():
            try:
                _n, result, exc = fut.result(timeout=60)
            except FutureTimeoutError:
                result, exc = None, RuntimeError("60초 초과로 건너뜀")
            except Exception as exc:
                result = None
            fetched[fname] = (result, exc)
    for name, _fn in fetchers:
        result, exc = fetched.get(name, (None, RuntimeError("수집 안 됨")))
        try:
            if exc is not None:
                raise exc
            if name == "zum":
                issues = result
                status[name] = {"ok": True, "count": len(result)}
            else:
                for rank, row in enumerate(result, 1):
                    if isinstance(row, dict):
                        title = clean_title(row.get("title", ""))
                        url = clean(row.get("url", ""))
                        image = clean(row.get("image", ""))
                        provider = clean(row.get("provider", ""))
                    else:
                        title = clean_title(row)
                        url = ""
                        image = ""
                        provider = ""
                    if not title:
                        continue
                    docs.append({
                        "source": name,
                        "title": title,
                        "url": url,
                        "image": image,
                        "provider": provider,
                        "rank": rank,
                    })
                status[name] = {"ok": True, "count": len(result)}
        except Exception as exc:  # 한 곳이 죽어도 나머지로 계속
            errors.append(f"{name}: {exc}")
            status[name] = {"ok": False, "count": 0, "error": str(exc)}

    # Zum 실시간 이슈 + 네이버 뉴스 많이 본 뉴스 제목에서 뽑은 토픽을 함께 기준 토픽으로 사용
    for issue in issues:
        issue["_base"] = "zum"
    naver_base_count = 0
    seen_base_keywords = [str(i.get("keyword") or "") for i in issues]
    naver_docs = [d for d in docs if d.get("source") == "naver"]
    for naver_rank, doc in enumerate(naver_docs, 1):
        derived = derive_naver_news_keyword(str(doc.get("title") or ""))
        if len(derived) < 4:
            continue
        if any(
            keyword_similarity(derived, existing) >= 0.45
            for existing in seen_base_keywords
            if existing
        ):
            continue
        issues.append(
            {
                "keyword": derived,
                "rank": naver_rank,
                "state": "STEADY",
                "delta": 0,
                "title": doc.get("title") or derived,
                "summary": "",
                "news": [],
                "_base": "naver",
            }
        )
        seen_base_keywords.append(derived)
        naver_base_count += 1
    if naver_base_count:
        status["naver_base"] = {"ok": True, "count": naver_base_count}
    if not issues:
        raise RuntimeError("기준 소스(Zum/네이버) 수집 실패 — 기존 keywords.json 유지")

    matched, details = match_docs(issues, docs)
    if debug:
        print(f"[match] threshold matches: {len(details)} / {len(docs)}")
        for doc, kw, sim in sorted(details, key=lambda x: -x[2])[:10]:
            print(f"  {sim:.3f}  {kw}  <=  [{doc['source']}] {doc['title'][:60]}")

    items = []
    for idx, issue in enumerate(issues):
        ds = matched[idx]
        by_source: dict[str, list[dict]] = {}
        for d in ds:
            by_source.setdefault(d["source"], []).append(d)

        base_source = issue.get("_base", "zum")
        sources = [base_source] + [
            s for s in SOURCE_ORDER if s != base_source and s in by_source
        ]
        per_source_rank = {base_source: issue["rank"]}
        for source, source_docs in by_source.items():
            source_rank = min(d["rank"] for d in source_docs)
            if source in per_source_rank:
                per_source_rank[source] = min(per_source_rank[source], source_rank)
            else:
                per_source_rank[source] = source_rank

        mentions = 1 + len(ds) if base_source == "zum" else max(1, len(ds))
        agreement = len(sources)
        # 순위 + 교차/언급 + 급상승을 섞은 heat 점수
        if base_source == "naver":
            rank_heat = max(0, 41 - issue["rank"]) * 1.5
        else:
            rank_heat = max(0, 31 - issue["rank"]) * 2
        coverage_heat = (agreement - 1) * 8 + min(mentions, 10) * 2
        momentum = momentum_score(issue["state"], issue["delta"])
        score = rank_heat + coverage_heat + momentum
        related = []
        seen_related = set()
        sorted_ds = sorted(ds, key=lambda x: x["rank"])
        for d in sorted_ds:
            if d["title"] in seen_related:
                continue
            seen_related.add(d["title"])
            entry = {"source": d["source"], "title": d["title"], "url": d.get("url", "")}
            if d.get("image"):
                entry["image"] = d["image"]
            if d.get("provider"):
                entry["provider"] = d["provider"]
            related.append(entry)
            if len(related) >= 4:
                break
        url_docs = [d for d in sorted_ds if d.get("url")]
        title_docs = [
            d
            for d in url_docs
            if issue.get("title")
            and titles_match(str(issue.get("title") or ""), str(d.get("title") or ""))
        ]
        primary_doc = (
            title_docs[0]
            if title_docs
            else (url_docs[0] if url_docs else None)
        )
        item_title = ""
        if primary_doc:
            item_title = clean_title(str(primary_doc.get("title") or ""))
        if not item_title:
            item_title = (
                clean_title(str(issue.get("title") or ""))
                or (clean_title(str(related[0]["title"])) if related else issue["keyword"])
            )

        category = categorize(
            issue["keyword"],
            issue["title"],
            issue["summary"],
            " ".join(d["title"] for d in ds[:5]),
        )
        items.append(
            {
                "keyword": issue["keyword"],
                "category": category,
                "categoryLabel": CATEGORY_LABELS[category],
                "title": item_title,
                "url": primary_doc.get("url", "") if primary_doc else "",
                "urlSource": primary_doc.get("source", "") if primary_doc else "",
                "image": primary_doc.get("image", "") if primary_doc else "",
                "imageProvider": primary_doc.get("provider", "") if primary_doc else "",
                "summary": issue["summary"],
                "state": issue["state"],
                "delta": issue["delta"],
                "zum_rank": issue["rank"] if base_source == "zum" else 0,
                "baseSource": base_source,
                "baseRank": issue["rank"],
                "sources": sources,
                "agreement": agreement,
                "mentions": mentions,
                "per_source_rank": per_source_rank,
                "score": round(score, 1),
                "related": related,
            }
        )

    items.sort(
        key=lambda x: (
            -x["score"],
            0 if x.get("baseSource") == "naver" else 1,
            x.get("baseRank", 999),
            x.get("zum_rank", 999),
        )
    )
    news_limit, _ = get_inventory_limits()
    # 차단 도메인 제외 후에도 설정 갯수를 채우기 위해 여유분을 함께 둔다
    items = items[: news_limit + 5]
    for rank, item in enumerate(items, 1):
        item["rank"] = rank

    try:
        search = fetch_daum_trends()
        status["search"] = {"ok": True, "count": len(search["items"])}
    except Exception as exc:
        errors.append(f"search: {exc}")
        search = previous.get("search") or {
            "source": "daum",
            "sourceName": "다음 실시간 트렌드",
            "updatedAt": None,
            "items": [],
        }
        status["search"] = {
            "ok": False,
            "count": len(search.get("items", [])),
            "error": str(exc),
        }

    try:
        search_nate = fetch_nate_trends()
        status["search_nate"] = {"ok": True, "count": len(search_nate["items"])}
    except Exception as exc:
        errors.append(f"search_nate: {exc}")
        search_nate = previous.get("searchNate") or {
            "source": "nate",
            "sourceName": "네이트 실시간 이슈",
            "updatedAt": None,
            "items": [],
        }
        status["search_nate"] = {
            "ok": False,
            "count": len(search_nate.get("items", [])),
            "error": str(exc),
        }

    try:
        search_google = fetch_google_trends()
        status["search_google"] = {"ok": True, "count": len(search_google["items"])}
    except Exception as exc:
        errors.append(f"search_google: {exc}")
        search_google = previous.get("searchGoogle") or {
            "source": "google",
            "sourceName": "구글 급상승 검색어",
            "updatedAt": None,
            "items": [],
        }
        status["search_google"] = {
            "ok": False,
            "count": len(search_google.get("items", [])),
            "error": str(exc),
        }

    try:
        search_naver = fetch_naver_proxy_trends()
        status["search_naver"] = {"ok": True, "count": len(search_naver["items"])}
    except Exception as exc:
        errors.append(f"search_naver: {exc}")
        search_naver = previous.get("searchNaver") or {
            "source": "naver",
            "sourceName": "네이버 뉴스 이슈",
            "updatedAt": None,
            "items": [],
        }
        status["search_naver"] = {
            "ok": False,
            "count": len(search_naver.get("items", [])),
            "error": str(exc),
        }

    search_combined = combine_search([search, search_nate, search_google, search_naver])

    # URL이 없는 항목은 구글뉴스 검색의 실제 기사 링크로 보완한다.
    # 네트워크가 막힐 때 수집이 끝없이 늘어지지 않도록 시간/횟수 제한을 둔다.
    deadline = time.time() + 25
    budget = 24
    failures = 0
    for item in items:
        if budget <= 0 or failures >= 3 or time.time() > deadline:
            break
        if item.get("url"):
            continue
        hit = fetch_article_for_keyword(item["keyword"])
        budget -= 1
        if not hit:
            failures += 1
            continue
        failures = 0
        item["url"] = hit["url"]
        item["urlSource"] = hit.get("urlSource", "gnews")
        if hit.get("title"):
            item["title"] = clean_title(str(hit["title"]))
        if not any(r.get("url") == hit["url"] for r in item.get("related", [])):
            item.setdefault("related", []).append(
                {
                    "source": hit.get("urlSource", "gnews"),
                    "title": hit["title"],
                    "url": hit["url"],
                }
            )
            item["related"] = item["related"][:4]
    for item in search_combined.get("items", []):
        if budget <= 0 or failures >= 3 or time.time() > deadline:
            break
        if item.get("url"):
            continue
        hit = _fetch_article_from_naver(item["keyword"]) or fetch_article_for_keyword(
            item["keyword"]
        )
        budget -= 1
        if not hit:
            failures += 1
            continue
        failures = 0
        item["url"] = hit["url"]
        item["urlSource"] = hit.get("urlSource", "gnews")
        if hit.get("title"):
            item["title"] = clean_title(str(hit["title"]))

    # URL이 없는 관련기사는 제목으로 원문을 찾아 사진까지 붙일 수 있게 한다.
    related_deadline = time.time() + 10
    for item in items:
        if time.time() > related_deadline:
            break
        for related in item.get("related", []):
            if time.time() > related_deadline:
                break
            if related.get("url"):
                continue
            hit = fetch_article_for_title(related.get("title", ""))
            if not hit:
                continue
            related["url"] = hit["url"]
            related["urlSource"] = "gnews"

    # 각 기사·관련기사 원문의 대표 사진 URL을 찾아 링크한다.
    try:
        image_count = enrich_images(items, search_combined.get("items", []))
    except Exception as exc:
        errors.append(f"images: {exc}")
        image_count = 0

    # 차단 도메인(인베스팅닷컴 등) 기사는 인벤토리에서 제외
    items = [
        it
        for it in items
        if not it.get("_blockedSource")
        and not _is_blocked_url(it.get("originalUrl") or it.get("url") or "")
    ]
    for it in items:
        it.pop("_blockedSource", None)
        rel = it.get("related")
        if isinstance(rel, list):
            kept = []
            for r in rel:
                if not isinstance(r, dict):
                    continue
                if r.get("_blockedSource") or _is_blocked_url(
                    r.get("originalUrl") or r.get("url") or ""
                ):
                    continue
                r.pop("_blockedSource", None)
                kept.append(r)
            it["related"] = kept
    items = items[:news_limit]
    for rank, it in enumerate(items, 1):
        it["rank"] = rank

    sc_items = [
        it
        for it in (search_combined.get("items") or [])
        if not it.get("_blockedSource")
        and not _is_blocked_url(it.get("originalUrl") or it.get("url") or "")
    ]
    for it in sc_items:
        it.pop("_blockedSource", None)
    _, search_limit = get_inventory_limits()
    sc_items = sc_items[:search_limit]
    for rank, it in enumerate(sc_items, 1):
        it["rank"] = rank
    search_combined["items"] = sc_items
    image_count = min(image_count, len(items) + len(sc_items))

    # 기사 원문에서 10~15줄 내외 본문 발췌(content)를 붙인다.
    try:
        content_count = enrich_contents(items, sc_items)
    except Exception as exc:
        errors.append(f"contents: {exc}")
        content_count = 0

    # 본문이 비어 있는 항목(MSN 등)은 네이버 뉴스 검색으로 기사를 찾아 보완
    missing_news = [
        it
        for it in items
        if len(clean(str(it.get("content") or ""))) < 120
    ]
    missing_search = [
        it
        for it in sc_items
        if len(clean(str(it.get("content") or ""))) < 120
    ]
    for label, missing in (("news", missing_news), ("search", missing_search)):
        if not missing:
            continue
        for it in missing:
            hit = _fetch_article_from_naver(str(it.get("keyword") or ""))
            if not hit:
                continue
            it["url"] = hit["url"]
            it["urlSource"] = hit.get("urlSource", "naver")
            it["title"] = hit["title"]
            if label == "search":
                it["image"] = ""
                it.pop("imageProvider", None)
            it.pop("originalUrl", None)
        try:
            if label == "search":
                enrich_images([], missing, budget=12)
                content_count += enrich_contents([], missing, budget=12)
            else:
                content_count += enrich_contents(missing, [], budget=12)
        except Exception as exc:
            errors.append(f"{label} fallback: {exc}")

    # 이미지가 없는 항목은 네이버 뉴스 검색으로 기사를 찾아 대표 이미지 연결
    try:
        image_count = enrich_missing_images_via_naver(items, sc_items)
    except Exception as exc:
        errors.append(f"naver image fallback: {exc}")

    # 로컬 OpenCode API로 기사 본문을 쉬운 말 요약(aiSummary)으로 만든다.
    try:
        summary_count = summarize_contents(items, sc_items)
    except Exception as exc:
        errors.append(f"summaries: {exc}")
        summary_count = 0

    total_docs = len(docs) + sum(len(i["news"]) for i in issues)
    search_total = (
        len(search.get("items", []))
        + len(search_nate.get("items", []))
        + len(search_google.get("items", []))
        + len(search_naver.get("items", []))
    )
    return {
        "updatedAt": now_kst().isoformat(timespec="seconds"),
        "source": "Zum 실시간 이슈 × 네이버·네이트·구글뉴스·다음 교차검증",
        "sourceNames": SOURCE_NAMES,
        "items": items,
        "search": search,
        "searchNate": search_nate,
        "searchGoogle": search_google,
        "searchNaver": search_naver,
        "searchCombined": search_combined,
        "stats": {
            "docs": total_docs,
            "issues": len(issues),
            "topics": len(items),
            "matched": len(details),
            "search": search_total,
            "images": image_count,
            "contents": content_count,
            "summaries": summary_count,
        },
        "sourceStatus": status,
        "errors": errors,
    }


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


def set_inventory_limits(news_limit: object, search_limit: object) -> tuple[int, int]:
    """운영툴 GUI에서 설정한 갯수를 현재 프로세스 수집 한도로 적용한다."""
    global _RUNTIME_LIMITS
    _RUNTIME_LIMITS = (
        _clamp_inventory_limit(news_limit, DEFAULT_NEWS_LIMIT),
        _clamp_inventory_limit(search_limit, DEFAULT_SEARCH_LIMIT),
    )
    return _RUNTIME_LIMITS


def get_inventory_limits() -> tuple[int, int]:
    """운영툴이 저장한 app_settings(10~30)를 읽는다. 실패 시 기본 15/15."""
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
                f"[supabase] settings read failed, using "
                f"{DEFAULT_NEWS_LIMIT}/{DEFAULT_SEARCH_LIMIT}: {exc}",
                file=sys.stderr,
                flush=True,
            )
    _RUNTIME_LIMITS = (news_limit, search_limit)
    return _RUNTIME_LIMITS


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


def plan_inventory_slots(
    existing_rows: list[dict], items: list[dict], limit: int
) -> list[tuple[int, dict]]:
    """고정 슬롯 인벤토리 배치.

    - 이미 자리를 잡은 키워드는 새 목록에 남아 있는 한 기존 position을 유지한다.
    - 목록에서 빠진 키워드의 빈 슬롯은 새 키워드가 그 자리를 그대로 채운다.
    - 기존 타일의 위치 재정렬은 하지 않는다.
    """
    incoming_by_kw: dict[str, dict] = {}
    for item in items or []:
        keyword = str(item.get("keyword") or "").strip()
        if keyword and keyword not in incoming_by_kw:
            incoming_by_kw[keyword] = item

    assigned: dict[int, dict] = {}
    rows = [row for row in (existing_rows or []) if isinstance(row, dict)]
    rows.sort(key=lambda row: int(row.get("position", 0) or 0))
    for row in rows:
        keyword = str(row.get("keyword") or "").strip()
        if not keyword or keyword not in incoming_by_kw:
            continue
        try:
            position = int(row.get("position", -1))
        except (TypeError, ValueError):
            continue
        if 0 <= position < limit and position not in assigned:
            assigned[position] = incoming_by_kw[keyword]

    kept_keywords = {
        str(item.get("keyword") or "").strip() for item in assigned.values()
    }
    new_candidates = [
        item
        for item in items or []
        if str(item.get("keyword") or "").strip()
        and str(item.get("keyword") or "").strip() not in kept_keywords
    ]
    open_positions = [pos for pos in range(limit) if pos not in assigned]
    for position, item in zip(open_positions, new_candidates):
        assigned[position] = item

    return [(position, assigned[position]) for position in sorted(assigned)]


def _sync_inventory_mode(
    url: str,
    key: str,
    mode: str,
    items: list[dict],
    now_iso: str,
    limit: int | None = None,
) -> tuple[int, int]:
    """한 모드(핫뉴스/검색순위)의 인벤토리를 고정 슬롯 방식으로 동기화한다.
    기존 기사는 자리를 유지하고, 빠진 기사의 자리에 새 기사가 들어간다."""
    existing_rows = _supabase_request(
        url,
        key,
        f"/rest/v1/inventory_items?mode=eq.{mode}&select=keyword,position,rank,data",
    )
    existing: dict[str, dict] = {}
    if isinstance(existing_rows, list):
        for row in existing_rows:
            if isinstance(row, dict) and row.get("keyword") is not None:
                existing[str(row["keyword"])] = row

    if limit is None:
        news_limit, search_limit = get_inventory_limits()
        limit = news_limit if mode == "news" else search_limit

    planned = plan_inventory_slots(
        existing_rows if isinstance(existing_rows, list) else [], items, limit
    )
    planned_keywords: set[str] = set()
    for _, item in planned:
        keyword = str(item.get("keyword") or "").strip()
        if keyword:
            planned_keywords.add(keyword)

    existing_by_position: dict[int, dict] = {}
    if isinstance(existing_rows, list):
        for row in existing_rows:
            if not isinstance(row, dict) or row.get("keyword") is None:
                continue
            try:
                position = int(row.get("position", -1))
            except (TypeError, ValueError):
                continue
            if position not in existing_by_position:
                existing_by_position[position] = row

    desired_keywords: set[str] = set()
    upserts: list[dict] = []
    renamed_old_keywords: set[str] = set()
    replaced = 0
    for position, item in planned:
        keyword = str(item.get("keyword") or "").strip()
        if not keyword:
            continue
        desired_keywords.add(keyword)
        old = existing.get(keyword)
        if old is not None:
            # 같은 키워드는 같은 기사다. 이미 자리 잡은 기사는 내용을 갱신하지 않고
            # 원래 저장된 기사 데이터(제목·본문·사진·링크)를 그대로 유지한다.
            stored_data = (
                old.get("data") if isinstance(old.get("data"), dict) else item
            )
            rank = old.get("rank", item.get("rank"))
            changed = (
                old.get("position") != position
                or old.get("rank") != rank
                or old.get("data") != stored_data
            )
            if changed:
                upserts.append(
                    {
                        "mode": mode,
                        "keyword": keyword,
                        "position": position,
                        "rank": int(rank) if rank is not None else position + 1,
                        "data": stored_data,
                        "updated_at": now_iso,
                    }
                )
            continue

        rank = item.get("rank")
        occupant = existing_by_position.get(position)
        occupant_keyword = (
            str(occupant.get("keyword") or "").strip() if occupant else ""
        )
        # 빈 슬롯에 새 키워드가 들어올 때 기존 행을 지우고 새로 넣으면
        # 그 사이에 행 수/위치가 바뀌어 타일이 재배치된다.
        # 같은 자리의 기존 행을 새 키워드로 제자리 갱신해 슬롯을 고정한다.
        if occupant_keyword and occupant_keyword not in planned_keywords:
            encoded = urllib.parse.quote(occupant_keyword, safe="")
            _supabase_request(
                url,
                key,
                f"/rest/v1/inventory_items?mode=eq.{mode}&keyword=eq.{encoded}",
                method="PATCH",
                payload={
                    "keyword": keyword,
                    "position": position,
                    "rank": int(rank) if rank is not None else position + 1,
                    "data": item,
                    "first_seen_at": now_iso,
                    "updated_at": now_iso,
                },
            )
            renamed_old_keywords.add(occupant_keyword)
            replaced += 1
            continue

        upserts.append(
            {
                "mode": mode,
                "keyword": keyword,
                "position": position,
                "rank": int(rank) if rank is not None else position + 1,
                "data": item,
                "updated_at": now_iso,
            }
        )

    removed = [
        keyword
        for keyword in existing
        if keyword not in desired_keywords
        and keyword not in renamed_old_keywords
    ]

    if upserts:
        _supabase_request(
            url,
            key,
            "/rest/v1/inventory_items?on_conflict=mode,keyword",
            method="POST",
            payload=upserts,
        )
    for keyword in removed:
        encoded = urllib.parse.quote(keyword, safe="")
        _supabase_request(
            url,
            key,
            f"/rest/v1/inventory_items?mode=eq.{mode}&keyword=eq.{encoded}",
            method="DELETE",
        )
    return len(upserts) + replaced, len(removed)


def sync_to_supabase(data: dict) -> dict:
    """핫뉴스/검색순위 항목을 항목별 인벤토리 행으로 동기화한다.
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

        news_limit, search_limit = get_inventory_limits()
        news_upserts, news_removed = _sync_inventory_mode(
            url, key, "news", news_items, now_iso, news_limit
        )
        search_upserts, search_removed = _sync_inventory_mode(
            url, key, "search", search_items, now_iso, search_limit
        )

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
            "stats": data.get("stats"),
            "sourceStatus": data.get("sourceStatus"),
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
    if "--backfill-summaries" in sys.argv:
        result = backfill_inventory_summaries()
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
