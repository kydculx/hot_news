"use client";

import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { articleLinkItems, tileBackground } from "@/lib/display";
import { sanitizeArticleHtml } from "@/lib/sanitize-html";
import type { Item } from "@/lib/types";

export interface FocusOrigin {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FocusedArticleProps {
  item: Item;
  origin: FocusOrigin | null;
  isSearch: boolean;
  onClose: () => void;
}

export default function FocusedArticle({
  item,
  origin,
  isSearch,
  onClose,
}: FocusedArticleProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const heroTextRef = useRef<HTMLDivElement | null>(null);
  const closingRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastY: number;
    startTime: number;
    lastTime: number;
    active: boolean;
  } | null>(null);
  const dragOffsetRef = useRef(0);
  const [failedImage, setFailedImage] = useState<string | null>(null);

  const aiTitle = item.aiTitle?.trim() || "";
  const title = aiTitle || item.title || item.keyword;
  const aiSummary = item.aiSummary?.trim() || "";
  const body = aiSummary || item.content || item.summary;
  const htmlBody = useMemo(() => {
    if (!body || !/<\/?[a-z][^>]*>/i.test(body)) return null;
    const sanitized = sanitizeArticleHtml(body);
    return sanitized.trim() ? sanitized : null;
  }, [body]);
  const related = (item.related ?? [])
    .filter((relatedItem) => relatedItem.title || relatedItem.url)
    .slice(0, 6);
  const links = articleLinkItems(item);
  const pillLabel = isSearch
    ? "실시간 검색"
    : item.categoryLabel || "핫뉴스";

  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    const dragOffsetY = dragOffsetRef.current;
    dragRef.current = null;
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
    const badge = badgeRef.current;
    backdrop?.getAnimations().forEach((animation) => animation.cancel());
    card?.getAnimations().forEach((animation) => animation.cancel());
    content?.getAnimations().forEach((animation) => animation.cancel());
    heroText?.getAnimations().forEach((animation) => animation.cancel());
    closeBtn?.getAnimations().forEach((animation) => animation.cancel());
    badge?.getAnimations().forEach((animation) => animation.cancel());

