"use client";

import { useMemo } from "react";

interface ArticleGlanceProps {
  rawBody: string;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const num = Number(code);
      return Number.isFinite(num) ? String.fromCharCode(num) : "";
    });
}

export function plainText(html: string): string {
  return decodeEntities(
    String(html || "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(?:p|div|li|figcaption|tr)>/gi, " ")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\s+/g, " ")
    .trim();
}

export function shorten(text: string, maxLength: number): string {
  const value = text.trim();
  if (value.length <= maxLength) return value;
  const sliced = value.slice(0, maxLength);
  const sentenceEnd = Math.max(
    sliced.lastIndexOf("."),
    sliced.lastIndexOf("?"),
    sliced.lastIndexOf("!")
  );
  if (sentenceEnd >= maxLength * 0.55) {
    return sliced.slice(0, sentenceEnd + 1);
  }
  const space = sliced.lastIndexOf(" ");
  return `${(space >= maxLength * 0.55 ? sliced.slice(0, space) : sliced).trim()}…`;
}

function extractGlance(rawBody: string): string {
  const html = String(rawBody || "");
  if (!html.trim()) return "";

  const paragraphMatches = Array.from(
    html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)
  )
    .map((match) => plainText(match[1]))
    .filter((text) => text.length >= 8);
  let lead = paragraphMatches[0] || "";

  if (!lead && !/<[a-z][^>]*>/i.test(html)) {
    const textParagraphs = html
      .split(/\n{2,}/)
      .map((part) => plainText(part))
      .filter((text) => text.length >= 8);
    lead = textParagraphs[0] || plainText(html);
  }

  return lead ? shorten(lead, 170) : "";
}


export function stripIntroParagraph(raw: string): string {
  const html = String(raw || "");
  if (!/<[a-z][^>]*>/i.test(html)) return html;
  return html.replace(
    /^\s*<p[^>]*>([\s\S]*?)<\/p>/i,
    (match, inner: string) =>
      /^이 기사는(?:\s|$)/.test(plainText(inner)) ? "" : match
  );
}

export default function ArticleGlance({ rawBody }: ArticleGlanceProps) {
  const lead = useMemo(() => extractGlance(rawBody), [rawBody]);
  if (!lead) return null;

  return (
    <section className="article-glance" aria-label="어떤 기사인가">
      <div className="glance-head">
        <span className="glance-icon" aria-hidden="true">
          ✦
        </span>
        <span>어떤 기사인가?</span>
      </div>

      <p className="glance-lead">{lead}</p>
    </section>
  );
}
