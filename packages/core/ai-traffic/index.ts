// Not `text/plain`: generic HTTP clients (axios sends
// `application/json, text/plain, */*`) list it without wanting Markdown.
const MARKDOWN_MEDIA_TYPES = new Set(["text/markdown", "text/x-markdown"]);
const HTML_MEDIA_TYPES = new Set(["text/html", "text/*", "*/*"]);

/**
 * Whether an `Accept` header ranks Markdown at least as high as HTML.
 * Browsers list `text/html` explicitly and never `text/markdown`, so they
 * keep getting HTML.
 */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept) return false;
  let markdown = 0;
  let html = 0;
  for (const section of accept.split(",")) {
    const [rawType, ...params] = section.split(";");
    const mediaType = rawType?.trim().toLowerCase();
    if (!mediaType) continue;
    let quality = 1;
    for (const param of params) {
      const [key, value] = param.split("=");
      if (key?.trim().toLowerCase() !== "q") continue;
      const parsed = Number.parseFloat(value ?? "");
      if (!Number.isNaN(parsed)) quality = parsed;
    }
    if (quality <= 0) continue;
    if (MARKDOWN_MEDIA_TYPES.has(mediaType)) markdown = Math.max(markdown, quality);
    else if (HTML_MEDIA_TYPES.has(mediaType)) html = Math.max(html, quality);
  }
  return markdown > 0 && markdown >= html;
}
