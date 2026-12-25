"use client";

import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { sourceLabel, tileBackground } from "@/lib/display";
import { annotateGlossary } from "@/lib/glossary";
import { annotateKeySentences } from "@/lib/key-sentence";
import { sanitizeArticleHtml } from "@/lib/sanitize-html";
import { getSafeArticleVideos } from "@/lib/video";
import type { Item } from "@/lib/types";

import ArticleGlance, { stripIntroParagraph } from "./ArticleGlance";
import ArticleWhyCard from "./ArticleWhyCard";
import GlossarySheet from "./GlossarySheet";
import { SourceIconRow } from "./SourceIcon";

export interface FocusOrigin {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FocusedArticleProps {
  item: Item;
  prevItem?: Item | null;
  nextItem?: Item | null;
  origin: FocusOrigin | null;
  isSearch: boolean;
  loading?: boolean;
  loadError?: boolean;
  onClose: () => void;
  onNavigate?: (direction: "prev" | "next") => boolean;
}

interface ArticleSlideProps {
  item: Item;
  isSearch: boolean;
  active: boolean;
  loading?: boolean;
  loadError?: boolean;
  contentRef?: RefObject<HTMLDivElement | null>;
  heroTextRef?: RefObject<HTMLDivElement | null>;
  closeRef?: RefObject<HTMLButtonElement | null>;
  shareRef?: RefObject<HTMLButtonElement | null>;
  badgeRef?: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}

interface ParsedBarValue {
  prefix: string;
  number: number;
  suffix: string;
  decimals: number;
  grouping: boolean;
}

function parseBarValue(text: string): ParsedBarValue | null {
  const match = text.match(/^([^\d-]*)(-?\d[\d,]*(?:\.\d+)?)([\s\S]*)$/);
  if (!match) return null;
  const rawNumber = match[2];
  const number = Number(rawNumber.replace(/,/g, ""));
  if (!Number.isFinite(number)) return null;
  const decimalMatch = rawNumber.match(/\.(\d+)$/);
  return {
    prefix: match[1],
    number,
    suffix: match[3],
    decimals: decimalMatch ? decimalMatch[1].length : 0,
    grouping: rawNumber.includes(","),
  };
}

function formatBarValue(parsed: ParsedBarValue, value: number): string {
  const fixed =
    parsed.decimals > 0 ? value.toFixed(parsed.decimals) : String(Math.round(value));
  let formatted = fixed;
  if (parsed.grouping) {
    const [integerPart, fractionPart] = fixed.split(".");
    const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    formatted = fractionPart !== undefined ? `${grouped}.${fractionPart}` : grouped;
  }
  return `${parsed.prefix}${formatted}${parsed.suffix}`;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function isScrollAtBottom(el: HTMLElement | null): boolean {
  if (!el) return false;
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
}

function ArticleSlide({
  item,
  isSearch,
  active,
  loading,
  loadError,
  contentRef,
  heroTextRef,
  closeRef,
  shareRef,
  badgeRef,
  onClose,
}: ArticleSlideProps) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [shareNotice, setShareNotice] = useState("");
  const [glossaryTerm, setGlossaryTerm] = useState<string | null>(null);
  const [archiveUrl, setArchiveUrl] = useState<string | null>(null);
  const heroRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const compactRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLDivElement | null>(null);
  const slideRef = useRef<HTMLDivElement | null>(null);
  const shareNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setFailedImage(null);
  }, [item.image]);

  useEffect(() => {
    setShareNotice("");
    setGlossaryTerm(null);
    if (shareNoticeTimerRef.current !== null) {
      window.clearTimeout(shareNoticeTimerRef.current);
      shareNoticeTimerRef.current = null;
    }
  }, [item.keyword]);

  useEffect(() => {
    return () => {
      if (shareNoticeTimerRef.current !== null) {
        window.clearTimeout(shareNoticeTimerRef.current);
      }
    };
  }, []);

  /* 기사가 바뀌면 히어로 접힘/진행률 초기화 */
  useLayoutEffect(() => {
    if (progressRef.current) {
      progressRef.current.style.transform = "scaleX(0)";
    }
    if (compactRef.current) {
      compactRef.current.style.opacity = "0";
      compactRef.current.style.transform = "translate3d(0, -100%, 0)";
      compactRef.current.setAttribute("aria-hidden", "true");
    }
  }, [item.keyword]);

  /* 본문 스크롤에 따라 히어로 접기 + 읽기 진행률 갱신 */
  useEffect(() => {
    if (!active) return;
    const el = contentRef?.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const maxScroll = el.scrollHeight - el.clientHeight;
      const scrollTop = el.scrollTop;
      const progress =
        maxScroll > 0 ? Math.max(0, Math.min(1, scrollTop / maxScroll)) : 0;
      if (progressRef.current) {
        progressRef.current.style.transform = `scaleX(${progress.toFixed(4)})`;
      }
      const heroHeight = heroRef.current?.offsetHeight || 0;
      const fadeStart = Math.max(0, heroHeight - 92);
      const fadeSpan = Math.max(56, heroHeight * 0.28);
      const linear = Math.max(
        0,
        Math.min(1, (scrollTop - fadeStart) / fadeSpan)
      );
      const eased = linear * linear * (3 - 2 * linear);
      if (compactRef.current) {
        compactRef.current.style.opacity = eased.toFixed(3);
        compactRef.current.style.transform = `translate3d(0, ${(
          (eased - 1) *
          100
        ).toFixed(1)}%, 0)`;
        compactRef.current.setAttribute(
          "aria-hidden",
          eased > 0.05 ? "false" : "true"
        );
      }
    };
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(update);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [active, contentRef, item.keyword]);

  const showShareNotice = (message: string) => {
    setShareNotice(message);
    if (shareNoticeTimerRef.current !== null) {
      window.clearTimeout(shareNoticeTimerRef.current);
    }
    shareNoticeTimerRef.current = window.setTimeout(() => {
      shareNoticeTimerRef.current = null;
      setShareNotice("");
    }, 2400);
  };

  const ensureArticleUrl = async (): Promise<string> => {
    if (archiveUrl) return archiveUrl;
    try {
      const res = await fetch("/api/articles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: isSearch ? "search" : "news",
          item,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { url?: string };
        if (data.url) {
          const full = `${window.location.origin}${data.url}`;
          setArchiveUrl(full);
          return full;
        }
      }
    } catch {
      // fall back to the current URL
    }
    return window.location.href;
  };

  const handleShare = async () => {
    const url = await ensureArticleUrl();
    const shareTitle = isSearch
      ? item.keyword
      : item.aiTitle?.trim() || item.title || item.keyword;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: shareTitle, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      showShareNotice(
        url.includes("/article/") ? "영구 링크를 복사했어요" : "링크를 복사했어요"
      );
    } catch {
      showShareNotice("링크를 공유하지 못했어요");
    }
  };

  const aiTitle = item.aiTitle?.trim() || "";
  const title = aiTitle || item.title || item.keyword;
  const aiSummary = item.aiSummary?.trim() || "";
  const body = aiSummary || item.content || item.summary;
  const htmlBody = useMemo(() => {
    if (!body || !/<\/?[a-z][^>]*>/i.test(body)) return null;
    const sanitized = sanitizeArticleHtml(stripIntroParagraph(body));
    return sanitized.trim()
      ? annotateGlossary(annotateKeySentences(sanitized))
      : null;
  }, [body]);
  const videos = useMemo(() => getSafeArticleVideos(item.videos), [item.videos]);

  useLayoutEffect(() => {
    if (!active) return;
    const root = articleRef.current;
    if (!root) return;
    const rows = Array.from(
      root.querySelectorAll<HTMLElement>(".news-bars .bar-row")
    )
      .map((row) => {
        const fill = row.querySelector<HTMLElement>(".bar-fill");
        const value = row.querySelector<HTMLElement>(".bar-value");
        if (!fill || !value) return null;
        const targetWidth = Number.parseFloat(fill.style.width);
        const finalText = value.textContent ?? "";
        const parsed = parseBarValue(finalText);
        if (!Number.isFinite(targetWidth) || !parsed) return null;
        return { fill, value, targetWidth, finalText, parsed };
      })
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    if (!rows.length) return;

    rows.forEach((row) => {
      row.fill.dataset.finalWidth = `${row.targetWidth}%`;
      row.value.dataset.finalText = row.finalText;
    });

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) return;

    let raf = 0;
    let holdTimer: number | null = null;
    let cancelled = false;
    const duration = 900;
    const stagger = 70;
    const holdMs = 2000;

    const restoreFinal = () => {
      rows.forEach((row) => {
        row.fill.style.width = `${row.targetWidth}%`;
        row.value.textContent = row.finalText;
      });
    };

    const runCycle = () => {
      if (cancelled) return;
      rows.forEach((row) => {
        row.fill.style.width = "0%";
        row.value.textContent = formatBarValue(row.parsed, 0);
      });
      const startedAt = performance.now();
      const tick = (now: number) => {
        if (cancelled) return;
        let finished = true;
        rows.forEach((row, index) => {
          const progress = Math.max(
            0,
            Math.min(1, (now - startedAt - index * stagger) / duration)
          );
          if (progress < 1) finished = false;
          const eased = easeOutCubic(progress);
          row.fill.style.width = `${(row.targetWidth * eased).toFixed(2)}%`;
          row.value.textContent = formatBarValue(
            row.parsed,
            row.parsed.number * eased
          );
        });
        if (!finished) {
          raf = requestAnimationFrame(tick);
          return;
        }
        restoreFinal();
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          runCycle();
        }, holdMs);
      };
      raf = requestAnimationFrame(tick);
    };

    runCycle();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      restoreFinal();
    };
  }, [active, item.keyword, htmlBody]);

  const related = (item.related ?? [])
    .filter((relatedItem) => relatedItem.title || relatedItem.url)
    .slice(0, 6);
  const pillLabel = isSearch
    ? "실시간 검색"
    : item.categoryLabel || "핫뉴스";
  const fallbackBg: CSSProperties = {
    background: `radial-gradient(120% 90% at 20% 0%, rgba(125,211,252,.16), transparent 60%), ${tileBackground(item)}`,
  };

  return (
    <div
      ref={slideRef}
      className="detail-slide"
      aria-hidden={active ? undefined : "true"}
      inert={active ? undefined : true}
    >
      <div className="detail-progress" aria-hidden="true">
        <div ref={progressRef} className="detail-progress-bar" />
      </div>

      {/* 히어로가 접혀도 유지되는 상단 컨트롤 */}
      <button
        ref={active ? shareRef : undefined}
        type="button"
        onClick={handleShare}
        tabIndex={active ? undefined : -1}
        aria-label="링크 공유"
        title="링크 공유"
        data-capture-hide="true"
        className="absolute right-14 top-3 z-20 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/45 text-[#e2e8f0] backdrop-blur-sm transition-colors duration-150 hover:border-white/30 hover:bg-black/70 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-[17px] w-[17px]"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
          <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
        </svg>
      </button>
      <button
        ref={active ? closeRef : undefined}
        type="button"
        onClick={onClose}
        tabIndex={active ? undefined : -1}
        aria-label="닫기"
        title="닫기 (Esc)"
        data-capture-hide="true"
        className="absolute right-3 top-3 z-20 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/45 text-[20px] leading-none text-[#e2e8f0] backdrop-blur-sm transition-colors duration-150 hover:border-white/30 hover:bg-black/70 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
      >
        ×
      </button>

      {shareNotice ? (
        <div
          role="status"
          aria-live="polite"
          data-capture-hide="true"
          className="pointer-events-none absolute right-3 top-14 z-30 whitespace-nowrap rounded-full border border-white/15 bg-black/75 px-3 py-1.5 text-[11px] font-bold text-[#e2e8f0] shadow-[0_6px_20px_rgba(0,0,0,0.45)] backdrop-blur-sm"
        >
          {shareNotice}
        </div>
      ) : null}

      {/* 스크롤 시 상단 고정 제목 */}
      <div ref={compactRef} className="detail-compact-head" aria-hidden="true">
        <div className="min-w-0 flex-1">
          <div className="text-[9.5px] font-extrabold leading-none tracking-[0.2px] text-[#7dd3fc]">
            {pillLabel}
          </div>
          <div className="mt-1 truncate text-[13.5px] font-extrabold leading-[1.2] tracking-[-0.2px] text-[#f8fafc]">
            {isSearch ? item.keyword : title}
          </div>
        </div>
      </div>

      {/* 본문 스크롤 영역 */}
      <div
        ref={active ? contentRef : undefined}
        data-article-scroll="true"
        style={{ touchAction: "pan-y" }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#0b111b] [scrollbar-color:#334155_transparent] [scrollbar-width:thin]"
      >
      <div
        ref={heroRef}
        className="focus-hero relative w-full shrink-0 overflow-hidden"
        data-focus-hero={active ? "true" : undefined}
      >
        {item.image && failedImage !== item.image ? (
          <img
            src={item.image}
            alt=""
            draggable={false}
            referrerPolicy="no-referrer"
            onError={() => setFailedImage(item.image ?? null)}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0" style={fallbackBg} />
        )}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(5,9,15,0.18)_0%,rgba(5,9,15,0.38)_45%,rgba(13,19,29,0.96)_100%)]" />

        <div
          ref={active ? badgeRef : undefined}
          className="absolute left-4 top-4 z-10 flex items-center gap-2"
        >
          <span className="rounded-full border border-white/15 bg-black/45 px-3 py-1 text-[10.5px] font-extrabold tracking-[0.2px] text-[#dbe7f5] backdrop-blur-sm">
            {pillLabel}
          </span>
        </div>

        <div
          ref={active ? heroTextRef : undefined}
          className="absolute inset-x-0 bottom-0 z-10 px-5 pb-4 sm:px-7 sm:pb-5"
        >
          {!isSearch ? (
            <div className="text-[11px] font-bold tracking-[0.2px] text-[#9fb1c8]">
              {item.keyword}
            </div>
          ) : null}
          <h2
            className={`${isSearch ? "" : "mt-1 "}line-clamp-2 text-[22px] font-extrabold leading-[1.25] tracking-[-0.4px] text-[#f8fafc] [word-break:keep-all] sm:text-[27px]`}
          >
            {isSearch ? item.keyword : title}
          </h2>
        </div>
      </div>

        <div className="article-body-wrap px-5 py-4 sm:px-7 sm:py-5">
        {isSearch ? (
          <div className="mb-3 text-[14px] font-bold leading-snug text-[#e4edf8] [word-break:keep-all]">
            {aiTitle || item.title || item.keyword}
          </div>
        ) : null}

        {loading && !body ? (
          <div
            className="article-skeleton"
            role="status"
            aria-label="본문을 불러오는 중"
          >
            <div className="sk-card">
              <div className="sk-line sk-pill" />
              <div className="sk-line sk-title" />
              <div className="sk-grid">
                <div className="sk-stat" />
                <div className="sk-stat" />
                <div className="sk-stat" />
                <div className="sk-stat" />
              </div>
            </div>
            <div className="sk-body">
              <div className="sk-line" style={{ width: "96%" }} />
              <div className="sk-line" style={{ width: "88%" }} />
              <div className="sk-line" style={{ width: "72%" }} />
              <div className="sk-line" style={{ width: "94%" }} />
              <div className="sk-line" style={{ width: "64%" }} />
            </div>
          </div>
        ) : (
          <>
            <ArticleGlance rawBody={body || ""} />
            <ArticleWhyCard rawBody={body || ""} />

            {body ? (
              htmlBody ? (
                <div
                  ref={articleRef}
                  className="article-content"
                  onClick={(event) => {
                    const target = (
                      event.target as Element | null
                    )?.closest<HTMLElement>(".glossary-term");
                    if (!target) return;
                    const term = target.dataset.glossary;
                    if (term) setGlossaryTerm(term);
                  }}
                  dangerouslySetInnerHTML={{ __html: htmlBody }}
                />
              ) : (
                <p className="m-0 whitespace-pre-line text-[16px] leading-[1.72] text-[#cbd5e1] [word-break:keep-all]">
                  {body}
                </p>
              )
            ) : (
              <p className="m-0 text-[15px] leading-[1.7] text-[#94a3b8]">
                {loadError
                  ? "본문을 불러오지 못했습니다. 잠시 후 다시 열어 주세요."
                  : "본문 요약이 없습니다."}
              </p>
            )}
          </>
        )}

        {active && videos.length ? (
          <section
            className="mt-5"
            aria-label="관련 영상"
            data-capture-hide="true"
          >
            <div className="mb-2 text-[10px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
              관련 영상
            </div>
            <div className="flex flex-col gap-3">
              {videos.map((video, index) => (
                <figure
                  key={`${video.url}-${index}`}
                  className="m-0 overflow-hidden rounded-lg border border-[#1e2938] bg-black"
                >
                  {video.kind === "video" ? (
                    <video
                      src={video.url}
                      poster={video.thumbnail}
                      controls
                      playsInline
                      preload="metadata"
                      className="aspect-video h-auto w-full bg-black"
                    />
                  ) : (
                    <iframe
                      src={video.url}
                      title={video.title || "관련 영상"}
                      loading="lazy"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                      allowFullScreen
                      referrerPolicy="strict-origin-when-cross-origin"
                      className="aspect-video h-auto w-full border-0 bg-black"
                    />
                  )}
                  {video.title && video.title !== "NAVER Clip" ? (
                    <figcaption className="px-3 py-2 text-[12px] font-semibold leading-snug text-[#cbd5e1] [word-break:keep-all]">
                      {video.title}
                    </figcaption>
                  ) : null}
                </figure>
              ))}
            </div>
          </section>
        ) : null}

        {related.length ? (
          <div className="mt-5">
            <div className="mb-2 text-[10px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
              관련 기사
            </div>
            <div className="flex flex-col gap-1.5">
              {related.map((relatedItem, index) => {
                const label = relatedItem.title || relatedItem.url || "관련 기사";
                const source = relatedItem.source
                  ? sourceLabel(relatedItem.source)
                  : "";
                return (
                  <div
                    key={`${label}-${index}`}
                    className="flex items-start gap-2 text-[12px] leading-[1.45] text-[#9fb1c8]"
                  >
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[#475569]" />
                    <span className="min-w-0 flex-1 [word-break:keep-all]">
                      {label}
                      {source ? (
                        <span className="ml-1 text-[11px] text-[#64748b]">
                          · {source}
                        </span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
        </div>
      </div>

      <div className="detail-footer" data-capture-hide="true">
        <SourceIconRow item={item} className="detail-source-bar" />
      </div>

      <GlossarySheet
        term={glossaryTerm}
        onClose={() => setGlossaryTerm(null)}
      />
    </div>
  );
}

export default function FocusedArticle({
  item,
  prevItem = null,
  nextItem = null,
  origin,
  isSearch,
  loading,
  loadError,
  onClose,
  onNavigate,
}: FocusedArticleProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const shareRef = useRef<HTMLButtonElement | null>(null);
  const navRef = useRef<HTMLDivElement | null>(null);
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const heroTextRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const closingRef = useRef(false);
  const pagingRef = useRef(false);
  const navigationTimerRef = useRef<number | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const originRef = useRef(origin);
  originRef.current = origin;
  const gestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startTime: number;
    lastTime: number;
    atTop: boolean;
    atBottom: boolean;
    verticalDirection: 0 | 1 | -1;
    mode: "horizontal" | "vertical" | "ignore" | null;
  } | null>(null);
  const dragOffsetRef = useRef(0);
  const lastItemKeyRef = useRef(item.keyword);
  const [isPaging, setIsPaging] = useState(false);

  const currentTitle = item.aiTitle?.trim() || item.title || item.keyword;

  useEffect(() => {
    return () => {
      if (navigationTimerRef.current !== null) {
        window.clearTimeout(navigationTimerRef.current);
      }
    };
  }, []);

  /* 좌우 슬라이드로 기사가 바뀐 뒤 트랙을 가운데로 조용히 정렬 */
  useLayoutEffect(() => {
    if (lastItemKeyRef.current === item.keyword) return;
    lastItemKeyRef.current = item.keyword;
    const track = trackRef.current;
    if (track) {
      track.style.transition = "none";
      track.style.transform = "translateX(-100%)";
    }
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
    gestureRef.current = null;
    dragOffsetRef.current = 0;
    pagingRef.current = false;
    setIsPaging(false);
  }, [item.keyword]);

  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (navigationTimerRef.current !== null) {
      window.clearTimeout(navigationTimerRef.current);
      navigationTimerRef.current = null;
    }
    pagingRef.current = false;
    const dragOffsetY = dragOffsetRef.current;
    gestureRef.current = null;
    dragOffsetRef.current = 0;
    const card = cardRef.current;
    if (card) {
      card.style.transition = "";
      card.style.translate = "";
    }
    const backdrop = backdropRef.current;
    const content = contentRef.current;
    const heroText = heroTextRef.current;
    const closeBtn = closeRef.current;
    const shareBtn = shareRef.current;
    const nav = navRef.current;
    const badge = badgeRef.current;
    backdrop?.getAnimations().forEach((animation) => animation.cancel());
    card?.getAnimations().forEach((animation) => animation.cancel());
    content?.getAnimations().forEach((animation) => animation.cancel());
    heroText?.getAnimations().forEach((animation) => animation.cancel());
    closeBtn?.getAnimations().forEach((animation) => animation.cancel());
    shareBtn?.getAnimations().forEach((animation) => animation.cancel());
    nav?.getAnimations().forEach((animation) => animation.cancel());
    badge?.getAnimations().forEach((animation) => animation.cancel());

    // 본문/제목/버튼이 먼저 부드럽게 사라진 뒤 카드가 제자리로 접힘
    content?.animate(
      [
        { opacity: 1, transform: "translateY(0px)" },
        { opacity: 0, transform: "translateY(8px)" },
      ],
      { duration: 180, easing: "ease-in-out", fill: "forwards" }
    );
    heroText?.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 150,
      easing: "ease-in-out",
      fill: "forwards",
    });
    const fadeControlsOut: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];
    closeBtn?.animate(fadeControlsOut, {
      duration: 120,
      easing: "ease-in-out",
      fill: "forwards",
    });
    shareBtn?.animate(fadeControlsOut, {
      duration: 120,
      easing: "ease-in-out",
      fill: "forwards",
    });
    nav?.animate(fadeControlsOut, {
      duration: 120,
      easing: "ease-in-out",
      fill: "forwards",
    });
    badge?.animate(fadeControlsOut, {
      duration: 120,
      easing: "ease-in-out",
      fill: "forwards",
    });
    if (backdrop) {
      backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 340,
        delay: 70,
        easing: "ease-in-out",
        fill: "forwards",
      });
    }
    if (!card) {
      onClose();
      return;
    }
    const closeOrigin = originRef.current;
    let keyframes: Keyframe[];
    if (closeOrigin) {
      const target = card.getBoundingClientRect();
      const dx =
        closeOrigin.left +
        closeOrigin.width / 2 -
        (target.left + target.width / 2);
      const dy =
        closeOrigin.top +
        closeOrigin.height / 2 -
        (target.top + target.height / 2);
      const sx = Math.max(0.04, closeOrigin.width / Math.max(1, target.width));
      const sy = Math.max(0.04, closeOrigin.height / Math.max(1, target.height));
      keyframes = [
        {
          transform: `translate(0px, ${dragOffsetY}px) scale(1, 1)`,
          borderRadius: "16px",
          opacity: 1,
          offset: 0,
        },
        { opacity: 1, offset: 0.62 },
        {
          transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
          borderRadius: "0px",
          opacity: 0,
          offset: 1,
        },
      ];
    } else {
      keyframes = [
        {
          transform: `translate(0px, ${dragOffsetY}px) scale(1)`,
          opacity: 1,
        },
        {
          transform: `translate(0px, ${Math.round(dragOffsetY * 0.35)}px) scale(0.9)`,
          opacity: 0,
        },
      ];
    }
    const dragged = Math.abs(dragOffsetY) > 0.5;
    const animation = card.animate(keyframes, {
      duration: dragged ? 340 : 380,
      delay: dragged ? 0 : 70,
      easing: "cubic-bezier(0.4, 0, 0.2, 1)",
      // 드래그로 닫을 때는 대기 없이 당겨진 위치에서 바로 타일 자리로 이동한다.
      fill: "both",
    });
    animation.finished
      .catch(() => undefined)
      .finally(() => onClose());
  };

  useLayoutEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const card = cardRef.current;
    const backdrop = backdropRef.current;
    const content = contentRef.current;
    const heroText = heroTextRef.current;
    const closeBtn = closeRef.current;
    const shareBtn = shareRef.current;
    const nav = navRef.current;
    const badge = badgeRef.current;
    if (backdrop) {
      backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 280,
        easing: "ease-in-out",
        fill: "both",
      });
    }
    if (card) {
      let keyframes: Keyframe[];
      if (origin) {
        const target = card.getBoundingClientRect();
        const dx =
          origin.left + origin.width / 2 - (target.left + target.width / 2);
        const dy =
          origin.top + origin.height / 2 - (target.top + target.height / 2);
        const sx = Math.max(0.04, origin.width / Math.max(1, target.width));
        const sy = Math.max(0.04, origin.height / Math.max(1, target.height));
        keyframes = [
          {
            transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
            borderRadius: "0px",
            opacity: 0,
            offset: 0,
          },
          { opacity: 1, offset: 0.2 },
          {
            transform: "translate(0px, 0px) scale(1, 1)",
            borderRadius: "16px",
            opacity: 1,
            offset: 1,
          },
        ];
      } else {
        keyframes = [
          { transform: "scale(0.9)", opacity: 0 },
          { transform: "scale(1)", opacity: 1 },
        ];
      }
      card.animate(keyframes, {
        duration: 440,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        fill: "both",
      });
    }
    // 카드가 확대되는 동안 제목·버튼·본문이 순차적으로 부드럽게 나타남
    const fadeControlsIn = [{ opacity: 0 }, { opacity: 1 }];
    closeBtn?.animate(fadeControlsIn, {
      duration: 230,
      delay: 190,
      easing: "ease-in-out",
      fill: "both",
    });
    shareBtn?.animate(fadeControlsIn, {
      duration: 230,
      delay: 190,
      easing: "ease-in-out",
      fill: "both",
    });
    nav?.animate(fadeControlsIn, {
      duration: 230,
      delay: 190,
      easing: "ease-in-out",
      fill: "both",
    });
    badge?.animate(fadeControlsIn, {
      duration: 230,
      delay: 190,
      easing: "ease-in-out",
      fill: "both",
    });
    heroText?.animate(
      [
        { opacity: 0, transform: "translateY(8px)" },
        { opacity: 1, transform: "translateY(0px)" },
      ],
      {
        duration: 270,
        delay: 140,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        fill: "both",
      }
    );
    content?.animate(
      [
        { opacity: 0, transform: "translateY(12px)" },
        { opacity: 1, transform: "translateY(0px)" },
      ],
      {
        duration: 300,
        delay: 180,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        fill: "both",
      }
    );
    card?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      restoreFocusRef.current?.focus?.({ preventScroll: true });
    };
    // origin은 열릴 때 한 번만 캡처된 값이라 마운트 시 1회만 실행
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 포커스 트랩: dialog 밖으로 Tab이 벗어나지 않게 한다 */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const selector =
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const focusables = () =>
      Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
        (el) =>
          !el.hasAttribute("disabled") &&
          el.getAttribute("aria-hidden") !== "true" &&
          el.offsetParent !== null
      );
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const overlayOpen = Array.from(
        document.querySelectorAll('[role="dialog"]')
      ).some((dialog) => !root.contains(dialog));
      if (overlayOpen) return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  /* 좌우 화살표로 이전/다음 기사 이동 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const root = rootRef.current;
      const overlayOpen = Array.from(
        document.querySelectorAll('[role="dialog"]')
      ).some((dialog) => !root?.contains(dialog));
      if (overlayOpen) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        pageTrackTo("prev");
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        pageTrackTo("next");
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [prevItem, nextItem, isPaging]);

  const handleCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
    if (closingRef.current || pagingRef.current) return;
    const target = event.target as Element | null;
    if (target?.closest("button, a, input, textarea, select, [contenteditable='true']")) return;
    dragOffsetRef.current = 0;
    const now = performance.now();
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      startTime: now,
      lastTime: now,
      atTop: (contentRef.current?.scrollTop ?? 0) <= 0,
      atBottom: isScrollAtBottom(contentRef.current),
      verticalDirection: 0,
      mode: null,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  };

  const handleCardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;
    gesture.lastTime = performance.now();
    if (!gesture.mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        gesture.mode = "horizontal";
        const track = trackRef.current;
        if (track) track.style.transition = "none";
      } else if (
        dy > 0 &&
        dy > Math.abs(dx) * 1.15 &&
        gesture.atTop &&
        (contentRef.current?.scrollTop ?? 0) <= 0
      ) {
        gesture.mode = "vertical";
        gesture.verticalDirection = 1;
        const card = cardRef.current;
        if (card) card.style.transition = "none";
      } else if (
        dy < 0 &&
        -dy > Math.abs(dx) * 1.15 &&
        gesture.atBottom &&
        isScrollAtBottom(contentRef.current)
      ) {
        gesture.mode = "vertical";
        gesture.verticalDirection = -1;
        const card = cardRef.current;
        if (card) card.style.transition = "none";
      } else {
        gesture.mode = "ignore";
        return;
      }
    }
    if (gesture.mode === "horizontal") {
      if (event.cancelable) event.preventDefault();
      const track = trackRef.current;
      if (!track) return;
      let offset = dx;
      const cardWidth = cardRef.current?.offsetWidth ?? 320;
      const blockedRight = dx > 0 && !prevItem;
      const blockedLeft = dx < 0 && !nextItem;
      if (blockedRight || blockedLeft) {
        const maxPull = cardWidth * 0.22;
        offset =
          Math.sign(offset) * Math.min(maxPull, Math.abs(offset) * 0.28);
      } else {
        offset = Math.max(-cardWidth, Math.min(cardWidth, offset));
      }
      track.style.transition = "none";
      track.style.transform = `translateX(calc(-100% + ${offset}px))`;
      return;
    }
    if (gesture.mode === "vertical") {
      if (event.cancelable) event.preventDefault();
      const offsetY =
        gesture.verticalDirection > 0 ? Math.max(0, dy) : Math.min(0, dy);
      dragOffsetRef.current = offsetY;
      const card = cardRef.current;
      if (card) card.style.translate = `0px ${offsetY}px`;
    }
  };

  const resetCardToOrigin = (card: HTMLDivElement) => {
    dragOffsetRef.current = 0;
    card.style.transition = "translate 220ms cubic-bezier(0.22, 1, 0.36, 1)";
    card.style.translate = "0px 0px";
    window.setTimeout(() => {
      if (cardRef.current === card && !closingRef.current) {
        card.style.transition = "";
        card.style.translate = "";
      }
    }, 240);
  };

  const pageTrackTo = (direction: "prev" | "next") => {
    const track = trackRef.current;
    if (!track || pagingRef.current || closingRef.current) return false;
    if (direction === "prev" && !prevItem) return false;
    if (direction === "next" && !nextItem) return false;
    pagingRef.current = true;
    setIsPaging(true);
    track.style.transition =
      "transform 300ms cubic-bezier(0.22, 1, 0.36, 1)";
    track.style.transform =
      direction === "next" ? "translateX(-200%)" : "translateX(0%)";
    if (navigationTimerRef.current !== null) {
      window.clearTimeout(navigationTimerRef.current);
    }
    navigationTimerRef.current = window.setTimeout(() => {
      navigationTimerRef.current = null;
      pagingRef.current = false;
      setIsPaging(false);
      if (closingRef.current) return;
      const moved = onNavigate?.(direction) ?? false;
      if (!moved && trackRef.current) {
        trackRef.current.style.transition =
          "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
        trackRef.current.style.transform = "translateX(-100%)";
      }
    }, 300);
    return true;
  };

  const handleCardPointerEnd = (
    event: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (!gesture.mode || gesture.mode === "ignore") return;
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;
    gesture.lastTime = performance.now();
    const card = cardRef.current;
    if (!card || closingRef.current) return;

    if (gesture.mode === "vertical") {
      const dy = gesture.lastY - gesture.startY;
      const direction = gesture.verticalDirection || 1;
      const distance = Math.max(0, dy * direction);
      dragOffsetRef.current = distance * direction;
      const elapsed = Math.max(1, gesture.lastTime - gesture.startTime);
      const velocity = distance / elapsed;
      const threshold = Math.max(56, (card.offsetHeight ?? 480) * 0.12);
      const shouldClose =
        !cancelled &&
        (distance >= threshold || (distance > 28 && velocity > 0.55));
      if (shouldClose) {
        requestClose();
        return;
      }
      resetCardToOrigin(card);
      return;
    }

    if (gesture.mode === "horizontal") {
      const dx = gesture.lastX - gesture.startX;
      const elapsed = Math.max(1, gesture.lastTime - gesture.startTime);
      const velocity = dx / elapsed;
      const width = card.offsetWidth || 320;
      const threshold = Math.max(56, width * 0.18);
      const direction = dx < 0 ? "next" : "prev";
      const hasNeighbor = direction === "next" ? Boolean(nextItem) : Boolean(prevItem);
      const shouldNavigate =
        !cancelled &&
        hasNeighbor &&
        Boolean(onNavigate) &&
        (Math.abs(dx) >= threshold ||
          (Math.abs(dx) > 28 && Math.abs(velocity) > 0.55));
      const track = trackRef.current;
      if (!track) return;
      if (shouldNavigate && pageTrackTo(direction)) {
        return;
      }
      track.style.transition =
        "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
      track.style.transform = "translateX(-100%)";
    }
  };

  /* 상세페이지가 맨 위일 때는 아래로, 맨 아래일 때는 위로 당겨 닫기: 네이티브 터치 이벤트로 스크롤 컨테이너와 충돌 방지 */
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    type TouchCloseGesture = {
      id: number;
      atTop: boolean;
      atBottom: boolean;
      verticalDirection: 0 | 1 | -1;
      startX: number;
      startY: number;
      startTime: number;
      lastY: number;
      lastTime: number;
      active: boolean;
    };
    let gesture: TouchCloseGesture | null = null;
    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      const target = event.target as Element | null;
      if (target?.closest("button, a, input, textarea, select, [contenteditable='true']")) {
        gesture = null;
        return;
      }
      gesture = {
        id: touch.identifier,
        atTop: (contentRef.current?.scrollTop ?? 0) <= 0,
        atBottom: isScrollAtBottom(contentRef.current),
        verticalDirection: 0,
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: performance.now(),
        lastY: touch.clientY,
        lastTime: performance.now(),
        active: false,
      };
    };
    const onMove = (event: TouchEvent) => {
      if (!gesture) return;
      const touch = findTouch(event.touches, gesture.id);
      if (!touch) return;
      gesture.lastY = touch.clientY;
      gesture.lastTime = performance.now();
      const dy = touch.clientY - gesture.startY;
      const dx = touch.clientX - gesture.startX;
      if (!gesture.active) {
        if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.15) {
          gesture = null;
          return;
        }
        const scrollEl = contentRef.current;
        const canPullDown =
          dy > 0 &&
          dy > Math.abs(dx) * 1.15 &&
          gesture.atTop &&
          (scrollEl?.scrollTop ?? 0) <= 0;
        const canPullUp =
          dy < 0 &&
          -dy > Math.abs(dx) * 1.15 &&
          gesture.atBottom &&
          isScrollAtBottom(scrollEl);
        if (canPullDown || canPullUp) {
          gesture.active = true;
          gesture.verticalDirection = canPullDown ? 1 : -1;
          gestureRef.current = null;
          card.style.transition = "none";
        } else {
          gesture = null;
          return;
        }
      }
      if (!gesture.active) return;
      if (event.cancelable) event.preventDefault();
      const offsetY =
        gesture.verticalDirection > 0 ? Math.max(0, dy) : Math.min(0, dy);
      dragOffsetRef.current = offsetY;
      card.style.translate = `0px ${offsetY}px`;
    };
    const onEnd = (event: TouchEvent, cancelled: boolean) => {
      if (!gesture) return;
      const current = gesture;
      gesture = null;
      if (!current.active) return;
      const touch = findTouch(event.changedTouches, current.id);
      const endY = touch ? touch.clientY : current.lastY;
      const endTime = performance.now();
      const direction = current.verticalDirection || 1;
      const distance = Math.max(0, (endY - current.startY) * direction);
      dragOffsetRef.current = distance * direction;
      if (cancelled) {
        dragOffsetRef.current = 0;
        resetCardToOrigin(card);
        return;
      }
      const elapsed = Math.max(1, endTime - current.startTime);
      const velocity = distance / elapsed;
      const threshold = Math.max(56, (card.offsetHeight ?? 480) * 0.12);
      if (distance >= threshold || (distance > 28 && velocity > 0.55)) {
        requestClose();
      } else {
        dragOffsetRef.current = 0;
        resetCardToOrigin(card);
      }
    };
    const onTouchEnd = (event: TouchEvent) => onEnd(event, false);
    const onTouchCancel = (event: TouchEvent) => onEnd(event, true);
    card.addEventListener("touchstart", onStart, { passive: true });
    card.addEventListener("touchmove", onMove, { passive: false });
    card.addEventListener("touchend", onTouchEnd, { passive: false });
    card.addEventListener("touchcancel", onTouchCancel, { passive: false });
    return () => {
      card.removeEventListener("touchstart", onStart);
      card.removeEventListener("touchmove", onMove);
      card.removeEventListener("touchend", onTouchEnd);
      card.removeEventListener("touchcancel", onTouchCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div
        ref={backdropRef}
        className="fixed inset-0 z-40 bg-[#04070d]/70 backdrop-blur-[3px]"
        onClick={requestClose}
        aria-hidden="true"
      />
      <div
        ref={rootRef}
        className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-2"
      >
        <div
          ref={cardRef}
          role="dialog"
          aria-modal="true"
          aria-label={currentTitle}
          tabIndex={-1}
          className="focus-card pointer-events-auto relative flex flex-col overflow-hidden rounded-2xl border border-[#2a3648] bg-[#0d131d] shadow-[0_30px_90px_rgba(0,0,0,0.65)] outline-none"
          style={{ touchAction: "pan-y" }}
          onPointerDown={handleCardPointerDown}
          onPointerMove={handleCardPointerMove}
          onPointerUp={(event) => handleCardPointerEnd(event, false)}
          onPointerCancel={(event) => handleCardPointerEnd(event, true)}
        >
          <div className="detail-viewport">
            <div
              ref={trackRef}
              className="detail-track"
              style={{ transform: "translateX(-100%)" }}
            >
              {prevItem ? (
                <ArticleSlide
                  key="slot-prev"
                  item={prevItem}
                  isSearch={isSearch}
                  active={false}
                  onClose={requestClose}
                />
              ) : (
                <div className="detail-slide" aria-hidden="true" />
              )}
              <ArticleSlide
                key="slot-current"
                item={item}
                isSearch={isSearch}
                active
                loading={loading}
                loadError={loadError}
                contentRef={contentRef}
                heroTextRef={heroTextRef}
                closeRef={closeRef}
                shareRef={shareRef}
                badgeRef={badgeRef}
                onClose={requestClose}
              />
              {nextItem ? (
                <ArticleSlide
                  key="slot-next"
                  item={nextItem}
                  isSearch={isSearch}
                  active={false}
                  onClose={requestClose}
                />
              ) : (
                <div className="detail-slide" aria-hidden="true" />
              )}
            </div>
          </div>
        </div>

        {/* 데스크톱 이전/다음 기사 버튼: 카드 바깥 좌우에 배치 */}
        <div
          ref={navRef}
          className="pointer-events-none absolute inset-0 z-10 max-[860px]:hidden"
        >
          <button
            type="button"
            aria-label="이전 기사"
            title="이전 기사"
            disabled={!prevItem || isPaging}
            onClick={() => pageTrackTo("prev")}
            style={{
              right: "calc(50% + min(380px, 50vw - 16px) + 10px)",
            }}
            className="pointer-events-auto absolute top-1/2 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-white/20 bg-[#0d131d]/90 text-[24px] font-bold leading-none text-[#e2e8f0] shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-sm transition-all duration-150 hover:border-white/35 hover:bg-[#172131] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] disabled:cursor-default disabled:opacity-25 disabled:hover:border-white/20 disabled:hover:bg-[#0d131d]/90 disabled:hover:text-[#e2e8f0]"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="다음 기사"
            title="다음 기사"
            disabled={!nextItem || isPaging}
            onClick={() => pageTrackTo("next")}
            style={{
              left: "calc(50% + min(380px, 50vw - 16px) + 10px)",
            }}
            className="pointer-events-auto absolute top-1/2 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-white/20 bg-[#0d131d]/90 text-[24px] font-bold leading-none text-[#e2e8f0] shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-sm transition-all duration-150 hover:border-white/35 hover:bg-[#172131] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] disabled:cursor-default disabled:opacity-25 disabled:hover:border-white/20 disabled:hover:bg-[#0d131d]/90 disabled:hover:text-[#e2e8f0]"
          >
            ›
          </button>
        </div>
      </div>
    </>
  );
}
