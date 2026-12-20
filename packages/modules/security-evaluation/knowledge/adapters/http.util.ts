import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";

/**
 * Thin fetch wrapper shared by all source adapters.
 *
 * Centralizes timeout, response-size ceiling, error normalization and JSON
 * parsing so individual adapters stay focused on payload mapping. Uses the
 * platform `fetch` (available in Node 18+) to avoid adding an HTTP client
 * dependency.
 *
 * Bodies are streamed and abandoned as soon as they pass `MAX_RESPONSE_BYTES`.
 * The largest upstream we consume (the CISA KEV catalog) is ~2 MiB, so a body
 * past the ceiling is a runaway or hostile response; buffering it would let
 * one source exhaust the memory of the API process that runs the collection
 * job (ADR-092).
 */

const DEFAULT_TIMEOUT_MS = 15000;

/** Hard ceiling on the bytes read from one upstream response. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

interface SourceRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export class SourceHttpError extends Error {
  constructor(
    public readonly source: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SourceHttpError";
  }
}

/**
 * Fetch one URL and return its body as text, refusing a body larger than
 * `MAX_RESPONSE_BYTES`. `fetchJson` builds on this, so both share one path.
 */
export async function fetchText(source: string, url: string, options?: SourceRequestOptions): Promise<string> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: options?.method ?? "GET",
      headers: options?.headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new SourceHttpError(source, response.status, `${source} request failed with HTTP ${response.status}.`);
    }
    return await readBody(source, response);
  } catch (error) {
    if (error instanceof SourceHttpError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new SourceHttpError(source, 0, `${source} request timed out after ${timeoutMs}ms.`);
    }
    throw new SourceHttpError(source, 0, `${source} request failed: ${getErrorMessage(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson<T>(source: string, url: string, options?: SourceRequestOptions): Promise<T> {
  const text = await fetchText(source, url, options);
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new SourceHttpError(source, 0, `${source} response is not JSON: ${getErrorMessage(error)}`);
  }
}

/** Read a body chunk by chunk, cancelling the stream once it passes the ceiling. */
async function readBody(source: string, response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    received += value.byteLength;
    if (received > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new SourceHttpError(
        source,
        response.status,
        `${source} response exceeded the ${MAX_RESPONSE_BYTES}-byte limit.`,
      );
    }
    text += decoder.decode(value, { stream: true });
  }
}
