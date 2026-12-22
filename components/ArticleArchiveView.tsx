"use client";

import { useMemo, useState } from "react";

import { relatedLinkHref, sourceLabel, tileBackground } from "@/lib/display";
import { sanitizeArticleHtml } from "@/lib/sanitize-html";
import { getSafeArticleVideos } from "@/lib/video";
import { SITE_NAME } from "@/lib/site";
import type { Item, Mode } from "@/lib/types";

import { SourceIconRow } from "./SourceIcon";

interface ArticleArchiveViewProps {
  item: Item;
  mode: Mode;
}

export default function ArticleArchiveView({
  item,
  mode,
}: ArticleArchiveViewProps) {
  const [copied, setCopied] = useState(false);
  const isSearch = mode === "search";
  const title = item.aiTitle?.trim() || item.title || item.keyword;
  const body = item.aiSummary || item.content || item.summary || "";
  const htmlBody = useMemo(() => {
    if (!body || !/<\/?[a-z][^>]*>/i.test(body)) return null;
    const sanitized = sanitizeArticleHtml(body);
    return sanitized.trim() ? sanitized : null;
  }, [body]);
  const videos = useMemo(() => getSafeArticleVideos(item.videos), [item.videos]);
  const related = (item.related ?? [])
    .filter((entry) => entry.title || entry.url)
    .slice(0, 8);
  const primaryHref = (item.originalUrl || item.url || "").trim();
  const actionLinks = primaryHref
    ? [{ href: primaryHref, label: "원문 기사 열기 ↗", primary: true }]
    : [];
  const pillLabel = isSearch ? "실시간 검색" : item.categoryLabel || "핫뉴스";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="fixed inset-0 overflow-y-auto bg-[#0b0f16] text-[#f3f4f6]">
      <header className="sticky top-0 z-20 border-b border-[#1a2433] bg-[#0b0f16]/95 backdrop-blur-sm" data-capture-hide="true">
        <div className="mx-auto flex max-w-[760px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <a
            href="/"
            className="flex items-center gap-2 text-[15px] font-extrabold text-[#f5f3ef] no-underline"
          >
            <img
              src="/logo-mark.svg"
              alt=""
              width={24}
              height={24}
              draggable={false}
            />
            {SITE_NAME}
          </a>
          <button
            type="button"
            onClick={handleCopy}
            className="cursor-pointer rounded-lg border border-[#31435b] bg-[#131c29] px-3 py-1.5 text-[12px] font-bold text-[#e2e8f0] transition-colors hover:border-[#475569] hover:bg-[#1a2637]"
          >
            {copied ? "복사됨" : "링크 복사"}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[760px] px-4 pb-16 pt-6 sm:px-6">
        <div className="mb-4 overflow-hidden rounded-2xl border border-[#2a3648] bg-[#0d131d]">
          <div className="relative h-[240px] sm:h-[320px]">
            {item.image ? (
              <img
                src={item.image}
                alt=""
                draggable={false}
                referrerPolicy="no-referrer"
                className="absolute inset-0 h-full w-full object-cover"
              />
            ) : (
              <div
                className="absolute inset-0"
                style={{ background: tileBackground(item) }}
              />
            )}
            <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(5,9,15,0.15)_0%,rgba(5,9,15,0.4)_50%,rgba(13,19,29,0.96)_100%)]" />
            <div className="absolute left-4 top-4">
              <span className="rounded-full border border-white/15 bg-black/45 px-3 py-1 text-[10.5px] font-extrabold tracking-[0.2px] text-[#dbe7f5] backdrop-blur-sm">
                {pillLabel}
              </span>
            </div>
            <div className="absolute inset-x-0 bottom-0 px-5 pb-4 sm:px-7 sm:pb-5">
              {!isSearch ? (
                <div className="text-[11px] font-bold tracking-[0.2px] text-[#9fb1c8]">
                  {item.keyword}
                </div>
              ) : null}
              <h1 className="m-0 mt-1 text-[22px] font-extrabold leading-[1.3] tracking-[-0.4px] text-[#f8fafc] [word-break:keep-all] sm:text-[28px]">
                {isSearch ? item.keyword : title}
              </h1>
            </div>
          </div>

          <div className="px-5 py-5 sm:px-7 sm:py-6">
            {isSearch ? (
              <div className="mb-3 text-[14px] font-bold leading-snug text-[#e4edf8] [word-break:keep-all]">
                {title}
              </div>
            ) : null}

            {item.aiSummary ? (
              <div className="mb-2 inline-flex items-center rounded-full border border-[#1c2838] bg-[#0f1520] px-2 py-[3px] text-[10px] font-extrabold leading-none tracking-[0.3px] text-[#7dd3fc]">
                쉽게설명
              </div>
            ) : null}

            {body ? (
              htmlBody ? (
                <div
                  className="article-content article-live"
                  dangerouslySetInnerHTML={{ __html: htmlBody }}
                />
              ) : (
                <p className="m-0 whitespace-pre-line text-[16px] leading-[1.72] text-[#cbd5e1] [word-break:keep-all]">
                  {body}
                </p>
              )
            ) : (
              <p className="m-0 text-[15px] leading-[1.7] text-[#94a3b8]">
                저장된 본문 요약이 없습니다.
              </p>
            )}

            {videos.length ? (
              <section className="mt-6" aria-label="관련 영상">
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
              <section className="mt-6">
                <div className="mb-2 text-[10px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
                  관련 기사
                </div>
                <div className="flex flex-col gap-1.5">
                  {related.map((entry, index) => {
                    const href = relatedLinkHref(entry);
                    const label = entry.title || entry.url || "관련 기사";
                    const source = entry.source ? sourceLabel(entry.source) : "";
                    return href ? (
                      <a
                        key={`${href}-${index}`}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-start gap-2 text-[12.5px] leading-[1.5] text-[#9fb1c8] no-underline hover:text-[#e2e8f0] hover:underline"
                      >
                        <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[#475569]" />
                        <span className="min-w-0 flex-1 [word-break:keep-all]">
                          {label}
                          {source ? (
                            <span className="ml-1 text-[11px] text-[#64748b]">
                              · {source}
                            </span>
                          ) : null}
                          <span aria-hidden="true" className="ml-1 text-[#64748b]">
                            ↗
                          </span>
                        </span>
                      </a>
                    ) : (
                      <div
                        key={`${label}-${index}`}
                        className="flex items-start gap-2 text-[12.5px] leading-[1.5] text-[#9fb1c8]"
                      >
                        <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[#475569]" />
                        <span className="min-w-0 flex-1 [word-break:keep-all]">
                          {label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            <div className="mt-6 border-t border-[#1a2433] pt-5" data-capture-hide="true">
              <SourceIconRow item={item} className={actionLinks.length ? "mb-3" : ""} />
              {actionLinks.length ? (
                <div className="flex flex-wrap items-center gap-2">
                  {actionLinks.map((link) => (
                    <a
                      key={link.href}
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`inline-flex h-10 items-center justify-center rounded-lg px-4 text-[13px] font-extrabold no-underline transition-colors ${
                        link.primary
                          ? "bg-[#7dd3fc] text-[#08111b] hover:bg-[#bae6fd]"
                          : "border border-[#31435b] bg-[#131c29] text-[#e2e8f0] hover:border-[#475569] hover:bg-[#1a2637]"
                      }`}
                    >
                      {link.label}
                    </a>
                  ))}
                </div>
              ) : null}
            </div>

            <p className="mt-6 text-[11.5px] leading-[1.6] text-[#64748b] [word-break:keep-all]" data-capture-hide="true">
              이 페이지는 기사가 처음 저장된 시점의 스냅샷입니다. 원문 기사의
              최신 내용과 다를 수 있습니다.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
