import { marked } from "marked";
import { convertFileSrc } from "@tauri-apps/api/core";

// marked のカスタムレンダラーを定義する
const renderer = new marked.Renderer();
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const SAFE_RESOURCE_PROTOCOLS = new Set([
  "http:",
  "https:",
  "data:",
  "asset:",
  "tauri:",
  "tauri-src:",
  "file:",
]);

const escapeHtmlAttribute = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const isSafeUrl = (value: string, safeProtocols: Set<string>) => {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith("#")) {
    return true;
  }
  if (/^(asset|file|tauri|tauri-src):/i.test(trimmed)) {
    return safeProtocols.has(`${trimmed.split(":", 1)[0].toLowerCase()}:`);
  }
  try {
    const base =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "https://launcherg.local/";
    return safeProtocols.has(new URL(trimmed, base).protocol);
  } catch {
    return false;
  }
};

// HTML のみを許可し、SVG/MathML と未知の要素・属性は既定で拒否する。
const SAFE_TAGS = new Set([
  "a", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "blockquote", "pre", "code", "strong", "em", "del",
  "table", "thead", "tbody", "tr", "th", "td", "img", "div", "span",
  "b", "i", "s", "sup", "sub",
]);
const SAFE_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(["href"]),
  img: new Set(["src", "alt", "width", "height"]),
  ol: new Set(["start"]),
  li: new Set(["value"]),
  th: new Set(["align"]),
  td: new Set(["align"]),
};
const SAFE_COMMON_ATTRIBUTES = new Set(["id", "class", "title"]);

const sanitizeHtml = (html: string): string => {
  if (typeof DOMParser === "undefined") {
    // DOM の検証ができない環境でも未検証HTMLを返さない。
    return escapeHtmlAttribute(html);
  }

  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.body.querySelectorAll("*").forEach((element) => {
    const tag = element.localName;
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || !SAFE_TAGS.has(tag)) {
      element.remove();
      return;
    }
    for (const attr of Array.from(element.attributes)) {
      const attrName = attr.name.toLowerCase();
      if (attr.namespaceURI !== null ||
          (!SAFE_COMMON_ATTRIBUTES.has(attrName) && !SAFE_ATTRIBUTES[tag]?.has(attrName))) {
        element.removeAttribute(attr.name);
        continue;
      }
      if (attrName === "href" && !isSafeUrl(attr.value, SAFE_LINK_PROTOCOLS)) {
        element.removeAttribute(attr.name);
      }
      if (attrName === "src" &&
          (!isSafeUrl(attr.value, SAFE_RESOURCE_PROTOCOLS) ||
           (/^data:/i.test(attr.value.trim()) &&
            !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(attr.value.trim())))) {
        element.removeAttribute(attr.name);
      }
    }
  });

  return doc.body.innerHTML;
};

renderer.image = (href, title, text) => {
  let src = href || "";
  // Webの画像URLやdataスキーム画像はそのままにする
  const isWebUrl = src.startsWith("http://") || src.startsWith("https://") || src.startsWith("data:");
  if (src && !isWebUrl) {
    try {
      src = convertFileSrc(src);
    } catch (e) {
      console.error("convertFileSrc failed for path: " + src, e);
    }
  }
  return `<img src="${escapeHtmlAttribute(src)}" alt="${escapeHtmlAttribute(text || "")}" title="${escapeHtmlAttribute(title || "")}" class="max-w-full h-auto rounded-lg shadow-sm" />`;
};

marked.use({ renderer });

export function parseMarkdown(md: string): string {
  if (!md) return "";
  return sanitizeHtml(marked.parse(md) as string);
}