    // 본문/제목/버튼이 먼저 부드럽게 사라진 뒤 카드가 제자리로 접힘
    content?.animate(
      [
        { opacity: 1, transform: "translateY(0px)" },
        { opacity: 0, transform: "translateY(8px)" },
      ],
      { duration: 240, easing: "ease-in-out", fill: "forwards" }
    );
    heroText?.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 200,
      easing: "ease-in-out",
      fill: "forwards",
    });
    const fadeControlsOut: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];
    closeBtn?.animate(fadeControlsOut, {
      duration: 150,
      easing: "ease-in-out",
      fill: "forwards",
    });
    badge?.animate(fadeControlsOut, {
      duration: 150,
      easing: "ease-in-out",
      fill: "forwards",
    });
    if (backdrop) {
      backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 480,
        delay: 110,
        easing: "ease-in-out",
        fill: "forwards",
      });
    }
    if (!card) {
      onClose();
      return;
    }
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
    const dragged = dragOffsetY > 0.5;
    const animation = card.animate(keyframes, {
      duration: dragged ? 460 : 520,
      delay: dragged ? 0 : 110,
      easing: "cubic-bezier(0.4, 0, 0.2, 1)",
      // 드래그로 닫을 때는 대기 없이 내려온 위치에서 바로 타일 자리로 이동한다.
      fill: "both",
    });
    animation.finished
      .catch(() => undefined)
      .finally(() => onClose());
  };

  useLayoutEffect(() => {
    const card = cardRef.current;
    const backdrop = backdropRef.current;
    const content = contentRef.current;
    const heroText = heroTextRef.current;
    const closeBtn = closeRef.current;
    const badge = badgeRef.current;
    if (backdrop) {
      backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 380,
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
        duration: 620,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        fill: "both",
      });
    }
    // 카드가 확대되는 동안 제목·버튼·본문이 순차적으로 부드럽게 나타남
    const fadeControlsIn = [
      { opacity: 0 },
      { opacity: 1 },
    ];
    closeBtn?.animate(fadeControlsIn, {
      duration: 320,
      delay: 300,
      easing: "ease-in-out",
      fill: "both",
    });
    badge?.animate(fadeControlsIn, {
      duration: 320,
      delay: 300,
      easing: "ease-in-out",
      fill: "both",
    });
    heroText?.animate(
      [
        { opacity: 0, transform: "translateY(8px)" },
        { opacity: 1, transform: "translateY(0px)" },
      ],
      {
        duration: 380,
        delay: 220,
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
        duration: 420,
        delay: 320,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        fill: "both",
      }
    );
    closeBtn?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
    // origin은 열릴 때 한 번만 캡처된 값이라 마운트 시 1회만 실행
  }, []);

  const fallbackBg: CSSProperties = {
    background: `radial-gradient(120% 90% at 20% 0%, rgba(125,211,252,.16), transparent 60%), ${tileBackground(item)}`,
  };

  const handleHeroPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
    if (closingRef.current) return;
    const target = event.target as Element | null;
    if (target?.closest("button, a")) return;
    dragOffsetRef.current = 0;
    const now = performance.now();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastY: event.clientY,
      startTime: now,
      lastTime: now,
      active: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  };

  const handleHeroPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    drag.lastY = event.clientY;
    drag.lastTime = performance.now();
    if (!drag.active) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (dy > 0 && dy > Math.abs(dx) * 1.15) {
        drag.active = true;
        const card = cardRef.current;
        if (card) card.style.transition = "none";
      } else {
        dragRef.current = null;
        return;
      }
    }
    if (drag.active) {
      event.preventDefault();
      const offsetY = Math.max(0, dy);
      dragOffsetRef.current = offsetY;
      const card = cardRef.current;
      if (card) {
        card.style.translate = `0px ${offsetY}px`;
      }
    }
  };

  const handleHeroPointerEnd = (
    event: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (!drag.active) return;
    const card = cardRef.current;
    drag.lastY = event.clientY;
    const dy = drag.lastY - drag.startY;
    dragOffsetRef.current = Math.max(0, dy);
    const elapsed = Math.max(1, drag.lastTime - drag.startTime);
    const velocity = dy / elapsed;
    const threshold = Math.max(56, (card?.offsetHeight ?? 480) * 0.12);
    const shouldClose =
      !cancelled && (dy >= threshold || (dy > 28 && velocity > 0.55));
    if (!card) {
      if (shouldClose) requestClose();
      return;
    }
    if (shouldClose) {
      // requestClose가 현재 내려온 위치(dragOffsetRef)를 시작점으로 사용한다.
      requestClose();
      return;
    }
    dragOffsetRef.current = 0;
    card.style.transition =
      "translate 220ms cubic-bezier(0.22, 1, 0.36, 1)";
    card.style.translate = "0px 0px";
    window.setTimeout(() => {
      if (cardRef.current === card && !closingRef.current) {
        card.style.transition = "";
        card.style.translate = "";
      }
    }, 240);
  };

  return (
    <>
      <div
        ref={backdropRef}
        className="fixed inset-0 z-40 bg-[#04070d]/70 backdrop-blur-[3px]"
        onClick={requestClose}
        aria-hidden="true"
      />
      <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-2">
        <div
          ref={cardRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="focus-card pointer-events-auto relative flex flex-col overflow-hidden rounded-2xl border border-[#2a3648] bg-[#0d131d] shadow-[0_30px_90px_rgba(0,0,0,0.65)]"
        >
          {/* 상단 이미지/키워드 영역 */}
          <div
            className="relative h-[40%] min-h-[160px] shrink-0 overflow-hidden"
            style={{ touchAction: "none" }}
            onPointerDown={handleHeroPointerDown}
            onPointerMove={handleHeroPointerMove}
            onPointerUp={(event) => handleHeroPointerEnd(event, false)}
            onPointerCancel={(event) => handleHeroPointerEnd(event, true)}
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
              ref={badgeRef}
              className="absolute left-4 top-4 z-10 flex items-center gap-2"
            >
              <span className="rounded-full border border-white/15 bg-black/45 px-3 py-1 text-[10.5px] font-extrabold tracking-[0.2px] text-[#dbe7f5] backdrop-blur-sm">
                {pillLabel}
              </span>
            </div>

            <button
              ref={closeRef}
              type="button"
              onClick={requestClose}
              aria-label="닫기"
              title="닫기 (Esc)"
              className="absolute right-3 top-3 z-20 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/45 text-[20px] leading-none text-[#e2e8f0] backdrop-blur-sm transition-colors duration-150 hover:border-white/30 hover:bg-black/70 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
            >
              ×
            </button>

            <div
              ref={heroTextRef}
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

          {/* 본문 스크롤 영역 */}
          <div
            ref={contentRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#0b111b] px-5 py-4 [scrollbar-color:#334155_transparent] [scrollbar-width:thin] sm:px-7 sm:py-5"
          >
            {isSearch ? (
              <div className="mb-3 text-[14px] font-bold leading-snug text-[#e4edf8] [word-break:keep-all]">
                {aiTitle || item.title || item.keyword}
              </div>
            ) : null}

            {aiSummary ? (
              <div className="mb-2 inline-flex items-center rounded-full border border-[#1c2838] bg-[#0f1520] px-2 py-[3px] text-[10px] font-extrabold leading-none tracking-[0.3px] text-[#7dd3fc]">
                쉽게설명
              </div>
            ) : null}

            {body ? (
              htmlBody ? (
                <div
                  className="article-content"
                  dangerouslySetInnerHTML={{ __html: htmlBody }}
                />
              ) : (
                <p className="m-0 whitespace-pre-line text-[16px] leading-[1.72] text-[#cbd5e1] [word-break:keep-all]">
                  {body}
                </p>
              )
            ) : (
              <p className="m-0 text-[15px] leading-[1.7] text-[#94a3b8]">
                본문 요약이 없습니다. 원문 기사에서 확인하세요.
              </p>
            )}

            {related.length ? (
              <div className="mt-5">
                <div className="mb-2 text-[10px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
                  관련 기사
                </div>
                <div className="flex flex-col gap-1.5">
                  {related.map((relatedItem, index) => (
                    <div
                      key={`${relatedItem.url ?? relatedItem.title ?? "rel"}-${index}`}
                      className="flex items-start gap-2 text-[12px] leading-[1.45] text-[#9fb1c8]"
                    >
                      <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[#475569]" />
                      <span className="min-w-0 flex-1 [word-break:keep-all]">
                        {relatedItem.title || relatedItem.url}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[#1a2433] pt-4 text-[12px]">
              {links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`font-bold no-underline transition-colors hover:underline ${
                    link.primary ? "text-[#fbbf24]" : "text-[#7dd3fc]"
                  }`}
                >
                  {link.label}
                </a>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
