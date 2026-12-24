import type { Item } from "@/lib/types";

const MAX_IMAGE_BYTES = 8_000_000;
const SNAPSHOT_CACHE_LIMIT = 16;
const snapshotCache = new Map<string, Promise<HTMLCanvasElement>>();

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
    const canvas = await domToCanvas(element, {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      scale,
      backgroundColor: null,
      fetchFn: fetchCaptureImage,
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
