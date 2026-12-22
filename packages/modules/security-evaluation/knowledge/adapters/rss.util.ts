/**
 * Minimal RSS 2.0 parser shared by RSS-based source adapters.
 *
 * We avoid adding an XML parser dependency because the feeds we consume
 * (AWS bulletins, GitHub security blog, FreeBuf) all follow stable RSS 2.0
 * structure. The scanner below walks a document once, forward only: a regex
 * that lazily searched for `</item>` restarted at every unclosed `<item>`
 * opening and rescanned to the end of the document, so one malformed feed
 * could block the event loop quadratically (400 KB of openings = ~7 s, see
 * ADR-092).
 *
 * The scanner keeps the regex parser's semantics on purpose: element names
 * inside an item match case-insensitively, the `<item>` element itself matches
 * exactly, the first occurrence of a field wins, and an unclosed item ends the
 * list instead of swallowing the document.
 */

import {
  SECURITY_EVALUATION_KNOWLEDGE_SEVERITY,
  SecurityEvaluationKnowledgeSeverity,
} from "../security-evaluation-knowledge.constants";

export interface RssItem {
  title: string;
  link: string;
  guid: string;
  description: string;
  pubDate: string;
}

/** Item fields we surface, lowercased. Any other element is ignored. */
const ITEM_FIELDS = new Set(["title", "link", "guid", "description", "pubdate"]);

/** Non-element constructs to skip: comments, CDATA sections, declarations. */
const NON_ELEMENTS = [
  { open: "<!--", close: "-->" },
  { open: "<![CDATA[", close: "]]>" },
  { open: "<?", close: "?>" },
  { open: "<!", close: ">" },
];

interface TagScan {
  /** Element name as written in the document. */
  rawName: string;
  /** Lowercased element name, used for the case-insensitive field lookups. */
  name: string;
  closing: boolean;
  selfClosing: boolean;
  /** Index of the opening `<`. */
  start: number;
  /** Index just past the `>` that closes this tag. */
  contentStart: number;
}

/**
 * Parse an RSS 2.0 feed into a list of items.
 */
export function parseRssItems(xml: string): RssItem[] {
  const items: RssItem[] = [];
  let cursor = 0;
  for (;;) {
    const open = findTag(xml, cursor, (tag) => tag.rawName === "item" && !tag.closing);
    if (!open) return items;
    if (open.selfClosing) {
      cursor = open.contentStart;
      continue;
    }
    const close = findTag(xml, open.contentStart, (tag) => tag.rawName === "item" && tag.closing);
    if (!close) return items;
    items.push(readItem(xml.slice(open.contentStart, close.start)));
    cursor = close.contentStart;
  }
}

function readItem(block: string): RssItem {
  const values: Record<string, string> = {};
  let cursor = 0;
  for (;;) {
    const open = findTag(block, cursor, (tag) => !tag.closing && ITEM_FIELDS.has(tag.name));
    if (!open) break;
    cursor = open.contentStart;
    if (open.selfClosing || open.name in values) continue;
    const close = findTag(block, open.contentStart, (tag) => tag.closing && tag.name === open.name);
    if (!close) break;
    values[open.name] = unwrapCdata(block.slice(open.contentStart, close.start).trim());
    cursor = close.contentStart;
  }
  return {
    title: values.title ?? "",
    link: values.link ?? "",
    guid: values.guid ?? "",
    description: values.description ?? "",
    pubDate: values.pubdate ?? "",
  };
}

/** The first tag at or after `from` that `matches` accepts. */
function findTag(xml: string, from: number, matches: (tag: TagScan) => boolean): TagScan | null {
  let cursor = from;
  for (;;) {
    const tag = nextTag(xml, cursor);
    if (!tag) return null;
    if (matches(tag)) return tag;
    cursor = tag.contentStart;
  }
}

/** Read the next element tag; comments, CDATA and declarations are skipped. */
function nextTag(xml: string, from: number): TagScan | null {
  let cursor = from;
  for (;;) {
    const start = xml.indexOf("<", cursor);
    if (start === -1) return null;
    // A bare `<` in text ("a < b") is not a tag: only a name start or a
    // construct marker opens one.
    if (!/[A-Za-z_:/!?]/.test(xml.charAt(start + 1))) {
      cursor = start + 1;
      continue;
    }
    const skipped = skipNonElement(xml, start);
    if (skipped === -1) return null;
    if (skipped > start) {
      cursor = skipped;
      continue;
    }
    const end = xml.indexOf(">", start + 1);
    if (end === -1) return null;
    const raw = xml.slice(start + 1, end).trim();
    const closing = raw.startsWith("/");
    const body = (closing ? raw.slice(1) : raw).trim();
    const nameEnd = body.search(/[\s/]/);
    const rawName = nameEnd === -1 ? body : body.slice(0, nameEnd);
    return {
      rawName,
      name: rawName.toLowerCase(),
      closing,
      selfClosing: !closing && body.endsWith("/"),
      start,
      contentStart: end + 1,
    };
  }
}

/** Index just past a non-element construct starting at `<`, `start` for an element, `-1` when unterminated. */
function skipNonElement(xml: string, start: number): number {
  const construct = NON_ELEMENTS.find((entry) => xml.startsWith(entry.open, start));
  if (!construct) return start;
  const end = xml.indexOf(construct.close, start + construct.open.length);
  return end === -1 ? -1 : end + construct.close.length;
}

/**
 * WordPress-style feeds wrap title/description/guid in CDATA; unwrap it so
 * downstream consumers never see the `<![CDATA[` markers.
 */
function unwrapCdata(value: string): string {
  const match = value.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return match ? match[1].trim() : value;
}

/** Strip HTML tags and decode common entities for plain-text summaries. */
export function stripHtml(html: string): string {
  return unwrapCdata(html.trim())
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Infer a severity for news items, which carry no upstream severity rating,
 * from title keywords. Defaults cover the common English security-news
 * vocabulary; adapters pass `overrides` to tune either tier.
 */
export function inferNewsSeverity(
  title: string,
  overrides?: { high?: string[]; medium?: string[] },
): SecurityEvaluationKnowledgeSeverity {
  const high = overrides?.high ?? ["critical", "cve", "zero-day"];
  const medium = overrides?.medium ?? ["vulnerability", "exploit", "ransomware"];
  const lower = title.toLowerCase();
  if (high.some((keyword) => lower.includes(keyword))) return SECURITY_EVALUATION_KNOWLEDGE_SEVERITY.HIGH;
  if (medium.some((keyword) => lower.includes(keyword))) return SECURITY_EVALUATION_KNOWLEDGE_SEVERITY.MEDIUM;
  return SECURITY_EVALUATION_KNOWLEDGE_SEVERITY.INFO;
}
