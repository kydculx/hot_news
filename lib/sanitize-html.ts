const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "div",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "mark",
  "s",
  "strike",
  "sub",
  "sup",
  "blockquote",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "a",
  "img",
  "figure",
  "figcaption",
  "code",
  "pre",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
]);

const DROP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
  "svg",
  "math",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "optgroup",
  "link",
  "meta",
  "base",
  "video",
  "audio",
  "source",
  "track",
  "canvas",
  "portal",
]);

const ALLOWED_STYLE_PROPERTIES = new Set([
  "color",
  "background",
  "background-color",
  "font-weight",
  "font-style",
  "font-size",
  "line-height",
  "letter-spacing",
  "text-decoration",
  "text-decoration-line",
  "text-decoration-style",
  "text-decoration-color",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "width",
]);

const SAFE_DIAGRAM_CLASSES = new Set([
  "news-diagram",
  "diagram-flow",
  "diagram-compare",
  "diagram-timeline",
  "diagram-title",
  "diagram-steps",
  "diagram-step",
  "diagram-step-label",
  "diagram-step-text",
  "news-stats",
  "stats-grid",
  "stat-card",
  "stat-value",
  "stat-label",
  "news-bars",
  "bars-list",
  "bar-row",
  "bar-head",
  "bar-label",
  "bar-value",
  "bar-track",
  "bar-fill",
]);

const SAFE_BAR_WIDTH_RE = /^(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?)%$/;

// 본문 하이라이트는 원문 강조·핵심 문장·mark 모두 같은 배경/글자색을 쓴다.
const HIGHLIGHT_BACKGROUND = "rgba(56, 189, 248, 0.14)";
const HIGHLIGHT_TEXT_COLOR = "#7dd3fc";
const INLINE_HIGHLIGHT_TAGS = new Set([
  "span",
  "mark",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
]);

function isVisibleHighlightBackground(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (
    !normalized ||
    normalized === "transparent" ||
    normalized === "none" ||
    normalized === "initial" ||
    normalized === "inherit" ||
    normalized === "unset"
  ) {
    return false;
  }
  if (
    /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*0(?:\.0+)?\s*\)$/.test(
      normalized
    )
  ) {
    return false;
  }
  if (
    /^(?:rgb|hsl|hsla|oklab|oklch|lab|lch|color)\([^)]*\/\s*0(?:\.0+)?%?\s*\)$/.test(
      normalized
    )
  ) {
    return false;
  }
  return true;
}

