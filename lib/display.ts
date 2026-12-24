import type { Item } from "./types";

export const SOURCE_LABELS: Record<string, string> = {
  zum: "Zum",
  naver: "네이버",
  nate: "네이트",
  gnews: "구글뉴스",
  google: "구글",
  signal: "시그널",
  gtrends: "구글 트렌드",
  msn: "MSN",
  daum: "다음",
};

export interface LinkItem {
  href: string;
  label: string;
  primary?: boolean;
}

export type MoveDir = "up" | "down" | "new" | "same";

const SEARCH_PREFIX_RE =
  /^(?:가수|배우|감독|교수|의원|장관|대통령|검사|판사|작가|아나운서|코미디언|개그맨|모델|선수|코치|대표|회장|사장|목사|신부|박사)\s+/;
const SEARCH_TOKEN_END_RE =
  /(?:하면서|하면서도|하더니|더니|했더니|하니|해서|하여|하고|한다|했다|된다|됐다|이다|였다|하는|되는|있는|없는|않는|많은|적은|위한|통해|대해|부터|까지|에서|으로|라고|다고|라는|다는|면서|지만|는데|도록|으며|하며|하면|같은|같다|싶다|해명한|폭등한|터졌다|터진|어졌다|졌다|내려온다|올라간다|나타났다)$/;
const SEARCH_STOP_WORDS = new Set([
  "정말",
  "진짜",
  "이제",
  "다시",
  "모두",
  "가장",
  "너무",
  "아직",
  "이번",
  "오늘",
  "내일",
  "어제",
  "올해",
  "올해의",
  "내년",
  "단독",
  "속보",
  "영상",
  "사진",
  "인터뷰",
  "이유",
  "상황",
  "사실",
  "문제",
  "논란",
  "발언",
  "공개",
  "발표",
  "결국",
  "관련",
  "대한",
  "위한",
  "통해",
  "대해",
  "어떻게",
  "왜",
  "무슨",
  "누가",
  "어디",
  "언제",
  "그리고",
  "하지만",
  "그러나",
  "또는",
  "및",
  "vs",
  "VS",
  "만에",
  "분야",
  "연속",
  "정도",
  "가운데",
  "모습",
  "선임",
  "발생",
]);

function stripSearchParticle(token: string): string {
  let value = token;
  const multi = /(?:보다|처럼|같이|에서|으로|까지|부터|에게|한테|용)$/;
  if (multi.test(value)) {
    value = value.replace(multi, "");
  } else if (value.length >= 4) {
    value = value.replace(/(?:은|는|이|가|을|를|에|와|과|의|도|만|로|서)$/, "");
  }
  return value;
}

