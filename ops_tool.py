#!/usr/bin/env python3
"""핫뉴스 운영툴 (로컬 GUI 크롤러).

- Supabase의 app_settings(갯수/주기)를 읽고 저장합니다.
- 60초(변경 가능)마다 크롤링(fetch.py)을 실행하고 인벤토리를 Supabase에 동기화합니다.
- 홈페이지(Next.js)는 Supabase 변경을 자동 감지해 화면을 갱신합니다.

실행:
    python3 ops_tool.py
"""
from __future__ import annotations

import contextlib
import datetime
import queue
import sys
import threading
import time
import tkinter as tk
import urllib.parse
import webbrowser
from dataclasses import dataclass, field
from pathlib import Path
from tkinter import font as tkfont
from tkinter import messagebox, ttk

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

import fetch  # noqa: E402  (프로젝트 루트의 수집/동기화 모듈)
import naver_blog  # noqa: E402  (네이버 블로그 자동 게시 보조 모듈)


# ---------------------------------------------------------------- settings
INVENTORY_MIN = 10
INVENTORY_MAX = 30
INTERVAL_MIN = 10
INTERVAL_MAX = 3600
FOLD_SEC_MIN = 0.1
FOLD_SEC_MAX = 86400.0
DEFAULT_FOLD_SEC = 1.44
BREAKING_LIMIT_MIN = fetch.BREAKING_LIMIT_MIN
BREAKING_LIMIT_MAX = fetch.BREAKING_LIMIT_MAX
BREAKING_INTERVAL_MIN = fetch.BREAKING_INTERVAL_MIN
BREAKING_INTERVAL_MAX = fetch.BREAKING_INTERVAL_MAX
DEFAULT_BREAKING_LIMIT = fetch.DEFAULT_BREAKING_LIMIT
DEFAULT_BREAKING_INTERVAL = fetch.DEFAULT_BREAKING_INTERVAL


def _format_seconds(seconds: float) -> str:
    return f"{seconds:.3f}".rstrip("0").rstrip(".")


def _category_limit_log_text(limits: dict[str, int]) -> str:
    parts = [
        f"{fetch.CATEGORY_LABELS.get(key, key)} {int(limits.get(key, 0))}"
        for key in fetch.CATEGORY_KEYS
        if int(limits.get(key, 0) or 0) > 0
    ]
    return ", ".join(parts) if parts else "없음"


@dataclass
class Settings:
    hot_limit: int = 18
    search_limit: int = 18
    category_limits: dict[str, int] = field(
        default_factory=lambda: dict(fetch.DEFAULT_CATEGORY_LIMITS)
    )
    refresh_interval: int = 60
    fold_duration_sec: float = DEFAULT_FOLD_SEC
    breaking_limit: int = DEFAULT_BREAKING_LIMIT
    breaking_interval: int = DEFAULT_BREAKING_INTERVAL

    def validate(self) -> None:
        if not (INVENTORY_MIN <= self.hot_limit <= INVENTORY_MAX):
            raise ValueError(
                f"핫뉴스 갯수는 {INVENTORY_MIN}~{INVENTORY_MAX} 사이여야 합니다."
            )
        if not (INVENTORY_MIN <= self.search_limit <= INVENTORY_MAX):
            raise ValueError(
                f"실검 갯수는 {INVENTORY_MIN}~{INVENTORY_MAX} 사이여야 합니다."
            )
        if not isinstance(self.category_limits, dict):
            raise ValueError("카테고리별 수집 갯수가 올바르지 않습니다.")
        unknown_categories = [
            key for key in self.category_limits if key not in fetch.CATEGORY_KEYS
        ]
        if unknown_categories:
            raise ValueError(
                "알 수 없는 카테고리가 포함되어 있습니다: "
                + ", ".join(map(str, unknown_categories))
            )
        total = 0
        for key in fetch.CATEGORY_KEYS:
            value = self.category_limits.get(key, 0)
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError(
                    f"{fetch.CATEGORY_LABELS.get(key, key)} 갯수는 숫자로 입력해야 합니다."
                )
            if not (fetch.CATEGORY_LIMIT_MIN <= value <= fetch.CATEGORY_LIMIT_MAX):
                raise ValueError(
                    f"{fetch.CATEGORY_LABELS.get(key, key)} 갯수는 "
                    f"{fetch.CATEGORY_LIMIT_MIN}~{fetch.CATEGORY_LIMIT_MAX} 사이여야 합니다."
                )
            total += value
        if total < 1:
            raise ValueError("카테고리별 수집 갯수를 하나 이상 1개 이상으로 설정하세요.")
        if total > INVENTORY_MAX:
            raise ValueError(
                f"카테고리별 수집 갯수 합계는 {INVENTORY_MAX}개 이하여야 합니다. (현재 {total}개)"
            )
        if not (BREAKING_LIMIT_MIN <= self.breaking_limit <= BREAKING_LIMIT_MAX):
            raise ValueError(
                f"속보 갯수는 {BREAKING_LIMIT_MIN}~{BREAKING_LIMIT_MAX} 사이여야 합니다."
            )
        if not (INTERVAL_MIN <= self.refresh_interval <= INTERVAL_MAX):
            raise ValueError(
                f"수집 주기는 {INTERVAL_MIN}~{INTERVAL_MAX}초 사이여야 합니다."
            )
        if not (BREAKING_INTERVAL_MIN <= self.breaking_interval <= BREAKING_INTERVAL_MAX):
            raise ValueError(
                f"속보 수집 주기는 {BREAKING_INTERVAL_MIN}~{BREAKING_INTERVAL_MAX}초 사이여야 합니다."
            )
        if self.fold_duration_sec < FOLD_SEC_MIN:
            raise ValueError(
                f"접힘 시간은 {FOLD_SEC_MIN:g}초 이상이어야 합니다."
            )


def _clamp_int(value: object, default: int, low: int, high: int) -> int:
    try:
        n = int(str(value))
    except (TypeError, ValueError):
        return default
    return max(low, min(high, n))


def _clamp_float(value: object, default: float, low: float, high: float) -> float:
    try:
        n = float(str(value))
    except (TypeError, ValueError):
        return default
    if n < low:
        return low
    if high > 0 and n > high:
        return high
    return round(n, 3)


def _db_config() -> tuple[str, str]:
    url, key = fetch._supabase_config()
    if not url or not key:
        raise RuntimeError(
            "Supabase 설정을 찾지 못했습니다. 프로젝트 폴더의 .env.local에 "
            "SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY를 입력하세요."
        )
    return url, key


def _db_request(
    path: str,
    method: str = "GET",
    payload: object | None = None,
    timeout: int = 20,
) -> object | None:
    url, key = _db_config()
    return fetch._supabase_request(
        url, key, path, method=method, payload=payload, timeout=timeout
    )


def load_settings() -> Settings:
    row: dict = {}
    try:
        rows = _db_request(
            "/rest/v1/app_settings?id=eq.1"
            "&select=news_limit,search_limit,refresh_interval,fold_duration_ms"
        )
        if isinstance(rows, list) and rows and isinstance(rows[0], dict):
            row = rows[0]
        else:
            raise RuntimeError("app_settings(id=1) 행을 찾지 못했습니다.")
    except Exception:
        # fold_duration_ms 컬럼 추가 전 호환
        rows = _db_request(
            "/rest/v1/app_settings?id=eq.1"
            "&select=news_limit,search_limit,refresh_interval"
        )
        if not isinstance(rows, list) or not rows:
            raise RuntimeError("app_settings(id=1) 행을 찾지 못했습니다.")
        row = rows[0] if isinstance(rows[0], dict) else {}
    breaking_limit = DEFAULT_BREAKING_LIMIT
    breaking_interval = DEFAULT_BREAKING_INTERVAL
    meta: dict = {}
    try:
        state_rows = _db_request(
            "/rest/v1/inventory_state?id=eq.1&select=meta"
        )
        if isinstance(state_rows, list) and state_rows and isinstance(state_rows[0], dict):
            raw_meta = state_rows[0].get("meta")
            if isinstance(raw_meta, dict):
                meta = dict(raw_meta)
                bs = raw_meta.get("breakingSettings")
                if isinstance(bs, dict):
                    breaking_limit = _clamp_int(
                        bs.get("limit"),
                        DEFAULT_BREAKING_LIMIT,
                        BREAKING_LIMIT_MIN,
                        BREAKING_LIMIT_MAX,
                    )
                    breaking_interval = _clamp_int(
                        bs.get("interval"),
                        DEFAULT_BREAKING_INTERVAL,
                        BREAKING_INTERVAL_MIN,
                        BREAKING_INTERVAL_MAX,
                    )
    except Exception:
        pass
    raw_limits = meta.get("categoryLimits")
    category_limits = (
        fetch.normalize_category_limits(raw_limits)
        if isinstance(raw_limits, dict)
        else dict(fetch.DEFAULT_CATEGORY_LIMITS)
    )
    return Settings(
        hot_limit=_clamp_int(
            row.get("news_limit"), 18, INVENTORY_MIN, INVENTORY_MAX
        ),
        search_limit=_clamp_int(
            row.get("search_limit"), 18, INVENTORY_MIN, INVENTORY_MAX
        ),
        category_limits=category_limits,
        refresh_interval=_clamp_int(
            row.get("refresh_interval"), 60, INTERVAL_MIN, INTERVAL_MAX
        ),
        fold_duration_sec=_clamp_float(
            (
                float(row.get("fold_duration_ms", DEFAULT_FOLD_SEC * 1000)) / 1000
                if str(row.get("fold_duration_ms", "")).replace(".", "", 1).isdigit()
                else DEFAULT_FOLD_SEC
            ),
            DEFAULT_FOLD_SEC,
            FOLD_SEC_MIN,
            0,
        ),
        breaking_limit=breaking_limit,
        breaking_interval=breaking_interval,
    )


def save_settings(settings: Settings) -> None:
    settings.validate()
    payload = [
        {
            "id": 1,
            "news_limit": settings.hot_limit,
            "search_limit": settings.search_limit,
            "refresh_interval": settings.refresh_interval,
            "fold_duration_ms": int(round(settings.fold_duration_sec * 1000)),
            "updated_at": datetime.datetime.now(
                datetime.timezone.utc
            ).isoformat(),
        }
    ]
    _db_request(
        "/rest/v1/app_settings?on_conflict=id",
        method="POST",
        payload=payload,
    )
    # 속보 설정은 별도 테이블 없이 inventory_state.meta.breakingSettings에 저장한다.
    state_rows = _db_request(
        "/rest/v1/inventory_state?id=eq.1&select=meta"
    )
    meta: dict = {}
    if isinstance(state_rows, list) and state_rows and isinstance(state_rows[0], dict):
        existing = state_rows[0].get("meta")
        if isinstance(existing, dict):
            meta = dict(existing)
    meta["categoryLimits"] = dict(settings.category_limits)
    meta["crawlCategories"] = [
        key
        for key in fetch.CATEGORY_KEYS
        if int(settings.category_limits.get(key, 0)) > 0
    ]
    meta["breakingSettings"] = {
        "limit": settings.breaking_limit,
        "interval": settings.breaking_interval,
    }
    _db_request(
        "/rest/v1/inventory_state?id=eq.1",
        method="PATCH",
        payload={"meta": meta},
    )


def _normalize_item(row: dict) -> dict:
    data = row.get("data") if isinstance(row.get("data"), dict) else {}
    item = dict(data)
    item["keyword"] = item.get("keyword") or row.get("keyword", "")
    item["rank"] = item.get("rank", row.get("rank", 0))
    return item


def load_inventory_snapshot() -> tuple[list[dict], list[dict], dict]:
    rows = _db_request(
        "/rest/v1/inventory_items?select=mode,keyword,position,rank,data"
        "&order=mode.asc,position.asc"
    )
    state_rows = _db_request(
        "/rest/v1/inventory_state?id=eq.1"
        "&select=updated_at,news_updated_at,search_updated_at,meta,synced_at"
    )
    row_list = rows if isinstance(rows, list) else []
    news: list[dict] = []
    search: list[dict] = []
    for row in row_list:
        if not isinstance(row, dict):
            continue
        item = _normalize_item(row)
        if not fetch._has_valid_ai_summary(item):
            continue
        if row.get("mode") == "news":
            news.append((int(row.get("position", 0)), item))
        elif row.get("mode") == "search":
            search.append((int(row.get("position", 0)), item))
    news.sort(key=lambda pair: pair[0])
    search.sort(key=lambda pair: pair[0])
    state = (
        state_rows[0]
        if isinstance(state_rows, list)
        and state_rows
        and isinstance(state_rows[0], dict)
        else {}
    )
    return [item for _, item in news], [item for _, item in search], state


