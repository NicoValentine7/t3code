/**
 * T3 Zen: pulls the opening of an assistant message and the real evidence it links to, without
 * rewriting anything. The lead is a verbatim slice of the message, and every chip points at a link
 * the message itself contains, so the full text is always one click away and never replaced.
 */

export interface ZenDigestFileLink {
  /** File name shown on the chip (the last path segment, line suffix dropped). */
  readonly label: string;
  /** The link target exactly as the message wrote it. */
  readonly href: string;
}

export interface ZenDigestImage {
  readonly alt: string;
  readonly src: string;
}

export interface ZenDigest {
  /** A verbatim prefix of the message: the first heading and paragraph, or its first lines. */
  readonly lead: string;
  /** True when the lead leaves part of the message out. */
  readonly truncated: boolean;
  readonly files: ReadonlyArray<ZenDigestFileLink>;
  readonly images: ReadonlyArray<ZenDigestImage>;
}

const LEAD_MAX_LINES = 3;
const FENCE_PATTERN = /^\s*(```|~~~)/;
const HEADING_PATTERN = /^\s{0,3}#{1,6}\s/;
const IMAGE_PATTERN = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const LINK_PATTERN = /(^|[^!])\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const INLINE_CODE_PATH_PATTERN = /`((?:\/|~\/|file:\/\/)[^`\s]+)`/g;

function unwrapAngle(href: string): string {
  return href.startsWith("<") && href.endsWith(">") ? href.slice(1, -1) : href;
}

/** Absolute paths, home paths and file:// URLs; web links and anchors are not files. */
export function isFileHref(href: string): boolean {
  if (href.startsWith("file://")) return true;
  if (href.startsWith("~/")) return true;
  if (/^[A-Za-z]:[\\/]/.test(href)) return true;
  return href.startsWith("/") && !href.startsWith("//");
}

export function fileLabelForHref(href: string): string {
  let path = href.replace(/^file:\/\//, "");
  path = path.split(/[?#]/)[0] ?? path;
  // `/a/b.ts:42` and `/a/b.ts:42:7` point at a line; the chip names the file.
  path = path.replace(/(?::\d+){1,2}$/, "");
  const segments = path.split(/[\\/]/).filter((segment) => segment.length > 0);
  const last = segments.at(-1) ?? path;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** Splits into blank-line separated blocks, keeping fenced code blocks whole. */
function splitBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (FENCE_PATTERN.test(line)) inFence = !inFence;
    if (!inFence && line.trim().length === 0) {
      if (current.length > 0) blocks.push(current.join("\n"));
      current = [];
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current.join("\n"));
  return blocks;
}

function isFenceBlock(block: string): boolean {
  return FENCE_PATTERN.test(block.split("\n")[0] ?? "");
}

function firstLines(block: string, count: number): string {
  return block.split("\n").slice(0, count).join("\n");
}

function extractLead(text: string): string {
  const blocks = splitBlocks(text);
  const first = blocks.findIndex((block) => !isFenceBlock(block));
  if (first === -1) return "";
  const block = blocks[first] ?? "";
  if (HEADING_PATTERN.test(block) && block.split("\n").length === 1) {
    const next = blocks[first + 1];
    if (next !== undefined && !isFenceBlock(next) && !HEADING_PATTERN.test(next)) {
      return `${block}\n\n${firstLines(next, LEAD_MAX_LINES)}`;
    }
    return block;
  }
  return firstLines(block, LEAD_MAX_LINES);
}

function stripFences(text: string): string {
  const kept: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (FENCE_PATTERN.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) kept.push(line);
  }
  return kept.join("\n");
}

export function extractZenDigest(text: string): ZenDigest {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  const lead = extractLead(normalized);
  const prose = stripFences(normalized);

  const files: ZenDigestFileLink[] = [];
  const seenFiles = new Set<string>();
  const addFile = (rawHref: string) => {
    const href = unwrapAngle(rawHref.trim());
    if (!isFileHref(href) || seenFiles.has(href)) return;
    seenFiles.add(href);
    files.push({ label: fileLabelForHref(href), href });
  };
  for (const match of prose.matchAll(LINK_PATTERN)) addFile(match[3] ?? "");
  for (const match of prose.matchAll(INLINE_CODE_PATH_PATTERN)) addFile(match[1] ?? "");

  const images: ZenDigestImage[] = [];
  const seenImages = new Set<string>();
  for (const match of prose.matchAll(IMAGE_PATTERN)) {
    const src = unwrapAngle((match[2] ?? "").trim());
    if (src.length === 0 || seenImages.has(src)) continue;
    seenImages.add(src);
    images.push({ alt: match[1] ?? "", src });
  }

  return {
    lead,
    truncated: lead.trim() !== normalized,
    files,
    images,
  };
}

/** Markdown that renders each file as the same chip the full message shows. */
export function zenFileLinksMarkdown(files: ReadonlyArray<ZenDigestFileLink>): string {
  return files
    .map((file) => {
      const label = file.label.replace(/[[\]]/g, "");
      const href = /[\s()]/.test(file.href) ? `<${file.href}>` : file.href;
      return `[${label}](${href})`;
    })
    .join(" ");
}
