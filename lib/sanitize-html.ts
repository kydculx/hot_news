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
      const element = child as Element;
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

      walk(element);

      for (const attribute of Array.from(element.attributes)) {
        element.removeAttribute(attribute.name);
      }
      if (title && title.trim()) {
        element.setAttribute("title", title.trim());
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
  return root.innerHTML;
}
