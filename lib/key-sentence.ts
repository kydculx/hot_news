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

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?。]+[.!?。]+/g) || [text])
    .map((part) => part.trim())
    .filter((part) => part.length >= 18);
}

const RESULT_RE =
  /(?:선고|발표|결정|확정|체포|구속|사망|숨진|숨졌|합의|인상|인하|급등|급락|최대|최초|역대|돌파|적발|위반|수사|재판|판결|전망|예정|계획|피해|지원|증가|감소|기록|환수|회수|시행|개정|폐지|중단|재개|출시|공개|선정|당선|사퇴|해임|임명|연장|축소|확대)/;
const CONTEXT_RE = /(?:때문|결과|영향|핵심|결국|이유|원인|쟁점|관건|반면|하지만|그러나|다만)/;

interface ParagraphInfo {
  index: number;
  raw: string;
  attrs: string;
  inner: string;
  innerIndex: number;
}

function scoreSentence(
  sentence: string,
  paragraphIndex: number,
  totalParagraphs: number
): number {
  const length = sentence.length;
  if (length < 18 || length > 180) return 0;
  if (/^이 기사는(?:\s|$)/.test(sentence)) return 0;
  let score = 0;
  if (/\d/.test(sentence)) score += 3;
  if (RESULT_RE.test(sentence)) score += 3;
  if (CONTEXT_RE.test(sentence)) score += 1.5;
  if (length >= 28 && length <= 110) score += 1;
  if (length > 130) score -= 0.8;
  if (paragraphIndex === totalParagraphs - 1) score += 1.4;
  else if (paragraphIndex >= totalParagraphs - 2) score += 0.7;
  return score;
}

/** 본문 문단 중 핵심 문장 1~2개를 찾아 시각적으로 강조한다. */
export function annotateKeySentences(html: string): string {
  const source = String(html || "");
  if (!source) return source;

  const paragraphs: ParagraphInfo[] = [];
  const pattern = /<p([^>]*)>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(source)) !== null) {
    const attrs = match[1] || "";
    const inner = match[2] || "";
    paragraphs.push({
      index,
      raw: match[0],
      attrs,
      inner,
      innerIndex: match.index,
    });
    index += 1;
  }
  if (!paragraphs.length) return source;

  const candidates: {
    paragraphIndex: number;
    sentenceIndex: number;
    sentence: string;
    score: number;
    stripped: boolean;
  }[] = [];

  for (const paragraph of paragraphs) {
    const text = plainText(paragraph.inner);
    if (!text || /^이 기사는(?:\s|$)/.test(text)) continue;
    const strippedInner = paragraph.inner.replace(
      /<\/?(?:strong|b|em|i|u|mark|span)(?:\s[^>]*)?>/gi,
      ""
    );
    const sentences = splitSentences(text);
    sentences.forEach((sentence, sentenceIndex) => {
      const score = scoreSentence(
        sentence,
        paragraph.index,
        paragraphs.length
      );
      if (score <= 0) return;
      const direct = paragraph.inner.includes(sentence);
      if (!direct && !strippedInner.includes(sentence)) return;
      candidates.push({
        paragraphIndex: paragraph.index,
        sentenceIndex,
        sentence,
        score,
        stripped: !direct,
      });
    });
  }
  if (!candidates.length) return source;

  candidates.sort((a, b) => b.score - a.score || a.sentenceIndex - b.sentenceIndex);
  const chosen = [candidates[0]];
  if (candidates.length > 1) {
    const second = candidates.find(
      (candidate) =>
        candidate.paragraphIndex !== chosen[0].paragraphIndex &&
        candidate.score >= chosen[0].score * 0.82
    );
    if (
      second &&
      paragraphs.length >= 6 &&
      chosen[0].score >= 4 &&
      second.score >= 4
    ) {
      chosen.push(second);
    }
  }

  const byParagraph = new Map<
    number,
    { sentences: string[]; stripped: boolean }
  >();
  for (const item of chosen) {
    const entry = byParagraph.get(item.paragraphIndex) || {
      sentences: [],
      stripped: false,
    };
    entry.sentences.push(item.sentence);
    entry.stripped = entry.stripped || item.stripped;
    byParagraph.set(item.paragraphIndex, entry);
  }

  let result = "";
  let cursor = 0;
  for (const paragraph of paragraphs) {
    const picked = byParagraph.get(paragraph.index);
    if (!picked?.sentences.length) continue;
    const innerEnd = paragraph.innerIndex + paragraph.raw.length;
    result += source.slice(cursor, paragraph.innerIndex);
    let inner = picked.stripped
      ? paragraph.inner.replace(
          /<\/?(?:strong|b|em|i|u|mark|span)(?:\s[^>]*)?>/gi,
          ""
        )
      : paragraph.inner;
    // 문장이 여러 개면 뒤쪽부터 감싸 인덱스가 밀리지 않게 한다.
    for (const sentence of [...picked.sentences].reverse()) {
      const at = inner.indexOf(sentence);
      if (at < 0) continue;
      inner =
        inner.slice(0, at) +
        `<span class="key-sentence">${sentence}</span>` +
        inner.slice(at + sentence.length);
    }
    result += `<p${paragraph.attrs}>${inner}</p>`;
    cursor = innerEnd;
  }
  result += source.slice(cursor);
  return result;
}
