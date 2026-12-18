// HTTP response helpers shared across routes.
//
// Routes return `Response` objects directly (they do not throw HttpError;
// the error middleware handles uncaught exceptions only). These helpers
// exist so handlers can stay one-liners and so behaviorally significant
// response shapes (the `{error}` envelope, R2-cached thumbnails, file
// downloads) live in one place rather than being copy-pasted.

import { zipSync } from "fflate";
import type { ExcalidrawFileBlob, FileBlob, FileKind, FileRow } from "../types";
import { isDbmlBlob, isDrawioBlob, isStaticSiteBlob } from "../types";
import { r2FileKey, r2StaticSiteAssetKey } from "./keys";
import { assertNever } from "./util";

/** Total site bytes we will ZIP for a download. Store-only `zipSync`
 *  costs ~2.4 ms per MiB of incompressible bytes in workerd (measured
 *  4 MB ≈ 9 ms), so 3 MiB leaves headroom under the Free plan's 10 ms
 *  CPU budget for the manifest read and R2 fan-out. */
export const MAX_SITE_ZIP_BYTES = 3 * 1024 * 1024;

/** Max assets a site may have and still be ZIP-downloadable. Every asset
 *  is one R2 read inside the same request; the Free plan allows 50
 *  subrequests per invocation, so the manifest read plus 40 assets leaves
 *  headroom for the rest of the request. Reached through the per-asset
 *  signed site URL, not this ZIP path. */
export const MAX_SITE_ZIP_ASSETS = 40;

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...(init.headers || {}),
    },
  });
}

export function errorResponse(status: number, message: string): Response {
  return jsonResponse({ error: message }, { status });
}

// ─── Thumbnails ───────────────────────────────────────────────────────
// Used by both the owner endpoint (`/api/files/:id/thumb`) and the
// share-token endpoints (`/api/share/:token/thumb`,
// `/api/share/:token/files/:fileId/thumb`).
//
// No `caches.default` here: the responses are `private`, so the Workers
// cache never stored them (and `cache.put` was dead weight). The
// content-addressed URL (`?v=<thumbUpdatedAt>`) is what makes browser
// caching safe.
//
// Thumbnails are SVG rendered from user content, so they are served as a
// document with script disabled (`default-src 'none'`): an SVG opened in
// a new tab can't run anything.
export async function serveThumb(env: { R2: R2Bucket }, key: string): Promise<Response> {
  const obj = await env.R2.get(key);
  if (!obj) return errorResponse(404, "no thumbnail");
  return new Response(obj.body, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
      // Content-addressed URL (`?v=<thumbUpdatedAt>`) ⇒ a given URL
      // never changes content. Safe to mark immutable.
      "cache-control": "private, max-age=31536000, immutable",
      etag: obj.httpEtag,
    },
  });
}

