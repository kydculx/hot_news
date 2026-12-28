"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  SyntheticEvent,
} from "react";

import { normalizeSearchText } from "@/lib/search-match";
import type { Item } from "@/lib/types";

interface SearchOverlayProps {
  items: Item[];
  loading?: boolean;
  suspended?: boolean;
  onClose: () => void;
  onSelect: (item: Item) => void;
}

const SUGGESTION_LIMIT = 8;
const SEARCH_DEBOUNCE_MS = 500;
const CLIENT_SEARCH_CACHE_TTL_MS = 20_000;
const CLIENT_SEARCH_CACHE_LIMIT = 60;
const clientSearchCache = new Map<
  string,
  { items: Item[]; total: number; expiresAt: number }
>();

function readClientSearchCache(
  key: string
): { items: Item[]; total: number } | null {
  const entry = clientSearchCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    clientSearchCache.delete(key);
    return null;
  }
  return { items: entry.items, total: entry.total };
}

function writeClientSearchCache(
  key: string,
  items: Item[],
  total: number
): void {
  clientSearchCache.set(key, {
    items,
    total,
    expiresAt: Date.now() + CLIENT_SEARCH_CACHE_TTL_MS,
  });
  if (clientSearchCache.size > CLIENT_SEARCH_CACHE_LIMIT) {
    const oldest = clientSearchCache.keys().next().value;
    if (oldest !== undefined) clientSearchCache.delete(oldest);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightedText({
  text,
  tokens,
}: {
  text: string;
  tokens: string[];
}) {
  if (!text || !tokens.length) return <>{text}</>;
  const pattern = tokens
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  if (!pattern) return <>{text}</>;
  const lowerTokens = new Set(tokens.map((token) => token.toLowerCase()));
  const parts = text.split(new RegExp(`(${pattern})`, "gi"));
  return (
    <>
      {parts.map((part, index) =>
        lowerTokens.has(part.toLowerCase()) ? (
          <mark
            key={index}
            className="rounded-[3px] bg-[#7dd3fc]/15 px-0.5 font-extrabold text-[#bae6fd]"
          >
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        )
      )}
    </>
  );
}

function resultKey(item: Item): string {
  return `${item.mode ?? "news"}:${item.keyword}`;
}

export default function SearchOverlay({
  items,
  loading = false,
  suspended = false,
  onClose,
  onSelect,
}: SearchOverlayProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [results, setResults] = useState<Item[]>([]);
  const [resultsQuery, setResultsQuery] = useState("");
  const [total, setTotal] = useState(0);
  const [searching, setSearching] = useState(false);
  const [pending, setPending] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [composeNonce, setComposeNonce] = useState(0);
  const requestIdRef = useRef(0);
  const composingRef = useRef(false);
  const immediateRetryRef = useRef(false);
  const restoreFocusRef = useRef(true);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const resultRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    inputRef.current?.focus();
    return () => {
      if (
        restoreFocusRef.current &&
        previous &&
        document.contains(previous)
      ) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (suspended) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      restoreFocusRef.current = true;
      inputRef.current?.blur();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, suspended]);

  useEffect(() => {
    if (!suspended) return;
    composingRef.current = false;
    setPending(false);
    setSearching(false);
  }, [suspended]);

  const handleClose = () => {
    restoreFocusRef.current = true;
    inputRef.current?.blur();
    onClose();
  };

  const handleSelect = (item: Item) => {
    restoreFocusRef.current = false;
    inputRef.current?.blur();
    onSelect(item);
  };

  const normalizedQuery = normalizeSearchText(query);
  const tokens = useMemo(
    () => normalizedQuery.split(" ").filter(Boolean),
    [normalizedQuery]
  );

  const suggestions = useMemo(() => {
    const hot = items
      .filter(
        (item) =>
          item.hot && Number.isFinite(Number(item.hotRank))
      )
      .slice()
      .sort((a, b) => (Number(a.hotRank) || 999) - (Number(b.hotRank) || 999));
    const source = hot.length ? hot : items;
    const seen = new Set<string>();
    const out: Item[] = [];
    for (const item of source) {
      const key = normalizeSearchText(item.keyword);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= SUGGESTION_LIMIT) break;
    }
    return out;
  }, [items]);

  useEffect(() => {
    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    if (composingRef.current) {
      setPending(true);
      setSearching(false);
      return;
    }
    if (!normalizedQuery) {
      setResults([]);
      setResultsQuery("");
      setTotal(0);
      setSearching(false);
      setPending(false);
      setSearchError(false);
      return;
    }
    const cached = readClientSearchCache(normalizedQuery);
    if (cached) {
      setResults(cached.items);
      setResultsQuery(normalizedQuery);
      setTotal(cached.total);
      setSearching(false);
      setPending(false);
      setSearchError(false);
      return;
    }
    setPending(true);
    setSearching(false);
    setSearchError(false);
    setResults([]);
    setResultsQuery("");
    setTotal(0);
    const controller = new AbortController();
    const immediate = immediateRetryRef.current;
    immediateRetryRef.current = false;
    const timer = window.setTimeout(
      () => {
        setPending(false);
        setSearching(true);
        setResults([]);
        setTotal(0);
        void (async () => {
          try {
            const res = await fetch(
              `/api/search?q=${encodeURIComponent(normalizedQuery)}`,
              { signal: controller.signal, cache: "no-store" }
            );
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const payload = (await res.json()) as {
              items?: unknown;
              total?: unknown;
            };
            const nextItems = Array.isArray(payload.items)
              ? (payload.items as Item[])
              : [];
            const rawTotal = Number(payload.total);
            const nextTotal = Number.isFinite(rawTotal)
              ? rawTotal
              : nextItems.length;
            if (requestIdRef.current !== requestId) return;
            writeClientSearchCache(normalizedQuery, nextItems, nextTotal);
            setResults(nextItems);
            setResultsQuery(normalizedQuery);
            setTotal(nextTotal);
            setSearching(false);
            setSearchError(false);
          } catch (error) {
            if (
              controller.signal.aborted ||
              requestIdRef.current !== requestId
            ) {
              return;
            }
            console.warn("search failed:", error);
            setResults([]);
            setResultsQuery("");
            setTotal(0);
            setSearching(false);
            setSearchError(true);
          }
        })();
      },
      immediate ? 0 : SEARCH_DEBOUNCE_MS
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [normalizedQuery, retryNonce, composeNonce]);

  useEffect(() => {
    setActiveIndex(0);
  }, [normalizedQuery]);

  const resultsMatch = resultsQuery === normalizedQuery;
  const viewResults = resultsMatch ? results : [];
  const viewTotal = resultsMatch ? total : 0;

  useEffect(() => {
    if (!normalizedQuery || !viewResults.length) return;
    const node = resultRefs.current[activeIndex];
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, normalizedQuery, viewResults]);

  const handleInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>
  ) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      if (!viewResults.length) return;
      event.preventDefault();
      setActiveIndex((prev) => Math.min(viewResults.length - 1, prev + 1));
      return;
    }
    if (event.key === "ArrowUp") {
      if (!viewResults.length) return;
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (event.key === "Enter") {
      const picked = viewResults[activeIndex];
      if (!picked) return;
      event.preventDefault();
      handleSelect(picked);
    }
  };

  const handlePanelKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>
  ) => {
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      )
    ).filter((element) => element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleImageError = (event: SyntheticEvent<HTMLImageElement>) => {
    event.currentTarget.style.display = "none";
  };

  const showResults = normalizedQuery.length > 0;

  // 상세 화면이 열려 있는 동안에는 검색 상태(입력어·결과)를 유지한 채 DOM만 숨긴다.
  if (suspended) return null;

  return (
    <div
      className="search-overlay fixed inset-0 z-[60] flex items-center justify-center sm:p-4"
      role="presentation"
    >
      <div
        className="search-backdrop absolute inset-0 bg-[#04070d]/80 backdrop-blur-[3px]"
        onClick={handleClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="뉴스 검색"
        className="search-panel relative flex h-full w-full flex-col overflow-hidden border border-[#233044] bg-[#0c121c] shadow-[0_30px_90px_rgba(0,0,0,0.65)] sm:h-[min(720px,84dvh)] sm:max-w-[640px] sm:rounded-2xl"
        onKeyDown={handlePanelKeyDown}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[#1b2637] bg-[#0d141f] px-3 py-3 sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-[#26364b] bg-[#101927] px-3.5 py-2.5 transition-colors focus-within:border-[#3b82f6]/70">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-[17px] w-[17px] shrink-0 text-[#7dd3fc]"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.6-3.6" />
            </svg>
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onBlur={() => {
                composingRef.current = false;
              }}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={(event) => {
                composingRef.current = false;
                setQuery(event.currentTarget.value);
                setComposeNonce((value) => value + 1);
              }}
              onKeyDown={handleInputKeyDown}
              placeholder="뉴스·키워드 검색"
              aria-label="뉴스·키워드 검색"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[16px] font-semibold text-white outline-none placeholder:font-medium placeholder:text-[#66758a] [&::-webkit-search-cancel-button]:hidden"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                aria-label="검색어 지우기"
                className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#223044] text-[#cbd5e1] transition-colors hover:bg-[#2d3f57] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-[13px] w-[13px]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="검색 닫기"
            className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#26364b] bg-[#101927] text-[#cbd5e1] transition-colors hover:border-[#3a4e68] hover:bg-[#172235] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-[17px] w-[17px]"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="search-results min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4 sm:py-4">
          {!showResults ? (
            <div className="flex flex-col gap-4">
              <div>
                <div className="mb-2 px-1 text-[11.5px] font-extrabold tracking-[0.2px] text-[#8293a8]">
                  추천 키워드
                </div>
                {loading ? (
                  <div className="px-1 py-3 text-[13px] text-[#7b8ba0]">
                    데이터를 불러오는 중…
                  </div>
                ) : suggestions.length ? (
                  <div className="flex flex-wrap gap-2">
                    {suggestions.map((item) => (
                      <button
                        key={`suggest-${resultKey(item)}`}
                        type="button"
                        onClick={() => {
                          setQuery(item.keyword);
                          inputRef.current?.focus();
                        }}
                        className="max-w-full cursor-pointer truncate rounded-full border border-[#2a3a4f] bg-[#121c2b] px-3.5 py-2 text-[13px] font-bold text-[#dbe6f3] transition-colors hover:border-[#3b82f6]/60 hover:bg-[#17263b] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
                      >
                        {item.keyword}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="px-1 py-3 text-[13px] text-[#7b8ba0]">
                    검색할 수 있는 뉴스가 없습니다.
                  </div>
                )}
              </div>
              <p className="m-0 px-1 text-[12px] leading-relaxed text-[#6f8096] [word-break:keep-all]">
                전체 기사와 키워드에서 제목·키워드·카테고리로 찾을 수
                있습니다.
              </p>
            </div>
          ) : searchError ? (
            <div className="flex flex-col items-center justify-center gap-2.5 px-4 py-14 text-center">
              <div className="text-[15px] font-extrabold text-[#dbe6f3]">
                검색에 실패했습니다
              </div>
              <div className="text-[12.5px] leading-relaxed text-[#7b8ba0] [word-break:keep-all]">
                잠시 후 다시 시도해 주세요.
              </div>
              <button
                type="button"
                onClick={() => {
                  clientSearchCache.delete(normalizedQuery);
                  immediateRetryRef.current = true;
                  setRetryNonce((value) => value + 1);
                }}
                className="mt-1 cursor-pointer rounded-full border border-[#2a3c55] bg-[#121d2e] px-4 py-2 text-[12.5px] font-bold text-[#dbe6f3] transition-colors hover:border-[#3b82f6]/60 hover:bg-[#17263b] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
              >
                다시 시도
              </button>
            </div>
          ) : searching && !viewResults.length ? (
            <div className="flex flex-col items-center justify-center gap-2.5 px-4 py-14 text-center">
              <span
                aria-hidden="true"
                className="h-6 w-6 animate-spin rounded-full border-2 border-[#2b3b50] border-t-[#7dd3fc]"
              />
              <div className="text-[13px] font-semibold text-[#8fa0b5]">
                검색 중…
              </div>
            </div>
          ) : pending && !viewResults.length ? (
            <div className="min-h-[140px]" aria-hidden="true" />
          ) : viewResults.length ? (
            <>
              <div className="mb-2 flex items-center justify-between gap-2 px-1 text-[11.5px] font-bold text-[#8293a8]">
                <span>검색 결과 {viewTotal}개</span>
                {viewTotal > viewResults.length ? (
                  <span className="font-semibold text-[#66758a]">
                    상위 {viewResults.length}개 표시
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col gap-1.5">
                {viewResults.map((item, index) => {
                  const mode = item.mode ?? "news";
                  const badge =
                    mode === "search"
                      ? "키워드"
                      : item.categoryLabel || "뉴스";
                  const mainTitle =
                    item.aiTitle?.trim() ||
                    item.title?.trim() ||
                    item.keyword;
                  const normalizedTitle = normalizeSearchText(mainTitle);
                  const keywordText = item.keyword.trim();
                  const showKeyword =
                    Boolean(keywordText) &&
                    normalizeSearchText(keywordText) !== normalizedTitle;
                  const active = index === activeIndex;
                  return (
                    <button
                      key={resultKey(item)}
                      ref={(node) => {
                        resultRefs.current[index] = node;
                      }}
                      type="button"
                      onClick={() => handleSelect(item)}
                      onMouseEnter={() => setActiveIndex(index)}
                      onFocus={() => setActiveIndex(index)}
                      className={`search-result flex w-full cursor-pointer items-center gap-3 rounded-2xl border px-2.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] ${
                        active
                          ? "border-[#3b82f6]/55 bg-[#152236]"
                          : "border-transparent bg-[#101927] hover:border-[#2a3a4f] hover:bg-[#141f30]"
                      }`}
                    >
                      <span className="relative block h-[62px] w-[62px] shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[#182435]">
                        <span
                          aria-hidden="true"
                          className="absolute inset-0 flex items-center justify-center text-[16px] font-extrabold text-[#5c718c]"
                        >
                          {keywordText.slice(0, 1) || "N"}
                        </span>
                        {item.image ? (
                          <img
                            src={item.image}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            referrerPolicy="no-referrer"
                            onError={handleImageError}
                            className="relative h-full w-full object-cover"
                          />
                        ) : null}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`shrink-0 rounded-full border px-2 py-[3px] text-[10px] font-extrabold leading-none ${
                              mode === "search"
                                ? "border-[#3f7fd4]/45 bg-[#13233a] text-[#93c5fd]"
                                : "border-[#2b3d55] bg-[#152235] text-[#bae6fd]"
                            }`}
                          >
                            {badge}
                          </span>
                          {showKeyword ? (
                            <span className="min-w-0 truncate text-[11px] font-bold text-[#8da0b8]">
                              <HighlightedText
                                text={keywordText}
                                tokens={tokens}
                              />
                            </span>
                          ) : null}
                        </span>
                        <span className="line-clamp-2 text-[14.5px] font-bold leading-[1.38] tracking-[-0.2px] text-[#f3f6fa] [overflow-wrap:anywhere] [word-break:keep-all]">
                          <HighlightedText text={mainTitle} tokens={tokens} />
                        </span>
                      </span>
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        className="h-[16px] w-[16px] shrink-0 text-[#55667d]"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m9 5 7 7-7 7" />
                      </svg>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-14 text-center">
              <div className="text-[15px] font-extrabold text-[#dbe6f3]">
                검색 결과가 없습니다
              </div>
              <div className="text-[12.5px] leading-relaxed text-[#7b8ba0] [word-break:keep-all]">
                ‘{query.trim()}’와 일치하는 뉴스나 키워드를 찾지 못했습니다.
                <br />
                다른 검색어로 찾아보세요.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