const UNSAFE_CSS_VALUE_RE =
  /(url\s*\(|expression\s*\(|javascript\s*:|@import|behavior\s*:|-moz-binding|var\s*\(|image-set\s*\(|element\s*\(|paint\s*\(|cross-fade\s*\()/i;

const SAFE_FONT_SIZE_RE =
  /^(?:0|\d+(?:\.\d+)?(?:px|em|rem|%|pt)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)$/i;

function isSafeFontSize(value: string): boolean {
  if (!SAFE_FONT_SIZE_RE.test(value)) return false;
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(px|em|rem|%|pt)$/i);
  if (!match) return true;
  const size = Number(match[1]);
  const unit = match[2].toLowerCase();
  const maxByUnit: Record<string, number> = {
    px: 48,
    em: 3.5,
    rem: 3.5,
    "%": 350,
    pt: 36,
  };
  return size <= (maxByUnit[unit] ?? 0);
}

const SAFE_LINE_HEIGHT_RE =
  /^(?:normal|\d+(?:\.\d+)?|\d+(?:\.\d+)?(?:px|em|rem|%))$/i;

const SAFE_LETTER_SPACING_RE =
  /^(?:normal|0|-?\d+(?:\.\d+)?(?:px|em|rem))$/i;

const SAFE_BOX_VALUE_RE =
  /^(?:0|\d+(?:\.\d+)?(?:px|em|rem|%))(?:\s+(?:0|\d+(?:\.\d+)?(?:px|em|rem|%))){0,3}$/i;

function isSafeBoxValue(value: string, maxPx: number): boolean {
  if (!SAFE_BOX_VALUE_RE.test(value.trim())) return false;
  for (const token of value.trim().split(/\s+/)) {
    const match = token.match(/^(\d+(?:\.\d+)?)(px|em|rem|%)$/i);
    if (!match) continue;
    const size = Number(match[1]);
    const unit = match[2].toLowerCase();
    const limitUnit = unit === "px" ? maxPx : unit === "%" ? 100 : 4;
    if (size > limitUnit) return false;
  }
  return true;
}

function sanitizeInlineStyle(
  doc: Document,
  raw: string,
  allowBarWidth = false
): Array<[string, string]> {
  if (!raw.trim()) return [];
  const probe = doc.createElement("span");
  probe.setAttribute("style", raw);
  const safe: Array<[string, string]> = [];
  for (const property of Array.from(probe.style)) {
    if (!ALLOWED_STYLE_PROPERTIES.has(property)) continue;
    const value = probe.style.getPropertyValue(property).trim();
    if (!value || UNSAFE_CSS_VALUE_RE.test(value)) continue;
    if (property === "font-size" && !isSafeFontSize(value)) continue;
    if (property === "line-height" && !SAFE_LINE_HEIGHT_RE.test(value)) {
      continue;
    }
    if (
      property === "letter-spacing" &&
      !SAFE_LETTER_SPACING_RE.test(value)
    ) {
      continue;
    }
    if (
      (property === "padding" ||
        property === "padding-top" ||
        property === "padding-right" ||
        property === "padding-bottom" ||
        property === "padding-left" ||
        property === "border-radius" ||
        property === "border-top-left-radius" ||
        property === "border-top-right-radius" ||
        property === "border-bottom-right-radius" ||
        property === "border-bottom-left-radius") &&
      !isSafeBoxValue(value, 24)
    ) {
      continue;
    }
    if (property === "width") {
      if (!allowBarWidth || !SAFE_BAR_WIDTH_RE.test(value)) continue;
    }
    safe.push([property, value]);
  }
  return safe;
}

function safeLinkUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^mailto:[^\s<>"']+$/i.test(value)) return value;
  let candidate = value;
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  try {
    const url = new URL(candidate);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

function safeImageUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  let candidate = value;
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  try {
    const url = new URL(candidate);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

function unwrapElement(element: Element): void {
  const parent = element.parentNode;
  if (!parent) {
    element.remove();
    return;
  }
  while (element.firstChild) {
    parent.insertBefore(element.firstChild, element);
  }
  parent.removeChild(element);
}

/**
 * 기사 본문 HTML에서 허용된 서식 태그만 남기고 위험한 태그/속성/URL을 제거한다.
 * 브라우저 DOM 파서를 사용해 문자열 조작보다 안전하게 정리한다.
 */
export function sanitizeArticleHtml(raw: string): string {
  if (typeof DOMParser === "undefined") return "";
  const parsed = new DOMParser().parseFromString(raw, "text/html");
  const doc = parsed;
  const root = doc.body;
  if (!root) return "";

  const walk = (parent: ParentNode) => {
    const children = Array.from(parent.childNodes);
    for (const child of children) {
      if (child.nodeType === 3) continue; // text node
      if (child.nodeType !== 1) {
        child.parentNode?.removeChild(child);
        continue;
      }
      const element = child as HTMLElement;
      const tag = element.tagName.toLowerCase();

      if (DROP_CONTENT_TAGS.has(tag)) {
        element.remove();
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        walk(element);
        unwrapElement(element);
        continue;
      }

      const href = tag === "a" ? element.getAttribute("href") : null;
      const src = tag === "img" ? element.getAttribute("src") : null;
      const alt = tag === "img" ? element.getAttribute("alt") ?? "" : "";
      const title = element.getAttribute("title");
      const rawClass = element.getAttribute("class") ?? "";
      const safeClasses = rawClass
        .split(/\s+/)
        .filter((className) => SAFE_DIAGRAM_CLASSES.has(className));
      const safeStyles = sanitizeInlineStyle(
        doc,
        element.getAttribute("style") ?? "",
        safeClasses.includes("bar-fill")
      );
      const isInlineHighlight =
        safeClasses.length === 0 &&
        INLINE_HIGHLIGHT_TAGS.has(tag) &&
        safeStyles.some(
          ([property, value]) =>
            (property === "background" || property === "background-color") &&
            isVisibleHighlightBackground(value)
        );
      const normalizedStyles: Array<[string, string]> = isInlineHighlight
        ? [
            ...safeStyles.filter(
              ([property]) =>
                property !== "background" &&
                property !== "background-color" &&
                property !== "color"
            ),
            ["background-color", HIGHLIGHT_BACKGROUND],
            ["color", HIGHLIGHT_TEXT_COLOR],
          ]
        : safeStyles;

      walk(element);

      for (const attribute of Array.from(element.attributes)) {
        element.removeAttribute(attribute.name);
      }
      if (title && title.trim()) {
        element.setAttribute("title", title.trim());
      }
      if (
        safeClasses.length &&
        (tag === "figure" ||
          tag === "figcaption" ||
          tag === "div" ||
          tag === "span")
      ) {
        element.setAttribute("class", Array.from(new Set(safeClasses)).join(" "));
      }
      for (const [property, value] of normalizedStyles) {
        element.style.setProperty(property, value);
      }

      if (tag === "a") {
        const safeHref = safeLinkUrl(href ?? "");
        if (!safeHref) {
          unwrapElement(element);
          continue;
        }
        element.setAttribute("href", safeHref);
        element.setAttribute("target", "_blank");
        element.setAttribute("rel", "noopener noreferrer");
      } else if (tag === "img") {
        const safeSrc = safeImageUrl(src ?? "");
        if (!safeSrc) {
          element.remove();
          continue;
        }
        element.setAttribute("src", safeSrc);
        element.setAttribute("alt", alt);
        element.setAttribute("loading", "lazy");
        element.setAttribute("decoding", "async");
        element.setAttribute("referrerpolicy", "no-referrer");
      }
    }
  };

  walk(root);
  // 표도 다른 도식화처럼 카드 안에 제목·라벨과 함께 표시한다.
  Array.from(root.querySelectorAll("table")).forEach((table) => {
    if (table.closest(".news-table")) return;
    const parent = table.parentNode;
    if (!parent) return;
    const figure = doc.createElement("figure");
    figure.className = "news-table";
    const caption = table.caption;
    if (caption) {
      const title = doc.createElement("figcaption");
      title.className = "diagram-title";
      while (caption.firstChild) {
        title.appendChild(caption.firstChild);
      }
      caption.remove();
      if (title.textContent?.trim()) {
        figure.appendChild(title);
      } else {
        title.remove();
      }
    }
    parent.insertBefore(figure, table);
    figure.appendChild(table);
  });
  return root.innerHTML;
}