export function shortSearchKeyword(
  item: Pick<Item, "keyword" | "displayKeyword">
): string {
  const explicit = String(item.displayKeyword || "").trim();
  if (explicit) return explicit.slice(0, 16);
  let raw = String(item.keyword || "").trim();
  if (!raw) return "";
  raw = raw.replace(/^[\s[\](){}<>【】"'"“”‘’]+|[\s[\](){}<>【】"'"“”‘’]+$/g, "");
  const commaPart = raw.split(/[,，]/)[0]?.trim();
  if (commaPart && commaPart.length >= 2 && commaPart.length <= 18) {
    raw = commaPart;
  }
  raw = raw
    .replace(SEARCH_PREFIX_RE, "")
    .replace(/["'“”‘’]/g, "")
    .replace(/\s*[.!?…].*$/, "")
    .trim();
  const tokens = raw
    .split(/\s+/)
    .map((token) =>
      stripSearchParticle(token.replace(/^[,·\-~]+|[,·\-~]+$/g, ""))
    )
    .filter((token) => {
      if (!token) return false;
      if (/^\d/.test(token)) return false;
      if (token.length < 2 && !/[A-Za-z0-9]/.test(token)) return false;
      if (SEARCH_STOP_WORDS.has(token)) return false;
      if (SEARCH_TOKEN_END_RE.test(token)) return false;
      return true;
    });
  const chosen: string[] = [];
  for (const token of tokens) {
    const next = [...chosen, token].join(" ");
    if (next.length <= 14) {
      chosen.push(token);
    } else if (!chosen.length) {
      chosen.push(token.slice(0, 14));
    }
    if (chosen.length >= 2) break;
  }
  if (chosen.length) return chosen.join(" ");
  return raw.slice(0, 14) || String(item.keyword || "").slice(0, 14);
}

export function sourceLabel(source?: string): string {
  if (!source) return "기사";
  return SOURCE_LABELS[source] ?? source;
}

export function articleLinkItems(item: Item): LinkItem[] {
  const primaryHref = (item.originalUrl || item.url || "").trim();
  if (!primaryHref) return [];
  return [
    {
      href: primaryHref,
      label: "원문 기사 열기 ↗",
      primary: true,
    },
  ];
}

export function relatedLinkHref(related: {
  url?: string;
  originalUrl?: string;
}): string {
  return String(related.originalUrl || related.url || "").trim();
}

export function movementDir(item: Item): MoveDir {
  if (item.state === "NEW") return "new";
  const delta = Number(item.delta) || 0;
  if (delta > 0) return "up";
  if (delta < 0) return "down";
  if (item.state === "RISING") return "up";
  if (item.state === "FALLING") return "down";
  return "same";
}

export function heatValue(item: Item): string {
  const delta = Math.abs(Number(item.delta) || 0);
  return (0.16 + Math.min(0.18, delta * 0.05)).toFixed(3);
}

export function tileBackground(item: Item): string {
  const dir = movementDir(item);
  const pct = Math.round(Number(heatValue(item)) * 100);

  if (dir === "up") return `color-mix(in srgb, #10b981 ${pct}%, #0f1a18)`;
  if (dir === "down") return `color-mix(in srgb, #f43f5e ${pct}%, #1a1215)`;
  if (dir === "new") return "color-mix(in srgb, #94a3b8 14%, #101720)";
  return "#151c27";
}

export function tileTextMetrics(
  width: number,
  height: number
): { fontSize: number; lines: number } {
  const lines = height < 58 ? 2 : height > width * 1.2 ? 4 : 3;
  let fontSize = Math.sqrt(Math.max(1, width * height)) / 8.8;
  fontSize = Math.max(
    9,
    Math.min(
      34,
      Math.min(fontSize, Math.max(9, width / 5.8)),
      Math.max(9, (height - 10) / (lines * 1.2))
    )
  );
  return { fontSize, lines };
}

export interface KeywordSegment {
  text: string;
  highlight: boolean;
}

const KEYWORD_TOKEN_RE =
  /[\uAC00-\uD7A3A-Za-z0-9]+(?:[·&][\uAC00-\uD7A3A-Za-z0-9]+)*/g;
const HIGHLIGHT_TOKEN_END_RE =
  /(?:하면서|하면서도|하더니|더니|했더니|하니|해서|하여|하고|한다|했다|된다|됐다|이다|였다|하는|되는|있는|없는|않는|많은|적은|위한|통해|대해|라고|다고|라는|다는|면서|지만|는데|도록|으며|하며|같은|같다|싶다|해명한|폭등한|터졌다|터진|어졌다|졌다|내려온다|올라간다|나타났다|들어온다|벌어지나|되었나요|했네|졌네|온다|간다|사라진|먹고|가고|쓰고|산다|만든|나선|열렸다|잡았다|터졌네|꿈꾸던|하던|되던|던|챙기고|챙겨라|벌어|만들|나서|열려|잡아|나왔다|왔다|갔다|있어|없어|맛있어|재밌어|는다|받는다|난다)$/;
const HIGHLIGHT_SUFFIX_RE =
  /(?:에서부터|으로부터|에게서|한테서|에서는|에서도|으로는|으로도|까지는|부터는|이라도|이라고는|이라고|에서|에게|한테|으로|까지|부터|보다|처럼|같이|에는|에도|이나|이란|와는|과는|라도|씨|께|와|과|의|은|는|이|가|을|를|에|서|도|만|로|나|란|랑|하다|한다|했다|된다|됐다|이다|였다|해요|했던|됐던|였던|이었던|였습니다|습니다|합니다|됩니다|하면|이면)$/;
const HIGHLIGHT_STOP_WORDS = new Set([
  ...SEARCH_STOP_WORDS,
  "그",
  "안",
  "못",
  "더",
  "또",
  "잘",
  "좀",
  "연",
  "월",
  "년",
  "명",
  "곳",
  "때",
  "및",
  "등",
  "위",
  "중",
  "후",
  "전",
  "내",
  "외",
  "새",
  "옛",
  "온",
  "간",
  "본",
  "한",
  "두",
  "세",
  "네",
  "수",
  "것",
  "줄",
  "때문",
  "이후",
  "이전",
  "현재",
  "최근",
  "오늘",
  "내일",
  "어제",
  "실제",
  "정도",
]);
const HIGHLIGHT_NUMERIC_RE =
  /^\d[\d,.]*(?:년|개월|일|시간|분|초|명|개|억|만|천|원|도|%|인|대|위|조|회|차|호|월)*$/;

const HIGHLIGHT_ROLE_WORDS = new Set([
  "가수",
  "배우",
  "감독",
  "교수",
  "의원",
  "장관",
  "대통령",
  "검사",
  "판사",
  "작가",
  "아나운서",
  "코미디언",
  "개그맨",
  "모델",
  "선수",
  "코치",
  "대표",
  "회장",
  "사장",
  "목사",
  "신부",
  "박사",
]);
const HIGHLIGHT_KEEP_TWO_CHAR = new Set([
  "마을",
  "가을",
  "여울",
  "아이",
  "나이",
  "사이",
  "종이",
  "오이",
  "국가",
  "작가",
  "화가",
  "포도",
  "지도",
  "태도",
  "제도",
  "속도",
  "온도",
  "강도",
  "농도",
  "밀도",
  "시도",
  "유도",
  "정도",
  "노인",
  "원인",
  "주의",
  "회의",
  "정의",
  "의의",
]);
const HIGHLIGHT_ENGLISH_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "to",
  "in",
  "on",
  "for",
  "and",
  "or",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "with",
  "without",
  "from",
  "at",
  "by",
  "as",
  "that",
  "this",
  "it",
  "its",
  "can",
  "could",
  "will",
  "would",
  "should",
  "may",
  "might",
  "must",
  "not",
  "no",
  "yes",
  "us",
  "we",
  "you",
  "they",
  "his",
  "her",
  "their",
  "pull",
  "push",
  "say",
  "says",
  "get",
  "gets",
  "make",
  "makes",
  "take",
  "takes",
  "give",
  "gives",
  "go",
  "goes",
  "come",
  "comes",
  "see",
  "sees",
  "know",
  "knows",
  "think",
  "thinks",
  "want",
  "wants",
  "need",
  "needs",
  "use",
  "uses",
  "find",
  "finds",
  "tell",
  "tells",
  "ask",
  "asks",
  "work",
  "works",
  "seem",
  "seems",
  "feel",
  "feels",
  "try",
  "tries",
  "leave",
  "leaves",
  "call",
  "calls",
  "good",
  "bad",
  "new",
  "old",
  "top",
  "best",
  "more",
  "most",
  "very",
  "just",
  "now",
  "then",
  "than",
  "into",
  "over",
  "after",
  "before",
  "about",
  "up",
  "down",
  "out",
  "off",
  "but",
  "if",
  "so",
]);

