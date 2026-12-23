"use client";

import { useMemo } from "react";

import { plainText, shorten } from "./ArticleGlance";

interface ArticleWhyCardProps {
  rawBody: string;
}

interface WhyItem {
  tag?: string;
  text: string;
}

const FUTURE_RE =
  /(?:앞으로|예정|계획|전망|기대|내년|다음\s*(?:달|주|해)|될 것으로|할 것으로|하기로|예고|발표할|내놓을|추진|전망했|계획이에요|예정이에요|할 계획)/;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。])\s+|\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 10);
}

function extractWhy(rawBody: string): {
  background?: WhyItem;
  current?: WhyItem;
  outlook?: WhyItem;
} {
  const html = String(rawBody || "");
  if (!html.trim()) return {};

  const paragraphs = Array.from(
    html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)
  )
    .map((match) => plainText(match[1]))
    .filter((text) => text.length >= 8);
  const lead = paragraphs[0] || "";
  let extra = paragraphs.filter(
    (text) => text !== lead && !/^이 기사는(?:\s|$)/.test(text)
  );

  if (!paragraphs.length && !/<[a-z][^>]*>/i.test(html)) {
    const textParagraphs = html
      .split(/\n{2,}/)
      .map((part) => plainText(part))
      .filter((text) => text.length >= 8);
    const textLead = textParagraphs[0] || "";
    extra = textParagraphs.filter(
      (text) => text !== textLead && !/^이 기사는(?:\s|$)/.test(text)
    );
  }

  const steps = Array.from(
    html.matchAll(
      /<span[^>]*class="[^"]*diagram-step-label[^"]*"[^>]*>([\s\S]*?)<\/span>\s*<span[^>]*class="[^"]*diagram-step-text[^"]*"[^>]*>([\s\S]*?)<\/span>/gi
    )
  )
    .map((match) => ({
      label: plainText(match[1]),
      text: plainText(match[2]),
    }))
    .filter((step) => step.text.length >= 4);

  let background: WhyItem | undefined;
  let current: WhyItem | undefined;

  if (steps.length >= 2) {
    const first = steps[0];
    const last = steps[steps.length - 1];
    background = {
      tag: first.label || undefined,
      text: shorten(first.text, 92),
    };
    current = {
      tag: last.label || undefined,
      text: shorten(last.text, 92),
    };
  } else if (extra.length >= 2) {
    background = { text: shorten(extra[0], 92) };
    current = { text: shorten(extra[extra.length - 1], 92) };
  } else if (extra.length === 1) {
    current = { text: shorten(extra[0], 92) };
  } else if (steps.length === 1) {
    current = {
      tag: steps[0].label || undefined,
      text: shorten(steps[0].text, 92),
    };
  }

  if (background && current && background.text === current.text) {
    background = undefined;
  }

  const sentences = extra.flatMap(splitSentences);
  let outlookText = "";
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    const sentence = sentences[index];
    if (!FUTURE_RE.test(sentence)) continue;
    if (sentence === background?.text || sentence === current?.text) continue;
    if (
      background &&
      sentence.includes(background.text.replace(/…$/, ""))
    ) {
      continue;
    }
    if (current && sentence.includes(current.text.replace(/…$/, ""))) {
      continue;
    }
    outlookText = shorten(sentence, 96);
    break;
  }

  return {
    background,
    current,
    outlook: outlookText ? { text: outlookText } : undefined,
  };
}

export default function ArticleWhyCard({ rawBody }: ArticleWhyCardProps) {
  const why = useMemo(() => extractWhy(rawBody), [rawBody]);
  if (!why.background && !why.current && !why.outlook) return null;

  const rows = [
    { key: "background", label: "배경", item: why.background },
    { key: "current", label: "지금", item: why.current },
    { key: "outlook", label: "앞으로", item: why.outlook },
  ].filter(
    (row): row is { key: string; label: string; item: WhyItem } =>
      Boolean(row.item?.text)
  );

  return (
    <section className="article-why" aria-label="왜 지금 뜨나">
      <div className="why-head">
        <span className="why-icon" aria-hidden="true">
          ?
        </span>
        <span>왜 지금 뜨나?</span>
      </div>
      <div className="why-rows">
        {rows.map((row) => (
          <div key={row.key} className={`why-row why-${row.key}`}>
            <span className="why-label">{row.label}</span>
            <div className="why-text">
              {row.item.tag ? (
                <span className="why-tag">{row.item.tag}</span>
              ) : null}
              {row.item.text}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