// ─── File blob streaming ─────────────────────────────────────────────
// Streams the R2-stored file blob to the caller with the canonical set
// of `x-file-*` response headers the SPA reads. Used by:
//   * GET /api/files/:id  (owner)
//   * GET /api/files/:id/download  (owner, with download=true)
//   * GET /api/share/:token  (file share)
//   * GET /api/share/:token/download  (file share)
//   * GET /api/share/:token/files/:fileId  (folder share child)
//   * GET /api/share/:token/files/:fileId/download  (folder share child)
//
// `includeFolderId` is owner-only: we don't surface owner-side folder
// IDs to share-token recipients. The same flag gates `x-file-starred-at`
// (unix-ms, or "" when not starred) — stars are the owner's private state.
export async function streamFileResponse(
  env: { R2: R2Bucket },
  row: FileRow,
  opts: { download?: boolean; includeFolderId?: boolean } = {},
): Promise<Response> {
  if (row.kind === "file") {
    // Uploaded files are opaque bytes: this read answers with a small JSON
    // descriptor (plus the canonical `x-file-*` headers) so viewers can
    // discover the kind/mime/size, `/raw` streams the bytes inline and
    // `/download` attaches them.
    if (opts.download) return await streamRawFile(env, row, { download: true });
    return jsonResponse(
      { kind: "file", mime: safeMime(row.mime), sizeBytes: row.size_bytes },
      { headers: fileMetaHeaders(row, opts.includeFolderId) },
    );
  }
  const obj = await env.R2.get(r2FileKey(row.id));
  if (!obj) return errorResponse(404, "file blob missing in R2");
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    ...fileMetaHeaders(row, opts.includeFolderId),
  };
  if (opts.download) {
    if (row.kind === "notes") {
      const parsed = await parseStoredFileBlob(obj);
      if (
        parsed?.kind === "notes" &&
        "format" in parsed &&
        parsed.format === "markdown-v1" &&
        typeof parsed.source === "string"
      ) {
        headers["content-disposition"] = attachmentDisposition(`${row.name}.md`);
        headers["content-type"] = "text/markdown; charset=utf-8";
        return new Response(parsed.source, { headers });
      }
      if (!parsed?.kind || parsed.kind !== "notes" || !("blocks" in parsed)) {
        return errorResponse(500, "invalid Markdown blob");
      }
      // Legacy BlockNote documents remain JSON until the browser has
      // converted and saved them as canonical Markdown.
      headers["content-disposition"] = attachmentDisposition(`${row.name}.notes.json`);
      return new Response(JSON.stringify(parsed), { headers });
    }
    headers["content-disposition"] = attachmentDisposition(
      `${row.name}.${downloadExtensionForKind(row.kind)}`,
    );
    if (row.kind === "excalidraw") {
      // Storage is envelope-free (the editor round-trips
      // `{elements, appState, files}`), but a `.excalidraw` file must
      // carry the export envelope: Excalidraw's `isValidExcalidrawData`
      // requires `type === "excalidraw"` or the import fails.
      const parsed = (await parseStoredFileBlob(obj)) as ExcalidrawFileBlob | null;
      if (!parsed || !Array.isArray(parsed.elements)) {
        return errorResponse(500, "invalid excalidraw blob");
      }
      return new Response(
        JSON.stringify({
          type: "excalidraw",
          version: 2,
          source: "inkwell",
          elements: parsed.elements,
          appState: parsed.appState ?? {},
          files: parsed.files ?? {},
        }),
        { headers },
      );
    }
    if (row.kind === "drawio") {
      const parsed = await parseStoredFileBlob(obj);
      if (!parsed || !isDrawioBlob(parsed)) return errorResponse(500, "invalid draw.io blob");
      headers["content-type"] = "application/xml; charset=utf-8";
      return new Response(parsed.xml, { headers });
    }
    if (row.kind === "dbml") {
      const parsed = await parseStoredFileBlob(obj);
      if (!parsed || !isDbmlBlob(parsed)) return errorResponse(500, "invalid DBML blob");
      headers["content-type"] = "text/plain; charset=utf-8";
      return new Response(parsed.source, { headers });
    }
    if (row.kind === "static-site") {
      // Re-package the site's R2 assets into a single ZIP. The
      // manifest lists every asset path, so we fan-out R2 reads and
      // feed the result to fflate. Store-only (`level: 0`) on purpose:
      // deflating 4 MB of incompressible bytes measured ~61 ms CPU in
      // workerd versus ~9 ms store-only, and the Free plan budget is
      // 10 ms per request. `MAX_SITE_ZIP_BYTES` keeps the rest of the
      // request (manifest read, R2 fan-out, copies) inside that budget;
      // bigger sites stay reachable through their per-asset URLs.
      const manifest = await parseStoredFileBlob(obj);
      if (!manifest || !isStaticSiteBlob(manifest)) {
        return errorResponse(500, "invalid static-site manifest");
      }
      const totalBytes = manifest.assets.reduce((sum, a) => sum + a.size, 0);
      if (totalBytes > MAX_SITE_ZIP_BYTES) {
        return errorResponse(
          413,
          `site is too large to ZIP (max ${MAX_SITE_ZIP_BYTES} bytes); open the site URL to download assets individually`,
        );
      }
      if (manifest.assets.length > MAX_SITE_ZIP_ASSETS) {
        return errorResponse(
          413,
          `site has too many files to ZIP (max ${MAX_SITE_ZIP_ASSETS}); open the site URL to download assets individually`,
        );
      }
      const entries: Record<string, Uint8Array> = {};
      for (const a of manifest.assets) {
        const assetObj = await env.R2.get(r2StaticSiteAssetKey(row.id, a.path));
        if (!assetObj) {
          return errorResponse(500, `missing asset "${a.path}" in R2`);
        }
        entries[a.path] = new Uint8Array(await assetObj.arrayBuffer());
      }
      const zip = zipSync(entries, { level: 0 });
      headers["content-type"] = "application/zip";
      return new Response(zip, { headers });
    }
  }
  return new Response(obj.body, { headers });
}

/** Canonical `x-file-*` metadata headers shared by every file read.
 *  `includeFolderId` is owner-only: share recipients must not learn the
 *  owner's folder ids or star state. */
function fileMetaHeaders(row: FileRow, includeFolderId?: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    etag: `"${row.version}"`,
    "x-file-id": row.id,
    "x-file-name": encodeURIComponent(row.name),
    "x-file-kind": row.kind,
    "x-file-version": String(row.version),
    "x-file-updated-at": String(row.updated_at),
    "x-file-has-thumb": row.has_thumb ? "1" : "0",
    "x-file-mime": safeMime(row.mime),
    "x-file-size": String(row.size_bytes),
    "cache-control": "no-store",
  };
  if (includeFolderId) {
    headers["x-file-folder-id"] = row.folder_id ?? "";
    headers["x-file-starred-at"] = row.starred_at === null ? "" : String(row.starred_at);
  }
  return headers;
}