function splitParticle(token: string): { stem: string; suffix: string } {
  const match = token.match(HIGHLIGHT_SUFFIX_RE);
  if (match && match.index !== undefined) {
    const index = match.index;
    const allowSingle =
      index >= 2 ||
      (index === 1 &&
        match[0].length === 1 &&
        ["은", "는", "을", "를", "에"].includes(match[0]) &&
        !HIGHLIGHT_KEEP_TWO_CHAR.has(token));
    if (allowSingle) {
      return { stem: token.slice(0, index), suffix: token.slice(index) };
    }
  }
  return { stem: token, suffix: "" };
}

function highlightTokenScore(token: string, index: number): {
  score: number;
  stem: string;
} {
  if (!token) return { score: 0, stem: "" };
  const lower = token.toLowerCase();
  if (HIGHLIGHT_STOP_WORDS.has(token) || HIGHLIGHT_STOP_WORDS.has(lower)) {
    return { score: 0, stem: "" };
  }
  if (HIGHLIGHT_ENGLISH_STOP_WORDS.has(lower)) {
    return { score: 0, stem: "" };
  }
  if (index === 0 && HIGHLIGHT_ROLE_WORDS.has(token)) {
    return { score: 0, stem: "" };
  }
  if (/^\d/.test(token) || HIGHLIGHT_NUMERIC_RE.test(token)) {
    return { score: 0, stem: "" };
  }
  if (HIGHLIGHT_TOKEN_END_RE.test(token)) return { score: 0, stem: "" };
  const cleaned = token.replace(/·(?:전|현|前|現)$/, "");
  const { stem } = splitParticle(cleaned);
  if (HIGHLIGHT_TOKEN_END_RE.test(stem)) return { score: 0, stem: "" };
  if (stem.length < 2) return { score: 0, stem: "" };
  if (HIGHLIGHT_STOP_WORDS.has(stem)) return { score: 0, stem: "" };
  let score = stem.length;
  if (cleaned.includes("·")) score += 1.5;
  if (/[A-Z]/.test(cleaned)) score += 0.8;
  if (stem.length >= 5) score += 0.5;
  score -= index * 0.02;
  return { score, stem };
}