# ---------------------------------------------------------------- log stream
class _QueueLogStream:
    def __init__(self, emit, level: str) -> None:
        self.emit = emit
        self.level = level
        self.buffer = ""

    def write(self, text: str) -> int:
        self.buffer += str(text)
        while "\n" in self.buffer:
            line, self.buffer = self.buffer.split("\n", 1)
            if line.strip():
                self.emit(self.level, line.strip())
        return len(text)

    def flush(self) -> None:
        if self.buffer.strip():
            self.emit(self.level, self.buffer.strip())
            self.buffer = ""


def _movement_label(item: dict) -> str:
    state = item.get("state")
    delta = item.get("delta") or 0
    if state == "NEW":
        return "NEW"
    if state == "RISING" or delta > 0:
        return f"▲{abs(int(delta))}" if delta else "▲"
    if state == "FALLING" or delta < 0:
        return f"▼{abs(int(delta))}" if delta else "▼"
    return "–"


# ---------------------------------------------------------------- GUI
BG = "#0b0f16"
PANEL = "#111722"
PANEL_ALT = "#0f1520"
FIELD = "#0f1520"
BORDER = "#263244"
TEXT = "#f3f4f6"
MUTED = "#94a3b8"
ACCENT = "#38bdf8"
GREEN = "#34d399"
AMBER = "#fbbf24"
RED = "#f87171"
FONT_FAMILY = "Apple SD Gothic Neo"

SOURCE_DISPLAY = {
    "nate": "네이트 관심뉴스",
    "naver": "네이버 언론사별 랭킹",
    "gnews": "구글 뉴스 KR",
    "signal": "시그널 실시간 검색어",
    "gtrends": "구글 트렌드 KR",
    "breaking": "실시간 속보",
    "zum": "Zum 실시간",
    "msn": "MSN",
    "daum": "다음",
    "search": "다음 실시간 트렌드",
    "search_nate": "네이트 실시간 이슈",
    "search_google": "구글 급상승 검색어",
    "search_naver": "네이버 뉴스 이슈",
}