/** `Content-Disposition` for a download. The ASCII `filename` stays as
 *  the sanitized fallback; `filename*` (RFC 5987) carries the real name,
 *  so non-ASCII titles survive in modern browsers. */
function attachmentDisposition(filename: string): string {
  // The plain `filename` stays ASCII-only: header values are latin-1-ish
  // in old clients, so non-ASCII characters become "_" there and the real
  // name rides in `filename*`.
  const ascii = safeFilename(filename).replace(/[^\x20-\x7E]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function safeFilename(name: string): string {
  // Strip path-unsafe characters; keep it ASCII-friendly. Stripping the ASCII
  // control range \x00-\x1F is the explicit intent of this filter.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: see comment above
  const base = name.replace(/[\\/:*?"<>|\x00-\x1F]/g, "_").trim() || "file";
  return base.slice(0, 80);
}

function downloadExtensionForKind(kind: FileKind): "excalidraw" | "drawio" | "dbml" | "zip" {
  switch (kind) {
    case "drawio":
      return "drawio";
    case "excalidraw":
      return "excalidraw";
    case "dbml":
      return "dbml";
    case "notes":
      // Notes downloads are handled above because the extension depends
      // on whether the stored blob is canonical Markdown or legacy JSON.
      throw new Error("notes extension requires blob inspection");
    case "static-site":
      // Re-packaged ZIP — see `streamFileResponse` for the build.
      return "zip";
    case "file":
      throw new Error("raw files are served via streamRawFile");
    default:
      return assertNever(kind);
  }
}

/** A syntactically valid single `bytes=` range, or null to serve the whole
 *  object (no header, multi-range, or junk). R2 validates and clamps the
 *  range itself; this only decides whether asking for one is sensible. */
function singleByteRange(request: Request | undefined): string | null {
  const raw = request?.headers.get("range");
  if (!raw) return null;
  const value = raw.trim();
  const m = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  return value;
}

export async function streamRawFile(
  env: { R2: R2Bucket },
  row: FileRow,
  opts: { request?: Request; download?: boolean } = {},
): Promise<Response> {
  const key = r2FileKey(row.id);
  const mime = safeMime(row.mime);
  const headers: Record<string, string> = {
    "content-type": mime,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    etag: `"${row.version}"`,
    // Uploaded files can be large (100 MB); media/PDF viewers need seeking.
    "accept-ranges": "bytes",
  };
  if (isActiveMime(mime)) {
    headers["content-security-policy"] = "sandbox";
  }
  if (opts.download) {
    // `row.name` already carries the user's extension; no suffix is added.
    headers["content-disposition"] = attachmentDisposition(row.name);
  }

  const range = singleByteRange(opts.request);
  if (range === null) {
    const obj = await env.R2.get(key);
    if (!obj) return errorResponse(404, "file blob missing in R2");
    return new Response(obj.body, { headers });
  }

  let obj: R2ObjectBody | null;
  try {
    obj = await env.R2.get(key, { range: new Headers({ range }) });
  } catch {
    // R2 throws for a range it cannot satisfy; report 416 with the size.
    const head = await env.R2.head(key).catch(() => null);
    if (!head) return errorResponse(404, "file blob missing in R2");
    headers["content-range"] = `bytes */${head.size}`;
    headers["content-length"] = "0";
    return new Response(null, { status: 416, headers });
  }
  if (!obj) return errorResponse(404, "file blob missing in R2");

  const part = obj.range;
  if (
    part &&
    "offset" in part &&
    typeof part.offset === "number" &&
    "length" in part &&
    typeof part.length === "number" &&
    part.length > 0
  ) {
    headers["content-range"] = `bytes ${part.offset}-${part.offset + part.length - 1}/${obj.size}`;
    headers["content-length"] = String(part.length);
    return new Response(obj.body, { status: 206, headers });
  }
  // R2 ignored the header (multi-range, empty object): serve the whole body.
  return new Response(obj.body, { headers });
}

export async function parseStoredFileBlob(obj: R2ObjectBody): Promise<FileBlob | null> {
  try {
    return JSON.parse(await obj.text()) as FileBlob;
  } catch {
    return null;
  }
}

// ─── Mime helpers (uploaded files) ──────────────────────────────────
/** Normalize an untrusted Content-Type into a safe, parameter-free
 *  `type/subtype`. Returns `application/octet-stream` for anything
 *  malformed or unrecognized. */
export function safeMime(input: string | null | undefined): string {
  if (!input) return "application/octet-stream";
  const raw = input.split(";")[0].trim().toLowerCase();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(raw)) {
    return "application/octet-stream";
  }
  return raw;
}

/** Whether a mime can execute in a browser (HTML/SVG/XML). Used to
 *  decide whether to sandbox the response. */
export function isActiveMime(mime: string): boolean {
  const m = mime.toLowerCase();
  return (
    m === "text/html" ||
    m === "image/svg+xml" ||
    m === "application/xhtml+xml" ||
    m === "text/xml" ||
    m === "application/xml"
  );
}
