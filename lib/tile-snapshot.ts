import type { Item } from "@/lib/types";

const MAX_IMAGE_BYTES = 8_000_000;
const SNAPSHOT_CACHE_LIMIT = 16;
const snapshotCache = new Map<string, Promise<HTMLCanvasElement>>();
const fontDataCache = new Map<string, Promise<string>>();

interface SnapshotFontFace {
  family: string;
  cssText: string;
  ranges: Array<[number, number]>;
  urls: string[];
}

let snapshotFontFaces: SnapshotFontFace[] | null = null;

function parseUnicodeRange(value: string): Array<[number, number]> {
  if (!value.trim()) return [];
  const ranges: Array<[number, number]> = [];
  const pattern = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const rawStart = match[1].toLowerCase();
    const rawEnd = match[2]?.toLowerCase();
    if (rawStart.includes("?")) {
      const start = Number.parseInt(rawStart.replace(/\?/g, "0"), 16);
      const end = Number.parseInt(rawStart.replace(/\?/g, "f"), 16);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        ranges.push([start, end]);
      }
      continue;
    }
    const start = Number.parseInt(rawStart, 16);
    const end = rawEnd ? Number.parseInt(rawEnd, 16) : start;
    if (Number.isFinite(start) && Number.isFinite(end)) {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

function collectSnapshotFontFaces(): SnapshotFontFace[] {
  if (snapshotFontFaces) return snapshotFontFaces;
  const faces: SnapshotFontFace[] = [];
  if (typeof document === "undefined") return faces;

  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if (rule.type !== 5) continue; // CSSRule.FONT_FACE_RULE
      const face = rule as CSSFontFaceRule;
      const family = face.style
        .getPropertyValue("font-family")
        .trim()
        .replace(/^["']|["']$/g, "");
      const cssText = face.cssText;
      const urls = Array.from(
        cssText.matchAll(/url\((["']?)([^"')]+)\1\)/g)
      ).map((entry) => entry[2]);
      if (!family || !urls.length) continue;
      faces.push({
        family,
        cssText,
        ranges: parseUnicodeRange(face.style.getPropertyValue("unicode-range")),
        urls,
      });
    }
  }
  snapshotFontFaces = faces;
  return faces;
}

function fetchFontDataUrl(url: string): Promise<string> {
  const absolute = new URL(url, window.location.href).href;
  const cached = fontDataCache.get(absolute);
  if (cached) return cached;
  const promise = (async () => {
    const res = await fetch(absolute, { cache: "force-cache" });
    if (!res.ok) throw new Error(`font HTTP ${res.status}`);
    return await readBlobAsDataUrl(await res.blob());
  })();
  fontDataCache.set(absolute, promise);
  promise.catch(() => {
    if (fontDataCache.get(absolute) === promise) {
      fontDataCache.delete(absolute);
    }
  });
  return promise;
}

function elementFontFamilies(element: HTMLElement): string[] {
  return window
    .getComputedStyle(element)
    .fontFamily.split(",")
    .map((part) => part.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

function collectSnapshotChars(element: HTMLElement): Set<number> {
  const chars = new Set<number>([0x20, 0x2026]);
  const text = element.textContent || "";
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code !== undefined) chars.add(code);
  }
  return chars;
}

/**
 * 스냅샷에 실제로 쓰인 글자에 해당하는 Noto Sans KR 유니코드 조각만 골라
 * data URL 폰트로 심는다. 124개 전체 서브셋을 매번 가져오지 않게 하기 위함.
 */
async function buildSnapshotFontCss(element: HTMLElement): Promise<string> {
  const families = new Set(elementFontFamilies(element));
  const chars = collectSnapshotChars(element);
  if (!families.size || !chars.size) return "";
  const faces = collectSnapshotFontFaces().filter((face) => {
    if (!families.has(face.family)) return false;
    if (!face.ranges.length) return true;
    for (const code of chars) {
      if (face.ranges.some(([start, end]) => code >= start && code <= end)) {
        return true;
      }
    }
    return false;
  });
  if (!faces.length) return "";

  const cssParts = await Promise.all(
    faces.map(async (face) => {
      try {
        const dataUrls = await Promise.all(face.urls.map(fetchFontDataUrl));
        let index = 0;
        return face.cssText.replace(
          /url\((["']?)([^"')]+)\1\)/g,
          () => {
            const dataUrl = dataUrls[index] ?? "";
            index += 1;
            return dataUrl ? `url("${dataUrl}")` : "none";
          }
        );
      } catch {
        // 일부 폰트 조각을 못 가져오면 해당 글자는 시스템 폴백으로 렌더링한다.
        return "";
      }
    })
  );
  return cssParts.filter(Boolean).join("\n");
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error ?? new Error("이미지를 읽지 못했습니다."));
    reader.readAsDataURL(blob);
  });
}

async function fetchCaptureImage(url: string): Promise<string | false> {
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return false;
  try {
    const target = new URL(url, window.location.href);
    if (target.protocol !== "http:" && target.protocol !== "https:") return false;
    if (target.origin === window.location.origin) return false;
    const res = await fetch(
      `/api/image?url=${encodeURIComponent(target.href)}`,
      { cache: "force-cache" }
    );
    if (!res.ok) return false;
    const blob = await res.blob();
    if (!blob.size || blob.size > MAX_IMAGE_BYTES) return false;
    if (!blob.type.startsWith("image/")) return false;
    return await readBlobAsDataUrl(blob);
  } catch {
    return false;
  }
}

function snapshotSignature(
  item: Item,
  width: number,
  height: number,
  variant: "news" | "search",
  scale: number
): string {
  return JSON.stringify([
    variant,
    width,
    height,
    scale,
    item.keyword || "",
    item.displayKeyword || "",
    item.state || "",
    Number(item.delta) || 0,
    item.image || "",
  ]);
}

function remember(
  key: string,
  promise: Promise<HTMLCanvasElement>
): Promise<HTMLCanvasElement> {
  snapshotCache.delete(key);
  snapshotCache.set(key, promise);
  while (snapshotCache.size > SNAPSHOT_CACHE_LIMIT) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest === undefined) break;
    snapshotCache.delete(oldest);
  }
  return promise;
}

/**
 * 타일 앞면 DOM을 한 장의 텍스처 캔버스로 캡처한다.
 * 같은 내용의 타일은 캐시를 재사용해 다음 갱신 때도 같은 텍스처를 쓴다.
 */
export function captureTileFaceSnapshot(
  element: HTMLElement,
  item: Item,
  width: number,
  height: number,
  variant: "news" | "search",
  scale: number
): Promise<HTMLCanvasElement> {
  const key = snapshotSignature(item, width, height, variant, scale);
  const existing = snapshotCache.get(key);
  if (existing) {
    snapshotCache.delete(key);
    snapshotCache.set(key, existing);
    return existing;
  }

  const promise = (async () => {
    if (typeof document !== "undefined" && document.fonts?.ready) {
      await document.fonts.ready.catch(() => undefined);
    }
    const { domToCanvas } = await import("modern-screenshot");
    const fontCss = await buildSnapshotFontCss(element).catch(() => "");
    const canvas = await domToCanvas(element, {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      scale,
      backgroundColor: null,
      fetchFn: fetchCaptureImage,
      font: fontCss ? { cssText: fontCss } : false,
      timeout: 15_000,
    });
    if (!canvas.width || !canvas.height) {
      throw new Error("타일 스냅샷이 비어 있습니다.");
    }
    return canvas;
  })();

  remember(key, promise).catch(() => {
    if (snapshotCache.get(key) === promise) snapshotCache.delete(key);
  });
  return promise;
}
