import { SITE_NAME, SITE_URL } from "@/lib/site";

export type ShareImageOutcome = "shared" | "cancelled" | "preview";

const MAX_IMAGE_BYTES = 8_000_000;
const MAX_CANVAS_AREA = 6_000_000;
const MAX_CANVAS_SIDE = 10_000;
const TARGET_IMAGE_WIDTH = 1080;

const CAPTURE_STYLE_TEXT = `
.share-capture-root,
.share-capture-root *,
.share-capture-root *::before,
.share-capture-root *::after {
  animation: none !important;
  transition: none !important;
  caret-color: transparent !important;
}
.share-capture-root .diagram-timeline .diagram-step::after {
  display: none !important;
}
`;

function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });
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

function finalizeShareClone(clone: HTMLElement, width: number): void {
  clone.classList.add("share-capture-root");
  clone.removeAttribute("aria-hidden");
  clone.style.width = "100%";
  clone.style.height = "auto";
  clone.style.minHeight = "0";
  clone.style.maxHeight = "none";
  clone.style.overflow = "visible";
  clone.style.flex = "none";
  clone.style.background = "#0b111b";

  clone
    .querySelectorAll<HTMLElement>("[data-capture-hide]")
    .forEach((element) => element.remove());

  const hero = clone.querySelector<HTMLElement>("[data-focus-hero]");
  if (hero) {
    hero.style.height = `${Math.max(190, Math.min(280, Math.round(width * 0.37)))}px`;
    hero.style.minHeight = "0";
    hero.style.flex = "0 0 auto";
    hero.style.touchAction = "auto";
  }

  const scrollArea = clone.querySelector<HTMLElement>("[data-article-scroll]");
  if (scrollArea) {
    scrollArea.style.flex = "none";
    scrollArea.style.height = "auto";
    scrollArea.style.minHeight = "0";
    scrollArea.style.maxHeight = "none";
    scrollArea.style.overflow = "visible";
    scrollArea.style.paddingBottom = "0";
  }

  // 막대 그래프는 캡처 순간의 중간값이 아니라 최종 길이와 숫자로 고정한다.
  clone.querySelectorAll<HTMLElement>(".news-bars .bar-row").forEach((row) => {
    const fill = row.querySelector<HTMLElement>(".bar-fill");
    const value = row.querySelector<HTMLElement>(".bar-value");
    const finalWidth = fill?.dataset.finalWidth;
    const finalText = value?.dataset.finalText;
    if (fill && finalWidth) fill.style.width = finalWidth;
    if (value && finalText !== undefined) value.textContent = finalText;
  });

  if (scrollArea) {
    const footer = document.createElement("div");
    footer.setAttribute(
      "style",
      "margin-top:22px;padding-top:14px;border-top:1px solid #1a2433;display:flex;align-items:center;justify-content:space-between;gap:12px;color:#94a3b8;font-size:11px;line-height:1.4;"
    );
    const brand = document.createElement("span");
    brand.textContent = SITE_NAME;
    brand.setAttribute(
      "style",
      "color:#f5f3ef;font-size:12px;font-weight:800;letter-spacing:-0.2px;"
    );
    const site = document.createElement("span");
    site.textContent = SITE_URL.replace(/^https?:\/\//, "");
    site.setAttribute("style", "color:#7dd3fc;font-weight:700;");
    footer.append(brand, site);
    scrollArea.appendChild(footer);
  }
}

export async function captureArticleImage(source: HTMLElement): Promise<Blob> {
  const width = Math.max(
    280,
    Math.round(source.offsetWidth || source.getBoundingClientRect().width || 720)
  );
  const wrapper = document.createElement("div");
  wrapper.setAttribute("aria-hidden", "true");
  wrapper.style.cssText = [
    "position:fixed",
    "left:-20000px",
    "top:0",
    `width:${width}px`,
    "min-width:0",
    "max-width:none",
    "margin:0",
    "padding:0",
    "overflow:visible",
    "pointer-events:none",
    "z-index:-1",
    "background:#0b111b",
  ].join(";");

  const styleElement = document.createElement("style");
  styleElement.textContent = CAPTURE_STYLE_TEXT;

  const clone = source.cloneNode(true) as HTMLElement;
  finalizeShareClone(clone, width);
  wrapper.appendChild(clone);
  document.head.appendChild(styleElement);
  document.body.appendChild(wrapper);

  try {
    if (document.fonts?.ready) {
      await document.fonts.ready.catch(() => undefined);
    }
    await nextPaint();

    const height = Math.max(
      1,
      Math.ceil(
        Math.max(
          clone.getBoundingClientRect().height,
          wrapper.getBoundingClientRect().height
        )
      )
    );
    const desiredScale = Math.max(
      1,
      Math.min(3, TARGET_IMAGE_WIDTH / width)
    );
    const areaScale = Math.sqrt(MAX_CANVAS_AREA / Math.max(1, width * height));
    const sideScale = MAX_CANVAS_SIDE / Math.max(width, height);
    const scale = Math.max(
      0.75,
      Math.min(desiredScale, areaScale, sideScale)
    );
    const roundedScale = Math.floor(scale * 100) / 100;

    const { domToBlob } = await import("modern-screenshot");
    const blob = await domToBlob(clone, {
      width,
      height,
      scale: roundedScale,
      type: "image/png",
      quality: 1,
      backgroundColor: "#0b111b",
      timeout: 20_000,
      fetchFn: fetchCaptureImage,
    });
    if (!blob || !blob.size) {
      throw new Error("캡처 이미지가 비어 있습니다.");
    }
    return blob;
  } finally {
    wrapper.remove();
    styleElement.remove();
  }
}

function sanitizeFilenamePart(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || "기사";
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: string }).name === "AbortError"
  );
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

export function buildShareImageFilename(title: string): string {
  return `${SITE_NAME}_${sanitizeFilenamePart(title)}.png`;
}

export function saveShareImage(blob: Blob, filename: string): void {
  downloadBlob(blob, filename);
}

export async function shareArticleImageBlob(
  blob: Blob,
  title: string
): Promise<ShareImageOutcome> {
  const filename = buildShareImageFilename(title);
  const file = new File([blob], filename, { type: "image/png" });

  let canUseNativeShare = false;
  try {
    canUseNativeShare =
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [file] });
  } catch {
    canUseNativeShare = false;
  }

  if (canUseNativeShare) {
    try {
      // 이미지 파일만 전달한다. 링크나 부가 텍스트는 함께 보내지 않는다.
      await navigator.share({ files: [file] });
      return "shared";
    } catch (error) {
      if (isAbortError(error)) return "cancelled";
    }
  }

  // PC 등 파일 공유 API가 없는 환경에서는 이미지 공유 창을 띄운다.
  return "preview";
}
