import { PDFDocument } from "pdf-lib";

export const MAX_LABEL_BYTES = 5 * 1024 * 1024;
export const MAX_LABELS_PER_FILE = 100;
const FETCH_TIMEOUT_MS = 10_000;

export type LabelFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export type MergeLabelsResult =
  | {
      ok: true;
      pdf: Uint8Array;
      merged: number;
      skipped: Array<{ index: number; reason: string }>;
    }
  | { ok: false; status: 404 | 422; error: string; skipped: Array<{ index: number; reason: string }> };

function ipv4Parts(host: string): number[] | null {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = match.slice(1).map((part) => Number(part));
  if (parts.some((part) => part > 255)) return null;
  return parts;
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0") {
    return true;
  }
  if (host === "::1" || host === "[::1]") return true;
  const v4 = ipv4Parts(host);
  if (v4) {
    const [a, b] = v4;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return true; // any IP-address host
  }
  if (host.includes(":")) return true; // IPv6 literal
  return false;
}

export function assertSafeLabelUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "https_only" };
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    return { ok: false, reason: "blocked_host" };
  }
  return { ok: true, url };
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > maxBytes) {
      throw new Error("oversize");
    }
  }
  const buf = new Uint8Array(await response.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new Error("oversize");
  return buf;
}

export async function fetchLabelPdf(
  rawUrl: string,
  fetchImpl: LabelFetch = fetch,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: string }> {
  const safe = assertSafeLabelUrl(rawUrl);
  if (!safe.ok) return safe;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const first = await fetchImpl(safe.url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
    let response = first;
    if (first.status >= 300 && first.status < 400) {
      const location = first.headers.get("location");
      if (!location) return { ok: false, reason: "redirect" };
      const next = new URL(location, safe.url);
      if (next.host !== safe.url.host) {
        return { ok: false, reason: "redirect_host" };
      }
      const nextSafe = assertSafeLabelUrl(next.toString());
      if (!nextSafe.ok) return nextSafe;
      response = await fetchImpl(nextSafe.url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        return { ok: false, reason: "redirect" };
      }
    }
    if (!response.ok) return { ok: false, reason: "fetch_failed" };
    const contentType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== "application/pdf") {
      return { ok: false, reason: "not_pdf" };
    }
    try {
      const bytes = await readLimited(response, MAX_LABEL_BYTES);
      return { ok: true, bytes };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "fetch_failed";
      return { ok: false, reason };
    }
  } catch {
    return { ok: false, reason: "fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}

export async function mergeLabelPdfs(
  labelUrls: Array<string | null | undefined>,
  fetchImpl: LabelFetch = fetch,
): Promise<MergeLabelsResult> {
  const skipped: Array<{ index: number; reason: string }> = [];
  const pages: Uint8Array[] = [];
  const limited = labelUrls.slice(0, MAX_LABELS_PER_FILE);
  if (labelUrls.length > MAX_LABELS_PER_FILE) {
    for (let i = MAX_LABELS_PER_FILE; i < labelUrls.length; i += 1) {
      skipped.push({ index: i, reason: "too_many" });
    }
  }

  for (let index = 0; index < limited.length; index += 1) {
    const url = limited[index]?.trim() ?? "";
    if (!url) {
      skipped.push({ index, reason: "missing_label" });
      continue;
    }
    const fetched = await fetchLabelPdf(url, fetchImpl);
    if (!fetched.ok) {
      skipped.push({ index, reason: fetched.reason });
      continue;
    }
    pages.push(fetched.bytes);
  }

  if (pages.length === 0) {
    return {
      ok: false,
      status: 422,
      error: "No labels could be merged.",
      skipped,
    };
  }

  const merged = await PDFDocument.create();
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const bytes = pages[pageIndex]!;
    try {
      const src = await PDFDocument.load(bytes);
      const copied = await merged.copyPages(src, src.getPageIndices());
      for (const page of copied) merged.addPage(page);
    } catch {
      skipped.push({ index: pageIndex, reason: "invalid_pdf" });
    }
  }
  if (merged.getPageCount() === 0) {
    return {
      ok: false,
      status: 422,
      error: "No labels could be merged.",
      skipped,
    };
  }
  return {
    ok: true,
    pdf: await merged.save(),
    merged: merged.getPageCount(),
    skipped,
  };
}
