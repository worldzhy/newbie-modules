import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fetchJson, fetchText, SourceHttpError } from "./knowledge/adapters/http.util";
import { parseRssItems } from "./knowledge/adapters/rss.util";

/**
 * Collection-boundary contract for the knowledge adapters (ADR-092).
 *
 * The daily intel job fetches external feeds inside the API process, so the
 * boundary must be bounded in both dimensions: bytes read from an upstream
 * body, and time spent scanning it. Before this contract, `fetchText`/
 * `fetchJson` buffered whatever the upstream sent, and the RSS item regex
 * backtracked quadratically on unclosed `<item>` openings (400 KB of them =
 * ~7 s of blocked event loop), so a single misbehaving feed could hang the
 * whole process.
 */

const MIB = 1024 * 1024;

interface StreamStats {
  pulled: number;
  cancelled: boolean;
}

/** A body that keeps yielding identical chunks until the reader stops. */
function byteStream(chunkSize: number, chunks: number): { stream: ReadableStream<Uint8Array>; stats: StreamStats } {
  const stats: StreamStats = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stats.pulled >= chunks) {
        controller.close();
        return;
      }
      stats.pulled += 1;
      controller.enqueue(new Uint8Array(chunkSize));
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  return { stream, stats };
}

async function withResponse<T>(response: () => Response, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => response()) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

describe("knowledge fetch ceiling", () => {
  it("returns a small text body verbatim", async () => {
    const text = await withResponse(
      () => new Response("<rss></rss>"),
      () => fetchText("feed", "https://example.test/"),
    );
    assert.equal(text, "<rss></rss>");
  });

  it("returns a small JSON body parsed", async () => {
    const payload = await withResponse(
      () => new Response('{"count":1}'),
      () => fetchJson<{ count: number }>("feed", "https://example.test/"),
    );
    assert.deepEqual(payload, { count: 1 });
  });

  it("stops reading a text body once it passes the ceiling", async () => {
    const { stream, stats } = byteStream(1 * MIB, 32);
    await withResponse(
      () => new Response(stream),
      () =>
        assert.rejects(fetchText("feed", "https://example.test/"), (error: unknown) => {
          assert.ok(error instanceof SourceHttpError, "expected a SourceHttpError");
          assert.match(error.message, /exceeded/);
          return true;
        }),
    );
    assert.ok(stats.pulled < 32, `read ${stats.pulled} of 32 MiB chunks; the ceiling must stop the read`);
    assert.ok(stats.cancelled, "the abandoned body must be cancelled so the socket is released");
  });

  it("applies the same ceiling to a JSON body", async () => {
    const { stream, stats } = byteStream(1 * MIB, 32);
    await withResponse(
      () => new Response(stream),
      () =>
        assert.rejects(fetchJson("feed", "https://example.test/"), (error: unknown) => {
          assert.ok(error instanceof SourceHttpError, "expected a SourceHttpError");
          assert.match(error.message, /exceeded/);
          return true;
        }),
    );
    assert.ok(stats.pulled < 32, `read ${stats.pulled} of 32 MiB chunks; the ceiling must stop the read`);
  });
});

describe("parseRssItems", () => {
  const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Channel title stays out of items</title>
<link>https://example.test/</link>
<item>
  <title><![CDATA[2026-001-aws: Critical flaw]]></title>
  <link>https://example.test/rss/2026-001-aws/</link>
  <guid isPermaLink="false">aws-2026-001</guid>
  <description><![CDATA[<p>Details &amp; impact</p>]]></description>
  <pubDate>Mon, 01 Dec 2026 00:00:00 +0000</pubDate>
</item>
<item>
  <TITLE>Second item</TITLE>
  <link>https://example.test/2</link>
  <guid>2</guid>
  <description>plain text</description>
  <pubDate>Tue, 02 Dec 2026 00:00:00 +0000</pubDate>
</item>
</channel></rss>`;

  it("reads every field of a well-formed feed, including CDATA and attributes", () => {
    assert.deepEqual(parseRssItems(FEED), [
      {
        title: "2026-001-aws: Critical flaw",
        link: "https://example.test/rss/2026-001-aws/",
        guid: "aws-2026-001",
        description: "<p>Details &amp; impact</p>",
        pubDate: "Mon, 01 Dec 2026 00:00:00 +0000",
      },
      {
        title: "Second item",
        link: "https://example.test/2",
        guid: "2",
        description: "plain text",
        pubDate: "Tue, 02 Dec 2026 00:00:00 +0000",
      },
    ]);
  });

  it("keeps the complete items before an unclosed one", () => {
    const items = parseRssItems("<item><title>a</title><link>https://a</link></item><item><title>b</title>");
    assert.deepEqual(items, [{ title: "a", link: "https://a", guid: "", description: "", pubDate: "" }]);
  });

  it("scans an unclosed-item flood in linear time", () => {
    const flood = "<item>".repeat((400 * 1024) / 6);
    const startedAt = Date.now();
    const items = parseRssItems(flood);
    const elapsedMs = Date.now() - startedAt;
    assert.deepEqual(items, []);
    assert.ok(elapsedMs < 1000, `400 KB of unclosed <item> took ${elapsedMs}ms`);
  });
});