class OpsToolApp:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.queue: queue.Queue = queue.Queue()
        self.settings = Settings()
        self.news_items: list[dict] = []
        self.search_items: list[dict] = []
        self.breaking_items: list[dict] = []
        self.state: dict = {}

        self.crawling = False
        self.crawl_started_at = 0.0
        self.auto_enabled = False
        self.next_run_at: float | None = None
        self.breaking_crawling = False
        self.breaking_next_run_at: float | None = None
        self._breaking_after_main = False
        self._launch_auto_started = False
        self.last_crawl_text = "없음"
        self.last_sync_text = "없음"
        self.connected = False

        self.blog_config = naver_blog.load_config()
        self.blog_posting = False
        self.blog_logging_in = False
        self.blog_logging_out = False
        self.blog_next_attempt_at = 0.0
        self.blog_initial_sync_done = False
        self.blog_pending_count = naver_blog.pending_count()

        self.var_news_limit = tk.StringVar(value="18")
        self.var_search_limit = tk.StringVar(value="18")
        self.var_category_limits: dict[str, tk.StringVar] = {
            key: tk.StringVar(value=str(fetch.DEFAULT_CATEGORY_LIMITS.get(key, 0)))
            for key in fetch.CATEGORY_KEYS
        }
        self.var_breaking_limit = tk.StringVar(value=str(DEFAULT_BREAKING_LIMIT))
        self.var_interval = tk.StringVar(value="60")
        self.var_breaking_interval = tk.StringVar(
            value=str(DEFAULT_BREAKING_INTERVAL)
        )
        self.var_fold_duration = tk.StringVar(
            value=_format_seconds(DEFAULT_FOLD_SEC)
        )
        self.var_apply_now = tk.BooleanVar(value=True)
        self.var_conn = tk.StringVar(value="● Supabase 연결 확인 중…")
        self.var_auto_state = tk.StringVar(value="상태: 중지됨")
        self.var_next = tk.StringVar(value="다음 수집: --")
        self.var_last = tk.StringVar(value="마지막 수집: 없음")
        self.var_footer = tk.StringVar(value="준비 중…")
        self.var_blog_auto = tk.BooleanVar(
            value=bool(self.blog_config.get("auto_post", True))
        )
        self.var_blog_search = tk.BooleanVar(
            value=bool(self.blog_config.get("include_search", False))
        )
        self.var_blog_max = tk.StringVar(
            value=str(self.blog_config.get("max_per_cycle", 1))
        )
        self.var_blog_mode = tk.StringVar(
            value="바로 발행"
            if self.blog_config.get("publish_mode") == "publish"
            else "임시저장"
        )
        post_start_hour, post_end_hour = naver_blog.get_posting_hours(
            self.blog_config
        )
        self.var_blog_start = tk.StringVar(value=f"{post_start_hour:02d}:00")
        self.var_blog_end = tk.StringVar(value=f"{post_end_hour:02d}:00")
        self.var_blog_daily = tk.StringVar(
            value=str(naver_blog.get_daily_limit(self.blog_config))
        )
        self.var_blog_interval = tk.StringVar(
            value=str(naver_blog.get_post_interval_minutes(self.blog_config))
        )
        self.var_blog_id = tk.StringVar(
            value=str(self.blog_config.get("blog_id") or "")
        )
        self.var_blog_status = tk.StringVar(value="상태: 확인 중…")
        self.var_blog_queue = tk.StringVar(value="대기 0개")
        self.var_blog_last = tk.StringVar(value="마지막 게시: 없음")

        self._configure_style()
        self._build_ui()
        self._refresh_blog_labels()
        self._set_controls_enabled(True)

        self.root.after(100, self._process_queue)
        self.root.after(250, self._tick)
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        self._start_initial_load()

    # ------------------------------------------------------------ styling
    def _style_combobox_popdown(self, combo) -> None:
        """ttk Combobox 드롭다운 목록도 다크 테마로 맞춘다."""
        try:
            popdown = combo.tk.call("ttk::combobox::PopdownWindow", str(combo))
            listbox = f"{popdown}.f.l"
            combo.tk.call(
                listbox,
                "configure",
                "-background",
                "#0f1520",
                "-foreground",
                "#f8fafc",
                "-selectbackground",
                "#1e3a5f",
                "-selectforeground",
                "#ffffff",
                "-highlightthickness",
                "0",
                "-borderwidth",
                "0",
            )
        except Exception:
            pass

    def _configure_style(self) -> None:
        self.root.configure(bg=BG)
        try:
            self.root.option_add("*TCombobox*Listbox.background", "#0f1520")
            self.root.option_add("*TCombobox*Listbox.foreground", "#f8fafc")
            self.root.option_add("*TCombobox*Listbox.selectBackground", "#1e3a5f")
            self.root.option_add("*TCombobox*Listbox.selectForeground", "#ffffff")
            self.root.option_add("*TCombobox*Listbox.font", (FONT_FAMILY, 11))
        except Exception:
            pass
        style = ttk.Style(self.root)
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass

        for name in ("TkDefaultFont", "TkTextFont", "TkMenuFont"):
            try:
                tkfont.nametofont(name).configure(family=FONT_FAMILY, size=12)
            except tk.TclError:
                pass

        style.configure(
            ".",
            background=BG,
            foreground=TEXT,
            fieldbackground=FIELD,
            bordercolor=BORDER,
            font=(FONT_FAMILY, 12),
        )
        style.configure("TFrame", background=BG)
        style.configure(
            "Panel.TFrame",
            background=PANEL,
            borderwidth=1,
            relief="solid",
        )
        style.configure("TLabel", background=BG, foreground=TEXT)
        style.configure("Panel.TLabel", background=PANEL, foreground=TEXT)
        style.configure(
            "Title.TLabel",
            background=BG,
            foreground="#f5f3ef",
            font=(FONT_FAMILY, 22, "bold"),
        )
        style.configure(
            "Sub.TLabel",
            background=BG,
            foreground=MUTED,
            font=(FONT_FAMILY, 11),
        )
        style.configure(
            "Section.TLabel",
            background=PANEL,
            foreground="#cbd5e1",
            font=(FONT_FAMILY, 12, "bold"),
        )
        style.configure(
            "Muted.TLabel",
            background=PANEL,
            foreground=MUTED,
            font=(FONT_FAMILY, 11),
        )
        style.configure(
            "Footer.TLabel",
            background="#0f1520",
            foreground=MUTED,
            font=(FONT_FAMILY, 11),
        )
        style.configure(
            "TButton",
            background="#172131",
            foreground=TEXT,
            bordercolor="#334155",
            focuscolor="#172131",
            padding=(12, 6),
            font=(FONT_FAMILY, 11, "bold"),
        )
        style.map(
            "TButton",
            background=[
                ("active", "#223047"),
                ("disabled", "#111722"),
            ],
            foreground=[
                ("active", "#f8fafc"),
                ("disabled", "#64748b"),
            ],
        )
        style.configure(
            "Accent.TButton",
            background=ACCENT,
            foreground="#04222f",
            bordercolor=ACCENT,
            focuscolor=ACCENT,
        )
        style.map(
            "Accent.TButton",
            background=[("active", "#7dd3fc"), ("disabled", "#1e3a4a")],
            foreground=[("disabled", "#64748b")],
        )
        style.configure(
            "Success.TButton",
            background="#10b981",
            foreground="#022c22",
            bordercolor="#10b981",
            focuscolor="#10b981",
        )
        style.map(
            "Success.TButton",
            background=[("active", "#34d399"), ("disabled", "#173a30")],
            foreground=[("disabled", "#64748b")],
        )
        style.configure(
            "Danger.TButton",
            background="#f43f5e",
            foreground="#2a0a0a",
            bordercolor="#f43f5e",
            focuscolor="#f43f5e",
        )
        style.map(
            "Danger.TButton",
            background=[("active", "#fb7185"), ("disabled", "#4a1d2a")],
            foreground=[("disabled", "#64748b")],
        )
        style.configure(
            "TSpinbox",
            fieldbackground=FIELD,
            background="#172131",
            foreground=TEXT,
            arrowcolor=TEXT,
            bordercolor=BORDER,
            lightcolor=BORDER,
            darkcolor=BORDER,
            insertcolor=TEXT,
            padding=(6, 5),
            font=(FONT_FAMILY, 12, "bold"),
        )
        style.map(
            "TSpinbox",
            fieldbackground=[("readonly", PANEL_ALT)],
            foreground=[("disabled", "#64748b")],
        )
        style.configure(
            "TCombobox",
            background="#172131",
            foreground=TEXT,
            fieldbackground=FIELD,
            arrowcolor=TEXT,
            bordercolor=BORDER,
            lightcolor=BORDER,
            darkcolor=BORDER,
            selectbackground="#1e3a5f",
            selectforeground="#f8fafc",
            padding=(6, 5),
            font=(FONT_FAMILY, 11),
        )
        style.map(
            "TCombobox",
            fieldbackground=[
                ("readonly", FIELD),
                ("disabled", "#111722"),
            ],
            foreground=[
                ("readonly", TEXT),
                ("disabled", "#64748b"),
            ],
            background=[
                ("active", "#223047"),
                ("readonly", "#172131"),
            ],
            arrowcolor=[("disabled", "#64748b")],
        )
        style.configure(
            "TCheckbutton",
            background=PANEL,
            foreground=TEXT,
            focuscolor=PANEL,
            font=(FONT_FAMILY, 11),
        )
        style.map("TCheckbutton", background=[("active", PANEL)])
        style.configure(
            "TNotebook",
            background=BG,
            bordercolor=BORDER,
            tabmargins=(0, 0, 0, 0),
        )
        style.configure(
            "TNotebook.Tab",
            background=PANEL,
            foreground=MUTED,
            padding=(16, 8),
            font=(FONT_FAMILY, 11, "bold"),
            bordercolor=BORDER,
        )
        style.map(
            "TNotebook.Tab",
            background=[("selected", "#172131"), ("active", "#141d2b")],
            foreground=[("selected", "#f5f3ef"), ("active", "#cbd5e1")],
        )
        style.configure(
            "Treeview",
            background="#0f1520",
            fieldbackground="#0f1520",
            foreground=TEXT,
            bordercolor=BORDER,
            borderwidth=0,
            rowheight=29,
            font=(FONT_FAMILY, 11),
        )
        style.map(
            "Treeview",
            background=[("selected", "#1e3a5f")],
            foreground=[("selected", "#f8fafc")],
        )
        style.configure(
            "Treeview.Heading",
            background=PANEL,
            foreground=MUTED,
            relief="flat",
            font=(FONT_FAMILY, 10, "bold"),
            padding=(6, 6),
        )
        style.map("Treeview.Heading", background=[("active", "#172131")])
        style.configure(
            "TProgressbar",
            troughcolor=PANEL_ALT,
            background=ACCENT,
            bordercolor=PANEL_ALT,
            lightcolor=ACCENT,
            darkcolor=ACCENT,
        )
        style.configure(
            "Vertical.TScrollbar",
            background="#172131",
            troughcolor=PANEL_ALT,
            bordercolor=PANEL_ALT,
            arrowcolor=MUTED,
        )
        style.configure(
            "Horizontal.TScrollbar",
            background="#172131",
            troughcolor=PANEL_ALT,
            bordercolor=PANEL_ALT,
            arrowcolor=MUTED,
        )

    # ------------------------------------------------------------ UI build
    def _build_ui(self) -> None:
        outer = ttk.Frame(self.root, padding=14)
        outer.pack(fill="both", expand=True)
        outer.columnconfigure(0, weight=1)
        outer.rowconfigure(2, weight=1)

        # header
        header = ttk.Frame(outer)
        header.grid(row=0, column=0, sticky="ew")
        header.columnconfigure(0, weight=1)
        left = ttk.Frame(header)
        left.grid(row=0, column=0, sticky="w")
        ttk.Label(left, text="핫뉴스 운영툴", style="Title.TLabel").pack(
            anchor="w"
        )
        ttk.Label(
            left,
            text="로컬 크롤링 · Supabase 인벤토리 관리",
            style="Sub.TLabel",
        ).pack(anchor="w", pady=(2, 0))
        self.lbl_conn = tk.Label(
            header,
            textvariable=self.var_conn,
            bg=BG,
            fg=MUTED,
            font=(FONT_FAMILY, 11, "bold"),
        )
        self.lbl_conn.grid(row=0, column=1, sticky="e")

        # control panels
        controls = ttk.Frame(outer)
        controls.grid(row=1, column=0, sticky="ew", pady=(12, 10))
        controls.columnconfigure(0, weight=1, uniform="ctrl")
        controls.columnconfigure(1, weight=1, uniform="ctrl")

        settings_panel = ttk.Frame(controls, style="Panel.TFrame", padding=14)
        settings_panel.grid(row=0, column=0, sticky="nsew", padx=(0, 5))
        settings_panel.columnconfigure(0, weight=1)
        ttk.Label(
            settings_panel, text="인벤토리 · 수집 주기 설정", style="Section.TLabel"
        ).grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 10))

        fields = ttk.Frame(settings_panel, style="Panel.TFrame")
        fields.grid(row=1, column=0, columnspan=3, sticky="ew")
        field_defs = [
            ("핫뉴스 갯수", self.var_news_limit, INVENTORY_MIN, INVENTORY_MAX, 1),
            (
                "실검 갯수",
                self.var_search_limit,
                INVENTORY_MIN,
                INVENTORY_MAX,
                1,
            ),
            (
                "속보 갯수",
                self.var_breaking_limit,
                BREAKING_LIMIT_MIN,
                BREAKING_LIMIT_MAX,
                1,
            ),
            (
                "수집 주기(초)",
                self.var_interval,
                INTERVAL_MIN,
                INTERVAL_MAX,
                10,
            ),
            (
                "속보 수집 주기(초)",
                self.var_breaking_interval,
                BREAKING_INTERVAL_MIN,
                BREAKING_INTERVAL_MAX,
                10,
            ),
            (
                "접힘 시간(초)",
                self.var_fold_duration,
                FOLD_SEC_MIN,
                FOLD_SEC_MAX,
                0.1,
            ),
        ]
        self.spinboxes: list[ttk.Spinbox] = []

        def _digits_only(value: str) -> bool:
            return value == "" or value.isdigit()

        def _decimal_ok(value: str) -> bool:
            if value == "":
                return True
            if value.count(".") > 1:
                return False
            return all(ch.isdigit() or ch == "." for ch in value)

        digits_cmd = self.root.register(_digits_only)
        decimal_cmd = self.root.register(_decimal_ok)
        for idx, (label, var, low, high, step) in enumerate(field_defs):
            col = idx % 3
            row_base = (idx // 3) * 2
            ttk.Label(fields, text=label, style="Muted.TLabel").grid(
                row=row_base,
                column=col,
                sticky="w",
                padx=(0, 10),
                pady=(0 if row_base == 0 else 8, 0),
            )
            spin = ttk.Spinbox(
                fields,
                from_=low,
                to=high,
                increment=step,
                textvariable=var,
                width=8,
                justify="center",
            )
            spin.grid(
                row=row_base + 1,
                column=col,
                sticky="w",
                padx=(0, 10),
                pady=(4, 0),
            )
            spin.configure(validate="key")
            spin.configure(
                validatecommand=(
                    decimal_cmd if isinstance(low, float) or isinstance(step, float) else digits_cmd,
                    "%P",
                )
            )
            self.spinboxes.append(spin)
        fields.columnconfigure(2, weight=1)

        cat_frame = ttk.Frame(settings_panel, style="Panel.TFrame")
        cat_frame.grid(row=2, column=0, columnspan=3, sticky="ew", pady=(12, 0))
        cat_header = ttk.Frame(cat_frame, style="Panel.TFrame")
        cat_header.grid(row=0, column=0, columnspan=5, sticky="ew")
        cat_header.columnconfigure(0, weight=1)
        ttk.Label(
            cat_header,
            text="카테고리별 수집 갯수 (0=제외 · 합계 최대 30)",
            style="Muted.TLabel",
        ).grid(row=0, column=0, sticky="w")
        for idx, key in enumerate(fetch.CATEGORY_KEYS):
            col = idx % 5
            row_base = 1 + (idx // 5) * 2
            ttk.Label(
                cat_frame,
                text=fetch.CATEGORY_LABELS.get(key, key),
                style="Muted.TLabel",
            ).grid(row=row_base, column=col, sticky="w", padx=(0, 8), pady=(6, 0))
            spin = ttk.Spinbox(
                cat_frame,
                from_=fetch.CATEGORY_LIMIT_MIN,
                to=fetch.CATEGORY_LIMIT_MAX,
                increment=1,
                textvariable=self.var_category_limits[key],
                width=5,
                justify="center",
            )
            spin.grid(
                row=row_base + 1,
                column=col,
                sticky="w",
                padx=(0, 8),
                pady=(2, 0),
            )
            spin.configure(validate="key")
            spin.configure(
                validatecommand=(digits_cmd, "%P"),
            )
            self.spinboxes.append(spin)

        actions = ttk.Frame(settings_panel, style="Panel.TFrame")
        actions.grid(row=3, column=0, columnspan=3, sticky="ew", pady=(12, 0))
        self.btn_save = ttk.Button(
            actions,
            text="설정 저장",
            style="Accent.TButton",
            command=self._on_save_settings,
        )
        self.btn_save.pack(side="left")
        self.btn_crawl = ttk.Button(
            actions,
            text="지금 수집",
            style="Success.TButton",
            command=self._on_manual_crawl,
        )
        self.btn_crawl.pack(side="left", padx=(6, 0))
        self.btn_reload = ttk.Button(
            actions, text="DB 새로고침", command=self._reload_from_db
        )
        self.btn_reload.pack(side="left", padx=(6, 0))
        ttk.Checkbutton(
            settings_panel,
            text="설정 저장 후 즉시 수집",
            variable=self.var_apply_now,
        ).grid(row=4, column=0, columnspan=3, sticky="w", pady=(10, 0))

        auto_panel = ttk.Frame(controls, style="Panel.TFrame", padding=14)
        auto_panel.grid(row=0, column=1, sticky="nsew", padx=(5, 0))
        auto_panel.columnconfigure(0, weight=1)
        ttk.Label(
            auto_panel, text="자동 수집", style="Section.TLabel"
        ).grid(row=0, column=0, sticky="w", pady=(0, 10))
        self.btn_auto = ttk.Button(
            auto_panel,
            text="▶ 자동 수집 시작",
            style="Success.TButton",
            command=self._toggle_auto,
        )
        self.btn_auto.grid(row=1, column=0, sticky="ew")
        ttk.Label(
            auto_panel, textvariable=self.var_auto_state, style="Panel.TLabel"
        ).grid(row=2, column=0, sticky="w", pady=(10, 0))
        ttk.Label(
            auto_panel, textvariable=self.var_next, style="Muted.TLabel"
        ).grid(row=3, column=0, sticky="w", pady=(3, 0))
        ttk.Label(
            auto_panel, textvariable=self.var_last, style="Muted.TLabel"
        ).grid(row=4, column=0, sticky="w", pady=(3, 0))
        self.progress = ttk.Progressbar(
            auto_panel, mode="indeterminate", length=200
        )
        self.progress.grid(row=5, column=0, sticky="ew", pady=(10, 0))

        # notebook
        self.notebook = ttk.Notebook(outer)
        self.notebook.grid(row=2, column=0, sticky="nsew")

        self.tab_news = ttk.Frame(self.notebook, padding=8)
        self.tab_search = ttk.Frame(self.notebook, padding=8)
        self.tab_breaking = ttk.Frame(self.notebook, padding=8)
        self.tab_sources = ttk.Frame(self.notebook, padding=8)
        self.tab_log = ttk.Frame(self.notebook, padding=8)
        self.tab_blog = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(self.tab_news, text="핫뉴스 (0)")
        self.notebook.add(self.tab_search, text="실시간 검색 (0)")
        self.notebook.add(self.tab_breaking, text="속보 (0)")
        self.notebook.add(self.tab_sources, text="소스 상태")
        self.notebook.add(self.tab_log, text="로그")
        self.notebook.add(self.tab_blog, text="네이버 블로그 (0)")

        self.tree_news = self._build_inventory_tab(
            self.tab_news,
            columns=("rank", "keyword", "title", "move", "score", "agreement", "sources"),
            headings=("순위", "키워드", "기사 제목", "변동", "점수", "교차", "소스"),
            widths=(50, 175, 430, 58, 60, 55, 150),
            stretch_col="title",
            on_open=self._open_news_row,
        )
        self.tree_search = self._build_inventory_tab(
            self.tab_search,
            columns=("rank", "keyword", "title", "move", "score", "sources"),
            headings=("순위", "키워드", "기사 제목", "변동", "점수", "소스"),
            widths=(50, 200, 460, 58, 60, 160),
            stretch_col="title",
            on_open=self._open_search_row,
        )
        self.tree_breaking = self._build_inventory_tab(
            self.tab_breaking,
            columns=("num", "title", "source", "published", "link"),
            headings=("순번", "속보 헤드라인", "언론사", "발행 시각", "원문 링크"),
            widths=(50, 430, 120, 135, 320),
            stretch_col="title",
            on_open=self._open_breaking_row,
        )
        self._build_sources_tab()
        self._build_log_tab()
        self._build_blog_tab()

        # footer
        footer = ttk.Frame(outer, style="Footer.TFrame", padding=(12, 8))
        footer.grid(row=3, column=0, sticky="ew", pady=(10, 0))
        footer.columnconfigure(0, weight=1)
        ttk.Label(
            footer, textvariable=self.var_footer, style="Footer.TLabel"
        ).grid(row=0, column=0, sticky="w")
        ttk.Label(
            footer,
            text="더블클릭: 원문 열기 · 갱신은 홈페이지에 자동 반영",
            style="Footer.TLabel",
        ).grid(row=0, column=1, sticky="e")

    def _build_inventory_tab(
        self,
        parent: ttk.Frame,
        columns: tuple[str, ...],
        headings: tuple[str, ...],
        widths: tuple[int, ...],
        stretch_col: str,
        on_open,
    ) -> ttk.Treeview:
        parent.columnconfigure(0, weight=1)
        parent.rowconfigure(0, weight=1)
        tree = ttk.Treeview(parent, columns=columns, show="headings")
        for col, heading, width in zip(columns, headings, widths):
            tree.heading(col, text=heading)
            anchor = (
                "w" if col in ("title", "keyword", "sources", "link") else "center"
            )
            tree.column(
                col,
                width=width,
                minwidth=40,
                anchor=anchor,
                stretch=(col == stretch_col),
            )
        vsb = ttk.Scrollbar(parent, orient="vertical", command=tree.yview)
        hsb = ttk.Scrollbar(parent, orient="horizontal", command=tree.xview)
        tree.configure(yscrollcommand=vsb.set, xscrollcommand=hsb.set)
        tree.grid(row=0, column=0, sticky="nsew")
        vsb.grid(row=0, column=1, sticky="ns")
        hsb.grid(row=1, column=0, sticky="ew")
        tree.tag_configure("new", foreground=AMBER)
        tree.tag_configure("up", foreground=GREEN)
        tree.tag_configure("down", foreground=RED)
        tree.bind("<Double-1>", on_open)
        return tree

    def _build_sources_tab(self) -> None:
        self.tab_sources.columnconfigure(0, weight=1)
        self.tab_sources.rowconfigure(1, weight=1)
        self.var_stats = tk.StringVar(value="통계 없음")
        ttk.Label(
            self.tab_sources,
            textvariable=self.var_stats,
            background=PANEL,
            foreground="#cbd5e1",
            padding=(10, 8),
            font=(FONT_FAMILY, 11, "bold"),
        ).grid(row=0, column=0, sticky="ew", pady=(0, 8))
        frame = ttk.Frame(self.tab_sources)
        frame.grid(row=1, column=0, sticky="nsew")
        frame.columnconfigure(0, weight=1)
        frame.rowconfigure(0, weight=1)
        self.tree_sources = ttk.Treeview(
            frame, columns=("source", "status", "detail"), show="headings"
        )
        for col, heading, width, anchor in (
            ("source", "소스", 200, "w"),
            ("status", "상태", 90, "center"),
            ("detail", "상세", 500, "w"),
        ):
            self.tree_sources.heading(col, text=heading)
            self.tree_sources.column(
                col,
                width=width,
                anchor=anchor,
                stretch=(col == "detail"),
            )
        vsb = ttk.Scrollbar(
            frame, orient="vertical", command=self.tree_sources.yview
        )
        self.tree_sources.configure(yscrollcommand=vsb.set)
        self.tree_sources.grid(row=0, column=0, sticky="nsew")
        vsb.grid(row=0, column=1, sticky="ns")
        self.tree_sources.tag_configure("ok", foreground=GREEN)
        self.tree_sources.tag_configure("err", foreground=RED)
        self.var_errors = tk.StringVar(value="")
        ttk.Label(
            self.tab_sources,
            textvariable=self.var_errors,
            background=BG,
            foreground=AMBER,
            font=(FONT_FAMILY, 10),
        ).grid(row=2, column=0, sticky="w", pady=(6, 0))

    def _build_log_tab(self) -> None:
        self.tab_log.columnconfigure(0, weight=1)
        self.tab_log.rowconfigure(1, weight=1)
        bar = ttk.Frame(self.tab_log)
        bar.grid(row=0, column=0, sticky="ew", pady=(0, 6))
        ttk.Button(bar, text="로그 지우기", command=self._clear_log).pack(
            side="right"
        )
        text_frame = ttk.Frame(self.tab_log)
        text_frame.grid(row=1, column=0, sticky="nsew")
        text_frame.columnconfigure(0, weight=1)
        text_frame.rowconfigure(0, weight=1)
        self.log_text = tk.Text(
            text_frame,
            bg="#0a0e15",
            fg="#cbd5e1",
            insertbackground=TEXT,
            relief="flat",
            wrap="word",
            font=("Menlo", 11),
            padx=10,
            pady=8,
            state="disabled",
        )
        log_vsb = ttk.Scrollbar(
            text_frame, orient="vertical", command=self.log_text.yview
        )
        self.log_text.configure(yscrollcommand=log_vsb.set)
        self.log_text.grid(row=0, column=0, sticky="nsew")
        log_vsb.grid(row=0, column=1, sticky="ns")
        self.log_text.tag_configure("info", foreground="#cbd5e1")
        self.log_text.tag_configure("success", foreground=GREEN)
        self.log_text.tag_configure("warn", foreground=AMBER)
        self.log_text.tag_configure("error", foreground=RED)

    def _build_blog_tab(self) -> None:
        self.tab_blog.columnconfigure(0, weight=1)
        info = ttk.Frame(self.tab_blog, style="Panel.TFrame", padding=14)
        info.grid(row=0, column=0, sticky="ew")
        info.columnconfigure(0, weight=1)
        ttk.Label(
            info, text="네이버 블로그 자동 게시", style="Section.TLabel"
        ).grid(row=0, column=0, sticky="w")
        ttk.Label(
            info,
            text=(
                "핫뉴스와(옵션 시) 실시간 검색에 새 이슈가 등록되면 네이버 블로그에 자동 게시합니다.\n"
                "지정한 게시 가능 시간, 게시 간격(분), 하루 최대 게시 수 안에서만 처리되며, 최초 1회 [네이버 로그인] 버튼을 "
                "눌러 열린 Chrome 창에서 직접 로그인해 주세요. (로그인 세션은 로컬 전용 프로필에만 저장됩니다)"
            ),
            style="Muted.TLabel",
            justify="left",
        ).grid(row=1, column=0, sticky="w", pady=(6, 0))

        opts = ttk.Frame(info, style="Panel.TFrame")
        opts.grid(row=2, column=0, sticky="ew", pady=(12, 0))
        ttk.Checkbutton(
            opts,
            text="핫뉴스 자동 게시",
            variable=self.var_blog_auto,
            command=self._on_blog_option_toggle,
        ).grid(row=0, column=0, sticky="w", padx=(0, 16))
        ttk.Checkbutton(
            opts,
            text="실시간 검색(실검)도 게시",
            variable=self.var_blog_search,
            command=self._on_blog_option_toggle,
        ).grid(row=0, column=1, sticky="w", padx=(0, 16))
        ttk.Label(opts, text="회당 최대 게시 수", style="Muted.TLabel").grid(
            row=0, column=2, sticky="w", padx=(0, 6)
        )
        spin = ttk.Spinbox(
            opts,
            from_=1,
            to=5,
            increment=1,
            textvariable=self.var_blog_max,
            width=4,
            justify="center",
        )
        spin.grid(row=0, column=3, sticky="w", padx=(0, 16))
        ttk.Label(opts, text="게시 방식", style="Muted.TLabel").grid(
            row=0, column=4, sticky="w", padx=(0, 6)
        )
        mode_box = ttk.Combobox(
            opts,
            textvariable=self.var_blog_mode,
            values=("바로 발행", "임시저장"),
            state="readonly",
            width=10,
        )
        mode_box.grid(row=0, column=5, sticky="w", padx=(0, 16))
        mode_box.configure(
            postcommand=lambda box=mode_box: self._style_combobox_popdown(box)
        )
        mode_box.bind("<<ComboboxSelected>>", self._on_blog_option_toggle)

        time_row = ttk.Frame(info, style="Panel.TFrame")
        time_row.grid(row=3, column=0, sticky="ew", pady=(10, 0))
        ttk.Label(time_row, text="게시 가능 시간", style="Muted.TLabel").pack(
            side="left"
        )
        start_box = ttk.Combobox(
            time_row,
            textvariable=self.var_blog_start,
            values=tuple(f"{hour:02d}:00" for hour in range(24)),
            state="readonly",
            width=7,
        )
        start_box.pack(side="left", padx=(8, 4))
        start_box.configure(
            postcommand=lambda box=start_box: self._style_combobox_popdown(box)
        )
        start_box.bind("<<ComboboxSelected>>", self._on_blog_time_change)
        ttk.Label(time_row, text="~", style="Muted.TLabel").pack(side="left")
        end_box = ttk.Combobox(
            time_row,
            textvariable=self.var_blog_end,
            values=tuple(f"{hour:02d}:00" for hour in range(1, 25)),
            state="readonly",
            width=7,
        )
        end_box.pack(side="left", padx=(4, 8))
        end_box.configure(
            postcommand=lambda box=end_box: self._style_combobox_popdown(box)
        )
        end_box.bind("<<ComboboxSelected>>", self._on_blog_time_change)
        ttk.Label(
            time_row,
            text="(KST · 종료 시각 제외)",
            style="Muted.TLabel",
        ).pack(side="left")
        ttk.Label(
            time_row, text="하루 최대 게시 수", style="Muted.TLabel"
        ).pack(side="left", padx=(14, 0))
        daily_spin = ttk.Spinbox(
            time_row,
            from_=naver_blog.DAILY_LIMIT_MIN,
            to=naver_blog.DAILY_LIMIT_MAX,
            increment=1,
            textvariable=self.var_blog_daily,
            width=5,
            justify="center",
        )
        daily_spin.pack(side="left", padx=(6, 4))
        daily_spin.configure(command=self._on_blog_daily_change)
        daily_spin.bind("<FocusOut>", self._on_blog_daily_change)
        daily_spin.bind("<Return>", self._on_blog_daily_change)
        ttk.Label(time_row, text="개", style="Muted.TLabel").pack(side="left")
        ttk.Label(time_row, text="게시 간격(분)", style="Muted.TLabel").pack(
            side="left", padx=(14, 0)
        )
        interval_spin = ttk.Spinbox(
            time_row,
            from_=naver_blog.POST_INTERVAL_MIN,
            to=naver_blog.POST_INTERVAL_MAX,
            increment=1,
            textvariable=self.var_blog_interval,
            width=5,
            justify="center",
        )
        interval_spin.pack(side="left", padx=(6, 4))
        interval_spin.configure(command=self._on_blog_interval_change)
        interval_spin.bind("<FocusOut>", self._on_blog_interval_change)
        interval_spin.bind("<Return>", self._on_blog_interval_change)
        ttk.Label(time_row, text="분", style="Muted.TLabel").pack(side="left")

        id_row = ttk.Frame(info, style="Panel.TFrame")
        id_row.grid(row=4, column=0, sticky="ew", pady=(10, 0))
        ttk.Label(id_row, text="블로그 ID (선택)", style="Muted.TLabel").pack(
            side="left"
        )
        ttk.Entry(id_row, textvariable=self.var_blog_id, width=22).pack(
            side="left", padx=(8, 16)
        )
        self.btn_blog_save = ttk.Button(
            id_row, text="블로그 설정 저장", command=self._on_blog_save
        )
        self.btn_blog_save.pack(side="left", padx=(0, 6))
        self.btn_blog_login = ttk.Button(
            id_row,
            text="네이버 로그인",
            style="Accent.TButton",
            command=self._on_blog_login,
        )
        self.btn_blog_login.pack(side="left", padx=(0, 6))
        self.btn_blog_logout = ttk.Button(
            id_row, text="세션 종료", command=self._on_blog_logout
        )
        self.btn_blog_logout.pack(side="left", padx=(0, 6))
        self.btn_blog_process = ttk.Button(
            id_row, text="대기열 지금 게시", command=self._on_blog_process_now
        )
        self.btn_blog_process.pack(side="left", padx=(0, 6))
        self.btn_blog_clear = ttk.Button(
            id_row, text="대기열 비우기", command=self._on_blog_clear_queue
        )
        self.btn_blog_clear.pack(side="left")

        status = ttk.Frame(self.tab_blog, style="Panel.TFrame", padding=14)
        status.grid(row=1, column=0, sticky="ew", pady=(10, 0))
        status.columnconfigure(0, weight=1)
        ttk.Label(
            status, textvariable=self.var_blog_status, style="Panel.TLabel"
        ).grid(row=0, column=0, sticky="w")
        ttk.Label(
            status, textvariable=self.var_blog_queue, style="Muted.TLabel"
        ).grid(row=1, column=0, sticky="w", pady=(4, 0))
        ttk.Label(
            status, textvariable=self.var_blog_last, style="Muted.TLabel"
        ).grid(row=2, column=0, sticky="w", pady=(4, 0))
        ttk.Label(
            self.tab_blog,
            text=(
                "게시 이미지는 blog_drafts 폴더에 저장되고, 진행 상황은 [로그] 탭에 표시됩니다.\n"
                "네이버 공식 글쓰기 API가 없어 실제 Chrome UI 자동화로 동작하며, "
                "네이버 화면 변경·보안 확인이 나오면 게시를 보류하고 로그를 남깁니다."
            ),
            style="Muted.TLabel",
            justify="left",
        ).grid(row=2, column=0, sticky="w", pady=(10, 0))

    # ------------------------------------------------------------ logging
    def _log(self, level: str, message: str) -> None:
        if not hasattr(self, "log_text"):
            return
        stamp = time.strftime("%H:%M:%S")
        self.log_text.configure(state="normal")
        self.log_text.insert("end", f"[{stamp}] {message}\n", level)
        line_count = int(self.log_text.index("end-1c").split(".")[0])
        if line_count > 3000:
            self.log_text.delete("1.0", f"{line_count - 2500}.0")
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def _clear_log(self) -> None:
        self.log_text.configure(state="normal")
        self.log_text.delete("1.0", "end")
        self.log_text.configure(state="disabled")

    # ------------------------------------------------------------ queue
    def _process_queue(self) -> None:
        try:
            while True:
                message = self.queue.get_nowait()
                self._handle_message(message)
        except queue.Empty:
            pass
        self.root.after(100, self._process_queue)

    def _handle_message(self, message: tuple) -> None:
        kind = message[0]
        if kind == "log":
            _, level, text = message
            self._log(level, text)
        elif kind == "settings_loaded":
            _, settings = message
            self._apply_loaded_settings(settings)
            self._auto_start_on_launch()
        elif kind == "settings_error":
            _, error = message
            self._set_connection(False)
            self._log("error", f"설정 불러오기 실패: {error}")
            self.var_footer.set("Supabase 설정을 불러오지 못했습니다.")
            self._auto_start_on_launch()
        elif kind == "settings_saved":
            _, settings, apply_now = message
            self._settings_saved(settings, apply_now)
        elif kind == "settings_save_error":
            _, error = message
            self._log("error", f"설정 저장 실패: {error}")
            self.var_footer.set("설정 저장 실패")
            self._set_controls_enabled(True)
            messagebox.showerror("설정 저장 실패", error, parent=self.root)
        elif kind == "inventory_loaded":
            _, news, search, state = message
            self._apply_inventory(news, search, state)
        elif kind == "inventory_error":
            _, error = message
            self._log("error", f"인벤토리 불러오기 실패: {error}")
            self.var_footer.set("인벤토리를 불러오지 못했습니다.")
        elif kind == "crawl_started":
            _, trigger = message
            self.crawling = True
            self.crawl_started_at = time.time()
            self.next_run_at = None
            self.var_auto_state.set(f"상태: 수집 중… ({trigger})")
            self.var_footer.set(f"수집 중… ({trigger})")
            self.progress.start(12)
            self._set_controls_enabled(False)
        elif kind == "crawl_finished":
            _, started, elapsed, updated_at, sync_result = message
            self._handle_crawl_finished(
                started, elapsed, updated_at, sync_result
            )
        elif kind == "crawl_error":
            _, error, elapsed = message
            self._handle_crawl_error(error, elapsed)
        elif kind == "breaking_finished":
            _, result, started, trigger = message
            self._handle_breaking_finished(result, started, trigger)
        elif kind == "breaking_error":
            _, error, started, trigger = message
            self._handle_breaking_error(error, started, trigger)
        elif kind == "reload_done":
            self._set_controls_enabled(True)
        elif kind == "blog_login_done":
            _, result = message
            self.blog_logging_in = False
            self.blog_config = naver_blog.load_config()
            self.var_blog_id.set(str(self.blog_config.get("blog_id") or ""))
            self.blog_next_attempt_at = 0.0
            self._refresh_blog_labels()
            blog_id = result.get("blog_id") if isinstance(result, dict) else ""
            self._log(
                "success",
                "네이버 로그인 완료"
                + (f" (블로그 ID: {blog_id})" if blog_id else ""),
            )
            try:
                pending = naver_blog.pending_count()
            except Exception:
                pending = 0
            daily_limit = naver_blog.get_daily_limit(self.blog_config)
            try:
                today_count = naver_blog.daily_posted_count()
            except Exception:
                today_count = 0
            if (
                pending > 0
                and today_count < daily_limit
                and naver_blog.is_posting_allowed_now(self.blog_config)
            ):
                self._log(
                    "info",
                    "로그인 창을 닫지 않고 그대로 이어서 게시합니다. (대기 "
                    f"{pending}개)",
                )
            elif pending > 0 and today_count >= daily_limit:
                self._log(
                    "info",
                    "로그인 창은 열린 상태로 유지됩니다. 오늘 게시 한도"
                    f"({today_count}/{daily_limit}개)에 도달해 내일 게시합니다. "
                    f"(대기 {pending}개)",
                )
            elif pending > 0:
                self._log(
                    "info",
                    "로그인 창은 열린 상태로 유지됩니다. 현재 게시 가능 시간이 아니어서 "
                    f"다음 시간({naver_blog.posting_window_label(self.blog_config)})에 게시합니다. "
                    f"(대기 {pending}개)",
                )
            else:
                self._log(
                    "info",
                    "로그인 창은 열린 상태로 유지됩니다. "
                    "현재 대기 중인 새 이슈가 없어 게시하지 않습니다.",
                )
            self._maybe_start_blog_post()
        elif kind == "blog_login_error":
            _, error = message
            self.blog_logging_in = False
            self._refresh_blog_labels()
            self._log("error", f"네이버 로그인 실패: {error}")
            self.var_footer.set("네이버 로그인 실패 · 로그 확인")
        elif kind == "blog_logout_done":
            self.blog_logging_out = False
            self.blog_config = naver_blog.load_config()
            self.blog_next_attempt_at = 0.0
            self._refresh_blog_labels()
            self._log(
                "success",
                "네이버 로그인 세션을 종료했습니다. 다시 자동 게시하려면 [네이버 로그인]을 눌러주세요.",
            )
            self.var_footer.set("네이버 로그인 세션 종료됨")
        elif kind == "blog_logout_error":
            _, error = message
            self.blog_logging_out = False
            self._refresh_blog_labels()
            self._log("error", f"네이버 로그인 세션 종료 실패: {error}")
            self.var_footer.set("네이버 로그인 세션 종료 실패 · 로그 확인")
        elif kind == "blog_post_done":
            _, results, manual = message
            self.blog_posting = False
            self.blog_config = naver_blog.load_config()
            self._refresh_blog_labels()
            results = results if isinstance(results, list) else []
            if results:
                last = results[-1] if isinstance(results[-1], dict) else {}
                if last.get("ok") and not last.get("empty"):
                    item = last.get("item") if isinstance(last.get("item"), dict) else {}
                    blog_url = str(last.get("blogUrl") or "")
                    label = str(item.get("keyword") or item.get("blogTitle") or "")
                    self.var_blog_last.set(
                        f"마지막 게시: {time.strftime('%H:%M:%S')} · {label[:30]}"
                        + (f" · {blog_url}" if blog_url else " · 임시저장")
                    )
                    if int(last.get("remaining") or 0) > 0:
                        self.blog_next_attempt_at = time.time() + (
                            naver_blog.get_post_interval_minutes(self.blog_config) * 60
                        )
                    else:
                        self.blog_next_attempt_at = 0.0
                elif last.get("empty"):
                    self.blog_next_attempt_at = 0.0
                elif last.get("errorCode") == "daily_limit":
                    self.blog_config = naver_blog.load_config()
                    try:
                        wait_seconds = float(last.get("nextResetSeconds") or 0)
                    except (TypeError, ValueError):
                        wait_seconds = 0.0
                    if wait_seconds <= 0:
                        wait_seconds = naver_blog.seconds_until_daily_reset()
                    self.blog_next_attempt_at = time.time() + max(60.0, wait_seconds)
                    self.var_blog_last.set(
                        "마지막 게시: 보류 · 오늘 게시 한도 도달"
                        f"({last.get('todayCount')}/{last.get('dailyLimit')})"
                    )
                elif last.get("errorCode") == "outside_window":
                    self.blog_config = naver_blog.load_config()
                    try:
                        wait_seconds = float(last.get("nextOpenSeconds") or 0)
                    except (TypeError, ValueError):
                        wait_seconds = 0.0
                    if wait_seconds <= 0:
                        wait_seconds = naver_blog.seconds_until_posting_window_open(
                            self.blog_config
                        )
                    self.blog_next_attempt_at = time.time() + max(1.0, wait_seconds)
                    self.var_blog_last.set(
                        "마지막 게시: 보류 · 게시 가능 시간("
                        f"{naver_blog.posting_window_label(self.blog_config)} 아님)"
                    )
                elif last.get("errorCode") == "login_required":
                    self.blog_config = naver_blog.load_config()
                    self.blog_next_attempt_at = time.time() + 300
                    self.var_blog_last.set(
                        "마지막 게시: 보류 · 네이버 로그인 필요"
                    )
                elif last.get("errorCode") == "busy":
                    self.blog_next_attempt_at = time.time() + 30
                else:
                    self.blog_next_attempt_at = time.time() + 120
            self._refresh_blog_labels()
        elif kind == "blog_post_error":
            _, error, manual = message
            self.blog_posting = False
            self.blog_next_attempt_at = time.time() + 60
            self._refresh_blog_labels()
            self._log("error", f"네이버 블로그 작업 오류: {error}")

    def _set_connection(self, ok: bool, detail: str = "") -> None:
        self.connected = ok
        if ok:
            try:
                url, _ = _db_config()
                host = urllib.parse.urlparse(url).netloc or url
            except Exception:
                host = "Supabase"
            self.var_conn.set(f"● 연결됨 · {host}")
            self.lbl_conn.configure(fg=GREEN)
        else:
            self.var_conn.set("● 연결 실패" + (f" · {detail}" if detail else ""))
            self.lbl_conn.configure(fg=RED)

    def _set_controls_enabled(self, idle: bool) -> None:
        state = "normal" if idle else "disabled"
        self.btn_save.configure(state=state)
        self.btn_crawl.configure(state=state)
        self.btn_reload.configure(state=state)
        for spin in self.spinboxes:
            spin.configure(state=state)

    # ------------------------------------------------------------ data load
    def _start_initial_load(self) -> None:
        threading.Thread(target=self._initial_load_worker, daemon=True).start()

    def _initial_load_worker(self) -> None:
        try:
            settings = load_settings()
            self.queue.put(("settings_loaded", settings))
        except Exception as exc:
            self.queue.put(("settings_error", str(exc)))
        try:
            news, search, state = load_inventory_snapshot()
            self.queue.put(("inventory_loaded", news, search, state))
        except Exception as exc:
            self.queue.put(("inventory_error", str(exc)))

    def _reload_from_db(self) -> None:
        if self.crawling or self.breaking_crawling:
            return
        self._set_controls_enabled(False)
        self.var_footer.set("DB에서 인벤토리 새로고침 중…")

        def worker() -> None:
            try:
                news, search, state = load_inventory_snapshot()
                self.queue.put(("inventory_loaded", news, search, state))
                self.queue.put(("log", "info", "DB에서 인벤토리를 새로고침했습니다."))
            except Exception as exc:
                self.queue.put(("inventory_error", str(exc)))
            finally:
                self.queue.put(("reload_done",))

        threading.Thread(target=worker, daemon=True).start()

    def _apply_loaded_settings(self, settings: Settings) -> None:
        self.settings = settings
        self.var_news_limit.set(str(settings.hot_limit))
        self.var_search_limit.set(str(settings.search_limit))
        for key, var in self.var_category_limits.items():
            var.set(str(settings.category_limits.get(key, 0)))
        self.var_breaking_limit.set(str(settings.breaking_limit))
        self.var_interval.set(str(settings.refresh_interval))
        self.var_breaking_interval.set(str(settings.breaking_interval))
        self.var_fold_duration.set(_format_seconds(settings.fold_duration_sec))
        fetch.set_inventory_limits(settings.hot_limit, settings.search_limit)
        fetch.set_category_limits(settings.category_limits)
        fetch.set_breaking_settings(settings.breaking_limit, settings.breaking_interval)
        self._set_connection(True)
        self._log(
            "success",
            f"설정 로드: 핫뉴스 {settings.hot_limit} / 실검 {settings.search_limit} / "
            f"속보 {settings.breaking_limit}개 "
            f"(주기 {settings.breaking_interval}초) / 주기 {settings.refresh_interval}초 / "
            f"접힘 {_format_seconds(settings.fold_duration_sec)}초 / "
            f"카테고리 {_category_limit_log_text(settings.category_limits)}",
        )

    def _apply_inventory(
        self, news: list[dict], search: list[dict], state: dict
    ) -> None:
        self.news_items = news
        self.search_items = search
        self.state = state
        self._set_connection(True)

        meta = state.get("meta") if isinstance(state.get("meta"), dict) else {}
        raw_breaking = meta.get("breaking") if isinstance(meta.get("breaking"), list) else []
        breaking: list[dict] = []
        for entry in raw_breaking:
            if not isinstance(entry, dict):
                continue
            title = str(entry.get("title") or "").strip()
            url = str(entry.get("url") or "").strip()
            if not title or not url:
                continue
            breaking.append(
                {
                    "title": title,
                    "url": url,
                    "source": str(entry.get("source") or "").strip(),
                    "publishedAt": str(entry.get("publishedAt") or "").strip(),
                }
            )
            if len(breaking) >= fetch.BREAKING_LIMIT_MAX:
                break
        self.breaking_items = breaking

        self.notebook.tab(0, text=f"핫뉴스 ({len(news)})")
        self.notebook.tab(1, text=f"실시간 검색 ({len(search)})")
        self.notebook.tab(2, text=f"속보 ({len(breaking)})")

        self.tree_breaking.delete(*self.tree_breaking.get_children())
        for index, item in enumerate(breaking, 1):
            published = self._format_iso(item.get("publishedAt"))
            self.tree_breaking.insert(
                "",
                "end",
                values=(
                    index,
                    item["title"],
                    item.get("source") or "—",
                    published,
                    item["url"],
                ),
            )

        self.tree_news.delete(*self.tree_news.get_children())
        for item in news:
            move = _movement_label(item)
            tag = (
                "new"
                if move == "NEW"
                else "up"
                if move.startswith("▲")
                else "down"
                if move.startswith("▼")
                else ""
            )
            sources = ", ".join(
                fetch.SOURCE_NAMES.get(s, s) for s in (item.get("sources") or [])
            )
            self.tree_news.insert(
                "",
                "end",
                values=(
                    item.get("rank", ""),
                    item.get("keyword", ""),
                    item.get("title", ""),
                    move,
                    item.get("score", ""),
                    f"{item.get('agreement', '-')}곳",
                    sources,
                ),
                tags=(tag,) if tag else (),
            )

        self.tree_search.delete(*self.tree_search.get_children())
        for item in search:
            move = _movement_label(item)
            tag = (
                "new"
                if move == "NEW"
                else "up"
                if move.startswith("▲")
                else "down"
                if move.startswith("▼")
                else ""
            )
            sources = ", ".join(
                fetch.SOURCE_NAMES.get(s, s) for s in (item.get("sources") or [])
            )
            self.tree_search.insert(
                "",
                "end",
                values=(
                    item.get("rank", ""),
                    item.get("keyword", ""),
                    item.get("title", ""),
                    move,
                    item.get("score", ""),
                    sources,
                ),
                tags=(tag,) if tag else (),
            )

        self._render_state(state)
        self._log(
            "info",
            f"인벤토리 로드: 핫뉴스 {len(news)}개 / 실시간 검색 {len(search)}개 / "
            f"속보 {len(breaking)}개",
        )
        self._sync_blog_queue(news, search)

    def _render_state(self, state: dict) -> None:
        meta = state.get("meta") if isinstance(state.get("meta"), dict) else {}
        stats = meta.get("stats") if isinstance(meta.get("stats"), dict) else {}
        if stats:
            self.var_stats.set(
                "  ·  ".join(
                    [
                        f"수집 문서 {stats.get('docs', '-')}",
                        f"이슈 {stats.get('issues', '-')}",
                        f"토픽 {stats.get('topics', '-')}",
                        f"핫뉴스 {stats.get('hot', '-')}",
                        f"교차 매칭 {stats.get('matched', '-')}",
                        f"검색 신호 {stats.get('search', '-')}",
                        f"속보 {stats.get('breaking', '-')}",
                        f"이미지 {stats.get('images', '-')}",
                        f"본문 {stats.get('contents', '-')}",
                        f"AI 요약 {stats.get('summaries', '-')}",
                    ]
                )
            )
        else:
            self.var_stats.set("통계 없음")

        self.tree_sources.delete(*self.tree_sources.get_children())
        source_status = (
            meta.get("sourceStatus")
            if isinstance(meta.get("sourceStatus"), dict)
            else {}
        )
        for key, info in source_status.items():
            name = SOURCE_DISPLAY.get(key, key)
            ok = isinstance(info, dict) and bool(info.get("ok"))
            if ok:
                detail = f"{info.get('count', '-')}건 수집"
                status = "정상"
                tag = "ok"
            else:
                detail = (
                    str(info.get("error", info))
                    if isinstance(info, dict)
                    else str(info)
                )
                status = "오류"
                tag = "err"
            self.tree_sources.insert(
                "", "end", values=(name, status, detail), tags=(tag,)
            )

        errors = meta.get("errors") if isinstance(meta.get("errors"), list) else []
        self.var_errors.set(
            "수집 오류: " + " | ".join(str(e) for e in errors) if errors else ""
        )

        synced_at = state.get("synced_at")
        sync_text = self._format_iso(synced_at)
        updated_meta = meta.get("updatedAt")
        if sync_text != "—":
            self.last_sync_text = sync_text
            self.var_footer.set(
                f"DB 동기화 {sync_text}"
                + (
                    f" · 데이터 시각 {self._format_iso(str(updated_meta))}"
                    if updated_meta
                    else ""
                )
            )

    @staticmethod
    def _format_iso(value: object) -> str:
        if not value:
            return "—"
        text = str(value)
        try:
            dt = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone()
            return dt.strftime("%m-%d %H:%M:%S")
        except ValueError:
            return text[:19]

    # ------------------------------------------------------------ actions
    def _read_form_settings(self) -> Settings | None:
        try:
            hot_limit = int(self.var_news_limit.get().strip())
            search_limit = int(self.var_search_limit.get().strip())
            category_limits = {
                key: int(self.var_category_limits[key].get().strip())
                for key in fetch.CATEGORY_KEYS
            }
            breaking_limit = int(self.var_breaking_limit.get().strip())
            interval = int(self.var_interval.get().strip())
            breaking_interval = int(self.var_breaking_interval.get().strip())
            fold_sec = float(self.var_fold_duration.get().strip())
        except ValueError:
            messagebox.showerror(
                "입력 오류",
                "카테고리별 갯수, 주기, 접힘 시간은 숫자로 입력해야 합니다.",
                parent=self.root,
            )
            return None
        settings = Settings(
            hot_limit=hot_limit,
            search_limit=search_limit,
            category_limits=category_limits,
            refresh_interval=interval,
            fold_duration_sec=fold_sec,
            breaking_limit=breaking_limit,
            breaking_interval=breaking_interval,
        )
        try:
            settings.validate()
        except ValueError as exc:
            messagebox.showerror("입력 오류", str(exc), parent=self.root)
            return None
        return settings

    def _on_save_settings(self) -> None:
        if self.crawling or self.breaking_crawling:
            return
        settings = self._read_form_settings()
        if settings is None:
            return
        self._save_settings_async(settings, bool(self.var_apply_now.get()))

    def _on_manual_crawl(self) -> None:
        if self.crawling or self.breaking_crawling:
            return
        form = self._read_form_settings()
        if form is None:
            return
        if form != self.settings:
            # 입력값이 저장값과 다르면 먼저 저장한 뒤 바로 수집한다.
            self._save_settings_async(form, True)
        else:
            self._start_crawl("수동")

    def _save_settings_async(self, settings: Settings, apply_now: bool) -> None:
        self._set_controls_enabled(False)
        self.var_footer.set("설정 저장 중…")

        def worker() -> None:
            try:
                save_settings(settings)
                self.queue.put(("log", "success", "설정을 Supabase에 저장했습니다."))
                self.queue.put(("settings_saved", settings, apply_now))
            except Exception as exc:
                self.queue.put(("settings_save_error", str(exc)))

        threading.Thread(target=worker, daemon=True).start()

    def _settings_saved(self, settings: Settings, apply_now: bool) -> None:
        self.settings = settings
        fetch.set_inventory_limits(settings.hot_limit, settings.search_limit)
        fetch.set_category_limits(settings.category_limits)
        fetch.set_breaking_settings(settings.breaking_limit, settings.breaking_interval)
        self._log(
            "success",
            f"설정 적용: 핫뉴스 {settings.hot_limit} / 실검 {settings.search_limit} / "
            f"속보 {settings.breaking_limit}개 "
            f"(주기 {settings.breaking_interval}초) / 주기 {settings.refresh_interval}초 / "
            f"접힘 {_format_seconds(settings.fold_duration_sec)}초 / "
            f"카테고리 {_category_limit_log_text(settings.category_limits)}",
        )
        if self.auto_enabled and not self.crawling:
            self.next_run_at = time.time() + settings.refresh_interval
            self.breaking_next_run_at = time.time()
        if apply_now and not self.crawling:
            self._breaking_after_main = True
            self._start_crawl("설정 적용")
        else:
            self._set_controls_enabled(True)
            self.var_footer.set("설정이 저장되었습니다.")

    # ------------------------------------------------------------ naver blog
    def _refresh_blog_labels(self) -> None:
        if not hasattr(self, "var_blog_status"):
            return
        config = self.blog_config if isinstance(self.blog_config, dict) else {}
        try:
            state = naver_blog.load_state()
            pending = len(state.get("queue") or [])
            posted = len(state.get("posted") or [])
            failed = len(state.get("failed") or [])
        except Exception:
            pending = posted = failed = 0
        self.blog_pending_count = pending
        daily_limit = naver_blog.get_daily_limit(config)
        try:
            today_count = naver_blog.daily_posted_count()
        except Exception:
            today_count = 0
        if self.blog_logging_in:
            status = "로그인 대기 중… (열린 Chrome 창에서 로그인)"
        elif self.blog_logging_out:
            status = "세션 종료 중…"
        elif not str(config.get("logged_in_at") or "").strip():
            status = "로그인 필요 · [네이버 로그인] 버튼을 눌러주세요"
        else:
            stamp = str(config.get("logged_in_at") or "")[:16].replace("T", " ")
            status = f"로그인됨 ({stamp})"
            if self.blog_posting:
                status += " · 게시 중…"
            elif pending > 0 and today_count >= daily_limit:
                status += f" · 오늘 게시 한도 도달({today_count}/{daily_limit})"
            elif pending > 0 and not naver_blog.is_posting_allowed_now(config):
                status += f" · 게시 시간 외({naver_blog.posting_window_label(config)})"
        self.var_blog_status.set("상태: " + status)
        self.var_blog_queue.set(
            f"대기 {pending}개 · 오늘 {today_count}/{daily_limit}개 · "
            f"게시 완료 {posted}개 · 실패 {failed}개 · "
            f"간격 {naver_blog.get_post_interval_minutes(config)}분"
        )
        try:
            self.notebook.tab(
                self.tab_blog, text=f"네이버 블로그 ({pending})"
            )
        except Exception:
            pass

    def _sync_blog_queue(self, news: list[dict], search: list[dict]) -> None:
        include_search = bool(self.blog_config.get("include_search", False))
        initial = not self.blog_initial_sync_done
        self.blog_initial_sync_done = True
        try:
            added = naver_blog.observe_inventory(
                news,
                search,
                include_search=include_search,
                initial=initial,
            )
        except Exception as exc:
            self._log("error", f"네이버 블로그 대기열 갱신 실패: {exc}")
            return
        removed_stale: list[dict] = []
        if not self.blog_posting:
            try:
                removed_stale = naver_blog.prune_stale_queue(news, search)
            except Exception as exc:
                self._log("warn", f"네이버 블로그 지난 대기열 정리 실패: {exc}")
        self._refresh_blog_labels()
        if removed_stale:
            names = ", ".join(
                str(item.get("keyword") or item.get("blogTitle") or "")[:22]
                for item in removed_stale[:3]
            )
            more = " 외" if len(removed_stale) > 3 else ""
            self._log(
                "info",
                f"네이버 블로그 대기열에서 지난 이슈 {len(removed_stale)}개 정리: {names}{more}",
            )
        if added:
            names = ", ".join(
                str(item.get("keyword") or item.get("blogTitle") or "")[:24]
                for item in added[:3]
            )
            more = " 외" if len(added) > 3 else ""
            self._log(
                "info",
                f"네이버 블로그 대기열 +{len(added)}개: {names}{more}",
            )
            if not str(self.blog_config.get("logged_in_at") or "").strip():
                self._log(
                    "warn",
                    "네이버 로그인이 필요합니다. [네이버 로그인] 버튼을 눌러주세요.",
                )
        self._maybe_start_blog_post()

    def _read_blog_form(self) -> dict | None:
        try:
            max_count = int(str(self.var_blog_max.get()).strip())
        except ValueError:
            max_count = 0
        if not (1 <= max_count <= 5):
            messagebox.showerror(
                "입력 오류",
                "회당 최대 게시 수는 1~5 사이여야 합니다.",
                parent=self.root,
            )
            return None
        try:
            daily_limit = int(str(self.var_blog_daily.get()).strip())
        except ValueError:
            daily_limit = 0
        if not (
            naver_blog.DAILY_LIMIT_MIN
            <= daily_limit
            <= naver_blog.DAILY_LIMIT_MAX
        ):
            messagebox.showerror(
                "입력 오류",
                "하루 최대 게시 수는 "
                f"{naver_blog.DAILY_LIMIT_MIN}~{naver_blog.DAILY_LIMIT_MAX} 사이여야 합니다.",
                parent=self.root,
            )
            return None
        try:
            interval_minutes = int(str(self.var_blog_interval.get()).strip())
        except ValueError:
            interval_minutes = 0
        if not (
            naver_blog.POST_INTERVAL_MIN
            <= interval_minutes
            <= naver_blog.POST_INTERVAL_MAX
        ):
            messagebox.showerror(
                "입력 오류",
                "게시 간격은 "
                f"{naver_blog.POST_INTERVAL_MIN}~{naver_blog.POST_INTERVAL_MAX}분 사이여야 합니다.",
                parent=self.root,
            )
            return None
        start_hour, end_hour = self._read_blog_posting_hours()
        if start_hour is None or end_hour is None:
            messagebox.showerror(
                "입력 오류",
                "게시 가능 시간은 시작 시각이 종료 시각보다 빨라야 합니다.",
                parent=self.root,
            )
            return None
        config = naver_blog.save_config(
            auto_post=bool(self.var_blog_auto.get()),
            include_search=bool(self.var_blog_search.get()),
            max_per_cycle=max_count,
            publish_mode="publish"
            if self.var_blog_mode.get() == "바로 발행"
            else "draft",
            post_start_hour=start_hour,
            post_end_hour=end_hour,
            post_interval_minutes=interval_minutes,
            daily_limit=daily_limit,
            blog_id=str(self.var_blog_id.get() or "").strip(),
        )
        self.blog_config = config
        return config

    def _parse_blog_hour(self, value: object, default: int) -> int:
        try:
            return int(str(value or "").split(":", 1)[0].strip())
        except (TypeError, ValueError):
            return default

    def _read_blog_posting_hours(self) -> tuple[int | None, int | None]:
        start_hour = self._parse_blog_hour(self.var_blog_start.get(), -1)
        end_hour = self._parse_blog_hour(self.var_blog_end.get(), -1)
        if not (0 <= start_hour <= 23) or not (1 <= end_hour <= 24):
            return None, None
        if start_hour >= end_hour:
            return None, None
        return start_hour, end_hour

    def _on_blog_time_change(self, _event=None) -> None:
        start_hour, end_hour = self._read_blog_posting_hours()
        if start_hour is None or end_hour is None:
            messagebox.showerror(
                "입력 오류",
                "게시 종료 시각은 시작 시각보다 늦어야 합니다.",
                parent=self.root,
            )
            saved_start, saved_end = naver_blog.get_posting_hours(self.blog_config)
            self.var_blog_start.set(f"{saved_start:02d}:00")
            self.var_blog_end.set(f"{saved_end:02d}:00")
            return
        try:
            config = naver_blog.save_config(
                post_start_hour=start_hour,
                post_end_hour=end_hour,
            )
        except Exception as exc:
            self._log("error", f"네이버 블로그 게시 시간 저장 실패: {exc}")
            return
        self.blog_config = config
        self.blog_next_attempt_at = 0.0
        self._refresh_blog_labels()
        self._log(
            "success",
            f"네이버 블로그 게시 가능 시간 저장: {naver_blog.posting_window_label(config)}",
        )
        self._maybe_start_blog_post()

    def _on_blog_daily_change(self, _event=None) -> None:
        try:
            daily_limit = int(str(self.var_blog_daily.get()).strip())
        except ValueError:
            daily_limit = 0
        if not (
            naver_blog.DAILY_LIMIT_MIN
            <= daily_limit
            <= naver_blog.DAILY_LIMIT_MAX
        ):
            saved_limit = naver_blog.get_daily_limit(self.blog_config)
            self.var_blog_daily.set(str(saved_limit))
            messagebox.showerror(
                "입력 오류",
                "하루 최대 게시 수는 "
                f"{naver_blog.DAILY_LIMIT_MIN}~{naver_blog.DAILY_LIMIT_MAX} 사이여야 합니다.",
                parent=self.root,
            )
            return
        try:
            config = naver_blog.save_config(daily_limit=daily_limit)
        except Exception as exc:
            self._log("error", f"하루 최대 게시 수 저장 실패: {exc}")
            return
        self.blog_config = config
        self.blog_next_attempt_at = 0.0
        self._refresh_blog_labels()
        self._log(
            "success",
            f"네이버 블로그 하루 최대 게시 수 저장: {daily_limit}개",
        )
        self._maybe_start_blog_post()

    def _on_blog_interval_change(self, _event=None) -> None:
        try:
            interval_minutes = int(str(self.var_blog_interval.get()).strip())
        except ValueError:
            interval_minutes = 0
        if not (
            naver_blog.POST_INTERVAL_MIN
            <= interval_minutes
            <= naver_blog.POST_INTERVAL_MAX
        ):
            saved = naver_blog.get_post_interval_minutes(self.blog_config)
            self.var_blog_interval.set(str(saved))
            messagebox.showerror(
                "입력 오류",
                "게시 간격은 "
                f"{naver_blog.POST_INTERVAL_MIN}~{naver_blog.POST_INTERVAL_MAX}분 사이여야 합니다.",
                parent=self.root,
            )
            return
        try:
            config = naver_blog.save_config(post_interval_minutes=interval_minutes)
        except Exception as exc:
            self._log("error", f"네이버 블로그 게시 간격 저장 실패: {exc}")
            return
        self.blog_config = config
        self.blog_next_attempt_at = 0.0
        self._refresh_blog_labels()
        self._log(
            "success",
            f"네이버 블로그 게시 간격 저장: {interval_minutes}분",
        )
        self._maybe_start_blog_post()

    def _on_blog_option_toggle(self, _event=None) -> None:
        """블로그 체크박스/게시 방식 변경 시 즉시 저장해 재실행 후에도 유지한다."""
        if not hasattr(self, "blog_config"):
            return
        try:
            config = naver_blog.save_config(
                auto_post=bool(self.var_blog_auto.get()),
                include_search=bool(self.var_blog_search.get()),
                publish_mode="publish"
                if self.var_blog_mode.get() == "바로 발행"
                else "draft",
            )
        except Exception as exc:
            self._log("error", f"네이버 블로그 설정 저장 실패: {exc}")
            return
        self.blog_config = config
        self._refresh_blog_labels()
        self._log(
            "success",
            "네이버 블로그 설정 자동 저장: "
            f"자동 게시 {'켜짐' if config.get('auto_post') else '꺼짐'} · "
            f"실시간 검색 게시 {'켜짐' if config.get('include_search') else '꺼짐'} · "
            f"{'바로 발행' if config.get('publish_mode') == 'publish' else '임시저장'}",
        )
        self._maybe_start_blog_post()

    def _on_blog_save(self) -> None:
        config = self._read_blog_form()
        if config is None:
            return
        self._refresh_blog_labels()
        self._log("success", "네이버 블로그 설정을 저장했습니다.")
        self._maybe_start_blog_post()

    def _on_blog_login(self) -> None:
        if self.blog_logging_in or self.blog_logging_out or self.blog_posting:
            return
        config = self._read_blog_form()
        if config is None:
            return
        self.blog_config = config
        self.blog_logging_in = True
        self._refresh_blog_labels()
        self._log("info", "네이버 로그인 창을 엽니다. 열린 Chrome 창에서 직접 로그인해 주세요.")

        def worker() -> None:
            try:
                result = naver_blog.login_naver_blog(
                    emit=lambda level, text: self.queue.put(("log", level, text))
                )
                self.queue.put(("blog_login_done", result))
            except Exception as exc:
                self.queue.put(("blog_login_error", str(exc)))

        threading.Thread(target=worker, daemon=True).start()

    def _on_blog_logout(self) -> None:
        if self.blog_logging_in or self.blog_logging_out or self.blog_posting:
            return
        if not messagebox.askyesno(
            "세션 종료",
            "저장된 네이버 로그인 세션을 종료할까요?\n"
            "종료 후 자동 게시하려면 [네이버 로그인]을 다시 눌러야 합니다.",
            parent=self.root,
        ):
            return
        self.blog_logging_out = True
        self._refresh_blog_labels()
        self.var_footer.set("네이버 로그인 세션 종료 중…")

        def worker() -> None:
            try:
                result = naver_blog.logout_naver_blog()
                self.queue.put(("blog_logout_done", result))
            except Exception as exc:
                self.queue.put(("blog_logout_error", str(exc)))

        threading.Thread(target=worker, daemon=True).start()

    def _maybe_start_blog_post(self) -> None:
        if self.blog_posting or self.blog_logging_in or self.blog_logging_out:
            return
        if self.crawling:
            return
        if self.blog_pending_count <= 0:
            return
        if time.time() < self.blog_next_attempt_at:
            return
        config = naver_blog.load_config()
        self.blog_config = config
        if not str(config.get("logged_in_at") or "").strip():
            return
        if not bool(config.get("auto_post", True)):
            return
        daily_limit = naver_blog.get_daily_limit(config)
        if naver_blog.daily_posted_count() >= daily_limit:
            self.blog_next_attempt_at = time.time() + max(
                60.0, naver_blog.seconds_until_daily_reset()
            )
            self._refresh_blog_labels()
            return
        if not naver_blog.is_posting_allowed_now(config):
            self.blog_next_attempt_at = time.time() + max(
                1.0, naver_blog.seconds_until_posting_window_open(config)
            )
            self._refresh_blog_labels()
            return
        wait_seconds = naver_blog.seconds_until_next_post(config)
        if wait_seconds > 0:
            self.blog_next_attempt_at = time.time() + wait_seconds
            return
        self._start_blog_post_batch(manual=False)

    def _start_blog_post_batch(self, *, manual: bool) -> None:
        if self.blog_posting or self.blog_logging_in or self.blog_logging_out:
            return
        try:
            state = naver_blog.load_state()
            pending = len(state.get("queue") or [])
        except Exception:
            pending = 0
        if pending <= 0:
            self._refresh_blog_labels()
            if manual:
                self._log("info", "네이버 블로그 대기 중인 새 이슈가 없습니다.")
            return
        config = naver_blog.load_config()
        self.blog_config = config
        if not manual and not bool(config.get("auto_post", True)):
            return
        if not manual and time.time() < self.blog_next_attempt_at:
            return
        daily_limit = naver_blog.get_daily_limit(config)
        today_count = naver_blog.daily_posted_count()
        if today_count >= daily_limit:
            wait_seconds = max(60.0, naver_blog.seconds_until_daily_reset())
            self.blog_next_attempt_at = time.time() + wait_seconds
            self._refresh_blog_labels()
            if manual:
                self._log(
                    "info",
                    f"오늘 게시 한도({today_count}/{daily_limit}개)에 도달했습니다. "
                    "내일 00:00(KST) 이후 다시 게시할 수 있습니다.",
                )
            return
        if not naver_blog.is_posting_allowed_now(config):
            wait_seconds = max(
                1.0, naver_blog.seconds_until_posting_window_open(config)
            )
            self.blog_next_attempt_at = time.time() + wait_seconds
            self._refresh_blog_labels()
            if manual:
                self._log(
                    "info",
                    "현재는 게시 가능 시간이 아닙니다. 게시 가능 시간: "
                    f"{naver_blog.posting_window_label(config)} "
                    f"(다음 가능 시간까지 약 {int(round(wait_seconds / 60))}분)",
                )
            return
        if not manual:
            wait_seconds = naver_blog.seconds_until_next_post(config)
            if wait_seconds > 0:
                self.blog_next_attempt_at = time.time() + wait_seconds
                self._refresh_blog_labels()
                return
        limit = max(1, min(5, int(config.get("max_per_cycle") or 1)))
        if manual:
            limit = min(limit, pending)
        self.blog_posting = True
        self._refresh_blog_labels()
        self._log(
            "info",
            f"네이버 블로그 게시 시작 ({'수동' if manual else '자동'} · 최대 {limit}개 · 대기 {pending}개)",
        )

        def worker() -> None:
            emit = lambda level, text: self.queue.put(("log", level, text))
            results: list[dict] = []
            try:
                for index in range(limit):
                    latest = naver_blog.load_config()
                    if not manual and not bool(latest.get("auto_post", True)):
                        break
                    result = naver_blog.process_next_queued_item(latest, emit=emit)
                    results.append(result if isinstance(result, dict) else {"ok": False, "error": str(result)})
                    if not result.get("ok") or result.get("empty"):
                        break
                    if index + 1 < limit:
                        time.sleep(1)
                self.queue.put(("blog_post_done", results, manual))
            except Exception as exc:
                self.queue.put(("blog_post_error", str(exc), manual))

        threading.Thread(target=worker, daemon=True).start()

    def _on_blog_process_now(self) -> None:
        if self.blog_logging_in or self.blog_logging_out or self.blog_posting:
            return
        config = self._read_blog_form()
        if config is None:
            return
        self.blog_config = config
        self._start_blog_post_batch(manual=True)

    def _on_blog_clear_queue(self) -> None:
        if self.blog_posting or self.blog_logging_out:
            return
        try:
            pending = naver_blog.pending_count()
        except Exception:
            pending = 0
        if pending > 0 and not messagebox.askyesno(
            "대기열 비우기",
            f"게시 대기 중인 새 이슈 {pending}개를 모두 삭제할까요?\n"
            "이미 본 이슈로 기록되므로 나중에 자동으로 다시 추가되지 않습니다.",
            parent=self.root,
        ):
            return
        try:
            count = naver_blog.clear_queue()
        except Exception as exc:
            self._log("error", f"네이버 블로그 대기열 비우기 실패: {exc}")
            return
        self.blog_next_attempt_at = 0.0
        self._refresh_blog_labels()
        self._log("info", f"네이버 블로그 대기열을 비웠습니다. ({count}개)")

    def _auto_start_on_launch(self) -> None:
        if self._launch_auto_started:
            return
        self._launch_auto_started = True
        if self.auto_enabled:
            return
        self.auto_enabled = True
        self.btn_auto.configure(text="■ 자동 수집 중지", style="Danger.TButton")
        self._log(
            "success",
            f"운영툴 실행 시 자동 수집을 시작합니다. (주기 {self.settings.refresh_interval}초 · "
            f"속보 {self.settings.breaking_interval}초)",
        )
        if not self.crawling:
            self.next_run_at = time.time()
        if not self.breaking_crawling:
            self.breaking_next_run_at = time.time()
        self._update_auto_labels()

    def _toggle_auto(self) -> None:
        if self.auto_enabled:
            self.auto_enabled = False
            self.next_run_at = None
            self.breaking_next_run_at = None
            self.btn_auto.configure(text="▶ 자동 수집 시작", style="Success.TButton")
            self._log("info", "자동 수집을 중지했습니다.")
            self.var_footer.set("자동 수집 중지됨")
        else:
            self.auto_enabled = True
            self.btn_auto.configure(text="■ 자동 수집 중지", style="Danger.TButton")
            self._log(
                "success",
                f"자동 수집 시작 (주기 {self.settings.refresh_interval}초 · "
                f"속보 {self.settings.breaking_interval}초)",
            )
            if not self.crawling:
                self.next_run_at = time.time()
            if not self.breaking_crawling:
                self.breaking_next_run_at = time.time()
        self._update_auto_labels()

    def _start_crawl(self, trigger: str) -> None:
        if self.crawling or self.breaking_crawling:
            return
        settings = self.settings
        self.crawling = True
        self.crawl_started_at = time.time()
        self.next_run_at = None
        self._set_controls_enabled(False)
        self.progress.start(12)
        self.var_auto_state.set(f"상태: 수집 중… ({trigger})")
        self.var_footer.set(f"수집 중… ({trigger})")
        self._update_auto_labels()
        threading.Thread(
            target=self._crawl_worker, args=(trigger, settings), daemon=True
        ).start()

    def _crawl_worker(self, trigger: str, settings: Settings) -> None:
        def emit(level: str, text: str) -> None:
            self.queue.put(("log", level, text))

        out_stream = _QueueLogStream(emit, "info")
        err_stream = _QueueLogStream(emit, "warn")
        started = time.time()
        self.queue.put(("crawl_started", trigger))
        try:
            fetch.set_inventory_limits(settings.hot_limit, settings.search_limit)
            fetch.set_category_limits(settings.category_limits)
            with contextlib.redirect_stdout(
                out_stream
            ), contextlib.redirect_stderr(err_stream):
                fetch.get_inventory_limits()  # _RUNTIME_LIMITS 확인
                data = fetch.build_data(debug=False, include_breaking=False)
                sync_result = fetch.save_data(data)
                try:
                    summary_backfill = fetch.backfill_inventory_summaries()
                except Exception as exc:
                    summary_backfill = {"ok": False, "error": str(exc)}
                if isinstance(sync_result, dict):
                    sync_result = {**sync_result, "summary_backfill": summary_backfill}
            out_stream.flush()
            err_stream.flush()
            elapsed = time.time() - started
            self.queue.put(
                (
                    "crawl_finished",
                    started,
                    elapsed,
                    data.get("updatedAt", ""),
                    sync_result,
                )
            )
            try:
                news, search, state = load_inventory_snapshot()
                self.queue.put(("inventory_loaded", news, search, state))
            except Exception as exc:
                self.queue.put(("inventory_error", str(exc)))
        except Exception as exc:
            elapsed = time.time() - started
            self.queue.put(("crawl_error", str(exc), elapsed))

    def _start_breaking_crawl(self, trigger: str) -> None:
        if self.crawling or self.breaking_crawling:
            return
        settings = self.settings
        self.breaking_crawling = True
        self.breaking_next_run_at = None
        self._set_controls_enabled(False)
        self.progress.start(12)
        self.var_footer.set(f"속보 수집 중… ({trigger})")
        self._update_auto_labels()
        threading.Thread(
            target=self._breaking_worker, args=(trigger, settings), daemon=True
        ).start()

    def _breaking_worker(self, trigger: str, settings: Settings) -> None:
        started = time.time()
        try:
            fetch.set_breaking_settings(
                settings.breaking_limit, settings.breaking_interval
            )
            result = fetch.sync_breaking_news(
                limit=settings.breaking_limit,
                interval=settings.breaking_interval,
            )
            try:
                news, search, state = load_inventory_snapshot()
                self.queue.put(("inventory_loaded", news, search, state))
            except Exception:
                pass
            self.queue.put(("breaking_finished", result, started, trigger))
        except Exception as exc:
            self.queue.put(("breaking_error", str(exc), started, trigger))

    def _handle_breaking_finished(
        self, result: object, started: float, trigger: str
    ) -> None:
        self.breaking_crawling = False
        self.progress.stop()
        self._set_controls_enabled(True)
        elapsed = time.time() - started
        if isinstance(result, dict) and result.get("ok"):
            count = int(result.get("count") or 0)
            self._log(
                "info",
                f"속보 수집 완료 ({trigger}) · {count}개 · {elapsed:.1f}초 · "
                f"주기 {self.settings.breaking_interval}초",
            )
            self.var_footer.set(f"속보 수집 완료 · {count}개")
        else:
            error = (
                str(result.get("error") or "알 수 없는 오류")
                if isinstance(result, dict)
                else str(result)
            )
            self._log("warn", f"속보 수집 실패 ({trigger}): {error}")
            self.var_footer.set("속보 수집 실패 · 로그 확인")
        if self.auto_enabled:
            self.breaking_next_run_at = max(
                time.time() + 1, started + self.settings.breaking_interval
            )
        else:
            self.breaking_next_run_at = None
        self._update_auto_labels()

    def _handle_breaking_error(
        self, error: str, started: float, trigger: str
    ) -> None:
        self.breaking_crawling = False
        self.progress.stop()
        self._set_controls_enabled(True)
        self._log(
            "error",
            f"속보 수집 실패 ({trigger}) · {time.time() - started:.1f}초: {error}",
        )
        self.var_footer.set("속보 수집 실패 · 로그 확인")
        if self.auto_enabled:
            self.breaking_next_run_at = time.time() + self.settings.breaking_interval
        else:
            self.breaking_next_run_at = None
        self._update_auto_labels()

    def _handle_crawl_finished(
        self, started: float, elapsed: float, updated_at: str, sync_result: object
    ) -> None:
        self.crawling = False
        self.progress.stop()
        self._set_controls_enabled(True)
        stamp = time.strftime("%H:%M:%S")
        self.last_crawl_text = f"{stamp} · {elapsed:.1f}초"
        self.var_last.set(f"마지막 수집: {self.last_crawl_text}")

        result = sync_result if isinstance(sync_result, dict) else {}
        if result.get("ok"):
            self._log(
                "success",
                f"수집 완료 · {elapsed:.1f}초 · {updated_at[:16].replace('T', ' ')}",
            )
            self._log(
                "info",
                "인벤토리 반영: "
                f"핫뉴스 +{result.get('news_upsert', 0)} ~{result.get('news_delete', 0)} / "
                f"실시간 검색 +{result.get('search_upsert', 0)} ~{result.get('search_delete', 0)}",
            )
            summary_backfill = result.get("summary_backfill")
            if isinstance(summary_backfill, dict):
                if summary_backfill.get("ok"):
                    self._log(
                        "info",
                        "AI 요약 백필: "
                        f"{summary_backfill.get('updated', 0)}개 갱신 · "
                        f"실패 {summary_backfill.get('failed', 0)}개",
                    )
                elif summary_backfill.get("error"):
                    self._log(
                        "warn",
                        f"AI 요약 백필 실패: {summary_backfill.get('error')}",
                    )
            self.var_footer.set(f"수집 완료 · {self.last_crawl_text}")
        else:
            reason = result.get("error", "알 수 없는 오류")
            self._log(
                "warn",
                f"수집은 완료되었지만 Supabase 동기화에 실패했습니다: {reason}",
            )
            self.var_footer.set("수집 완료 · Supabase 동기화 실패 (로그 확인)")

        if self.auto_enabled:
            interval = self.settings.refresh_interval
            self.next_run_at = max(time.time() + 1, started + interval)
            self._log(
                "info",
                f"다음 자동 수집까지 약 {max(1, int(round(self.next_run_at - time.time())))}초",
            )
        else:
            self.next_run_at = None
        if self._breaking_after_main:
            self._breaking_after_main = False
            if not self.breaking_crawling:
                self._start_breaking_crawl("설정 적용")
        self._update_auto_labels()

    def _handle_crawl_error(self, error: str, elapsed: float) -> None:
        self.crawling = False
        self._breaking_after_main = False
        self.progress.stop()
        self._set_controls_enabled(True)
        self._log("error", f"수집 실패 ({elapsed:.1f}초): {error}")
        self.var_footer.set("수집 실패 · 로그 탭을 확인하세요.")
        self.last_crawl_text = f"{time.strftime('%H:%M:%S')} · 실패"
        self.var_last.set(f"마지막 수집: {self.last_crawl_text}")
        if self.auto_enabled:
            self.next_run_at = time.time() + self.settings.refresh_interval
        else:
            self.next_run_at = None
        self._update_auto_labels()

    # ------------------------------------------------------------ tick/status
    def _tick(self) -> None:
        if self.auto_enabled and not self.crawling and not self.breaking_crawling:
            if self.next_run_at is None:
                self.next_run_at = time.time() + self.settings.refresh_interval
            elif time.time() >= self.next_run_at:
                self._start_crawl("자동")
        if self.auto_enabled and not self.crawling and not self.breaking_crawling:
            if self.breaking_next_run_at is None:
                self.breaking_next_run_at = (
                    time.time() + self.settings.breaking_interval
                )
            elif time.time() >= self.breaking_next_run_at:
                self._start_breaking_crawl("자동")
        if (
            not self.blog_posting
            and not self.blog_logging_in
            and not self.blog_logging_out
            and self.blog_pending_count > 0
            and not self.crawling
        ):
            self._maybe_start_blog_post()
        self._update_auto_labels()
        self.root.after(250, self._tick)

    def _update_auto_labels(self) -> None:
        if self.crawling:
            self.var_auto_state.set(
                "상태: 수집 중…"
                + (" (자동)" if self.auto_enabled else " (수동)")
            )
        elif self.auto_enabled:
            self.var_auto_state.set("상태: 자동 수집 켜짐")
        else:
            self.var_auto_state.set("상태: 중지됨")

        if self.auto_enabled:
            if self.crawling:
                self.var_next.set("다음 수집: 수집 완료 후 예약")
            elif self.next_run_at is not None:
                remaining = max(0, int(round(self.next_run_at - time.time())))
                self.var_next.set(f"다음 수집: {remaining}초 후")
            else:
                self.var_next.set("다음 수집: 준비 중")
            if self.breaking_crawling:
                self.var_next.set(self.var_next.get() + " · 속보 수집 중")
            elif self.breaking_next_run_at is not None:
                breaking_remaining = max(
                    0, int(round(self.breaking_next_run_at - time.time()))
                )
                self.var_next.set(
                    self.var_next.get() + f" · 속보: {breaking_remaining}초 후"
                )
        else:
            self.var_next.set("다음 수집: --")

        self.var_last.set(
            f"마지막 수집: {self.last_crawl_text} · DB 동기화: {self.last_sync_text}"
        )

    def _open_news_row(self, event) -> None:
        row_id = self.tree_news.identify_row(event.y)
        if not row_id:
            return
        idx = self.tree_news.index(row_id)
        if 0 <= idx < len(self.news_items):
            self._open_item(self.news_items[idx])

    def _open_search_row(self, event) -> None:
        row_id = self.tree_search.identify_row(event.y)
        if not row_id:
            return
        idx = self.tree_search.index(row_id)
        if 0 <= idx < len(self.search_items):
            self._open_item(self.search_items[idx])

    def _open_breaking_row(self, event) -> None:
        row_id = self.tree_breaking.identify_row(event.y)
        if not row_id:
            return
        idx = self.tree_breaking.index(row_id)
        if not (0 <= idx < len(self.breaking_items)):
            return
        item = self.breaking_items[idx]
        url = str(item.get("url") or "").strip()
        if not url:
            self._log("warn", "속보 항목에 원문 URL이 없습니다.")
            return
        try:
            webbrowser.open(url, new=2)
            self._log("info", f"속보 원문 열기: {item.get('title', '')} → {url}")
        except Exception as exc:
            self._log("error", f"브라우저 열기 실패: {exc}")

    def _open_item(self, item: dict) -> None:
        url = item.get("originalUrl") or item.get("url")
        if not url:
            self._log("warn", f"'{item.get('keyword', '')}' 항목에 원문 URL이 없습니다.")
            return
        try:
            webbrowser.open(str(url), new=2)
            self._log("info", f"원문 열기: {item.get('keyword', '')} → {url}")
        except Exception as exc:
            self._log("error", f"브라우저 열기 실패: {exc}")

    # ------------------------------------------------------------ close
    def _on_close(self) -> None:
        if self.crawling or self.breaking_crawling:
            if not messagebox.askokcancel(
                "종료 확인",
                "수집이 진행 중입니다. 종료하시겠습니까?",
                parent=self.root,
            ):
                return
        self.root.destroy()


def main() -> int:
    root = tk.Tk()
    root.title("핫뉴스 운영툴")
    root.geometry("1220x800")
    root.minsize(980, 640)
    OpsToolApp(root)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