/**
 * 이슈 제목에서 강조할 핵심 단어 1~2개를 골라 세그먼트로 반환한다.
 * 원문 문자열과 공백/구두점은 그대로 유지한다.
 */
export function highlightKeywordSegments(text: string): KeywordSegment[] {
  const raw = String(text || "");
  if (!raw) return [];
  const matches: {
    start: number;
    end: number;
    score: number;
    order: number;
  }[] = [];
  KEYWORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let order = 0;
  while ((match = KEYWORD_TOKEN_RE.exec(raw)) !== null) {
    const token = match[0];
    const { score, stem } = highlightTokenScore(token, order);
    if (score > 0 && stem) {
      matches.push({
        start: match.index,
        // 어간만 자르지 않고 조사·어미가 붙은 원래 단어 전체를 강조한다.
        end: match.index + token.length,
        score,
        order,
      });
    }
    order += 1;
  }
  let intervals: { start: number; end: number }[] = [];
  if (matches.length) {
    const maxHighlights = raw.length <= 10 ? 1 : 2;
    intervals = [...matches]
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, maxHighlights)
      .map((item) => ({
        start: item.start,
        end: item.end,
      }));
  } else {
    const rawTokens = [...raw.matchAll(/[\uAC00-\uD7A3A-Za-z0-9]{2,}/g)].map(
      (m) => ({
        start: m.index ?? 0,
        text: m[0],
      })
    );
    const pickFallback = (allowNumeric: boolean) => {
      const candidates = rawTokens
        .map((entry) => {
          const lower = entry.text.toLowerCase();
          if (
            HIGHLIGHT_STOP_WORDS.has(entry.text) ||
            HIGHLIGHT_ENGLISH_STOP_WORDS.has(lower) ||
            HIGHLIGHT_TOKEN_END_RE.test(entry.text)
          ) {
            return null;
          }
          if (!allowNumeric && /^\d/.test(entry.text)) return null;
          const cleaned = entry.text.replace(/·(?:전|현|前|現)$/, "");
          const { stem } = splitParticle(cleaned);
          if (!stem || HIGHLIGHT_STOP_WORDS.has(stem)) return null;
          if (splitParticle(entry.text).stem !== entry.text && stem.length < 2) {
            // allow one-syllable stem only if a clear particle was removed
          }
          if (stem.length < 1) return null;
          return { ...entry, stemLength: stem.length };
        })
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
      return candidates.sort(
        (a, b) => b.stemLength - a.stemLength || a.start - b.start
      )[0];
    };
    const fallback = pickFallback(false) ?? pickFallback(true);
    if (fallback) {
      intervals = [
        {
          start: fallback.start,
          end: fallback.start + fallback.text.length,
        },
      ];
    }
  }
  if (!intervals.length) return [{ text: raw, highlight: false }];
  intervals.sort((a, b) => a.start - b.start);
  const segments: KeywordSegment[] = [];
  let cursor = 0;
  for (const interval of intervals) {
    if (interval.start > cursor) {
      segments.push({ text: raw.slice(cursor, interval.start), highlight: false });
    }
    segments.push({
      text: raw.slice(interval.start, interval.end),
      highlight: true,
    });
    cursor = interval.end;
  }
  if (cursor < raw.length) {
    segments.push({ text: raw.slice(cursor), highlight: false });
  }
  return segments;
}
