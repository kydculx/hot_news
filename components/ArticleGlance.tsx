"use client";

import { useMemo } from "react";

interface ArticleGlanceProps {
  rawBody: string;
}

interface GlanceStat {
  value: string;
  label: string;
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

function plainText(html: string): string {
  return decodeEntities(
    String(html || "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(?:p|div|li|figcaption|tr)>/gi, " ")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function shorten(text: string, maxLength: number): string {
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

function extractGlance(rawBody: string): {
  lead: string;
  stats: GlanceStat[];
  points: string[];
} {
  const html = String(rawBody || "");
  if (!html.trim()) return { lead: "", stats: [], points: [] };

  const paragraphMatches = Array.from(
    html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)
  )
    .map((match) => plainText(match[1]))
    .filter((text) => text.length >= 8);
  let lead = paragraphMatches[0] || "";
  let extraParagraphs = paragraphMatches.slice(1);

  if (!lead && !/<[a-z][^>]*>/i.test(html)) {
    const textParagraphs = html
      .split(/\n{2,}/)
      .map((part) => plainText(part))
      .filter((text) => text.length >= 8);
    lead = textParagraphs[0] || plainText(html);
    extraParagraphs = textParagraphs.slice(1);
  }

  const values = Array.from(
    html.matchAll(
      /<div[^>]*class="[^"]*\bstat-value\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi
    )
  ).map((match) => plainText(match[1]));
  const labels = Array.from(
    html.matchAll(
      /<div[^>]*class="[^"]*\bstat-label\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi
    )
  ).map((match) => plainText(match[1]));
  const stats: GlanceStat[] = [];
  for (let index = 0; index < Math.min(values.length, labels.length, 4); index += 1) {
    const value = values[index];
    const label = labels[index];
    if (value && label) stats.push({ value, label });
  }

  const points = extraParagraphs
    .filter((text) => text !== lead)
    .filter((text) => !/^이 기사는\b/.test(text))
    .slice(0, stats.length >= 3 ? 1 : 2)
    .map((text) => shorten(text, 78))
    .filter(Boolean);

  return {
    lead: lead ? shorten(lead, 170) : "",
    stats,
    points,
  };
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
  const glance = useMemo(() => extractGlance(rawBody), [rawBody]);
  if (!glance.lead && !glance.stats.length) return null;

  return (
    <section className="article-glance" aria-label="기사 한눈에 보기">
      <div className="glance-head">
        <span className="glance-icon" aria-hidden="true">
          ✦
        </span>
        <span>한눈에 보기</span>
      </div>

      {glance.lead ? <p className="glance-lead">{glance.lead}</p> : null}

      {glance.stats.length ? (
        <div className="glance-stats">
          {glance.stats.map((stat, index) => (
            <div
              key={`${stat.label}-${index}`}
              className="glance-stat"
            >
              <strong>{stat.value}</strong>
              <span>{stat.label}</span>
            </div>
          ))}
        </div>
      ) : null}

      {glance.points.length ? (
        <ul className="glance-points">
          {glance.points.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
