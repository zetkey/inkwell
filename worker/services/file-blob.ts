// File-blob helpers: seeding new files, validating PUT bodies,
// writing/reading R2.
//
// Pulled out of the old `worker/files.ts` so the route module can stay
// declarative. These functions are pure (modulo R2 + crypto.randomUUID
// inside `newId`) — no Drizzle, no Response.

import * as filesRepo from "../db/repos/files";
import * as sharesRepo from "../db/repos/shares";
import * as tagsRepo from "../db/repos/tags";
import { newId } from "../lib/crypto";
import { bodyDeclaredTooLarge } from "../lib/http";
import { r2FileKey } from "../lib/keys";
import { errorResponse, jsonResponse } from "../lib/responses";
import { assertNever, escapeMarkup, now } from "../lib/util";
import {
  type Env,
  type ExcalidrawFileBlob,
  type FileBlob,
  type FileKind,
  type FileMeta,
  type FileRow,
  isDbmlBlob,
  isDrawioBlob,
  isStaticSiteBlob,
  type NotesFileBlob,
  rowToMeta,
  type StaticSiteFileBlob,
} from "../types";
import { emptyManifest, validateManifest, writeSeedSite } from "./static-site";

/** Blob cap. Kept at 4 MiB because every save/download path parses the
 *  JSON synchronously (`JSON.parse` ≈1 ms/MiB, plus `stringify` on
 *  download), and the Free plan gives 10 ms CPU per request: 4 MiB leaves
 *  room for validation and the R2 round-trip. Static-site *assets* have
 *  their own cap (`static-site.ts#MAX_SITE_ASSET_BYTES`). */
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_THUMB_BYTES = 1 * 1024 * 1024;

/** Cap for a generic uploaded file (`kind: "file"`). Unlike the JSON blob
 *  cap above, these bytes are streamed straight to R2 and never parsed, so
 *  the CPU budget is not the constraint — the platform's 100 MB request
 *  body limit is. Matches the client's `MAX_FILE_UPLOAD_BYTES`. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Per-owner R2 budget for uploaded files, counted from `files.size_bytes`
 *  (Trash included — those blobs stay in R2 until the purge). The upload
 *  route checks it before writing anything, so one account cannot fill the
 *  bucket on its own. Two concurrent uploads can overshoot by one file; a
 *  hard quota would need a D1 reservation. */
export const MAX_USER_STORAGE_BYTES = 1024 * 1024 * 1024;

// ─── Blob construction ──────────────────────────────────────────────
//
// Two-phase seeding:
//   1. `seedManifestForKind(kind, name)` returns the JSON manifest
//      that will be stored at `r2FileKey(id)`. Pure — no R2 writes.
//   2. `writeSeedSite(env, id, name)` (static-site only) writes the
//      seed `index.html` to R2 under `static-sites/<id>/` and then
//      writes the canonical manifest. The other kinds need no extra
//      R2 writes — the manifest IS the seed blob.
//
export function seedManifestForKind(kind: FileKind, name: string): FileBlob {
  switch (kind) {
    case "drawio":
      return { kind: "drawio", xml: emptyDrawioXml(name) };
    case "excalidraw":
      return { elements: [], appState: { name }, files: {} };
    case "notes":
      return { kind: "notes", format: "markdown-v1", source: "" };
    case "dbml":
      return {
        kind: "dbml",
        format: "dbml-diagram-v1",
        tables: [],
        relationships: [],
        enums: [],
        source: "",
      };
    case "static-site":
      // The canonical seed manifest (with one asset entry) is built
      // by `writeSeedSite`; this sentinel keeps the function pure.
      return emptyManifest();
    case "file":
      throw new Error("uploaded files are not seeded");
    default:
      return assertNever(kind);
  }
}

function emptyDrawioXml(name: string): string {
  const safeName = escapeMarkup(name || "Page-1");
  return `<mxfile host="Inkwell" version="1.0"><diagram id="${newId()}" name="${safeName}"><mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;
}

export function isNotesBlob(blob: FileBlob): blob is NotesFileBlob {
  if ((blob as { kind?: unknown }).kind !== "notes") return false;
  const candidate = blob as { format?: unknown; source?: unknown; blocks?: unknown };
  const markdown =
    candidate.format === "markdown-v1" &&
    typeof candidate.source === "string" &&
    candidate.blocks === undefined;
  const legacy =
    candidate.format === undefined &&
    candidate.source === undefined &&
    Array.isArray(candidate.blocks);
  return markdown || legacy;
}

export function validateBlobForKind(kind: FileKind, parsed: FileBlob): string | null {
  switch (kind) {
    case "drawio":
      if (!isDrawioBlob(parsed)) return "draw.io blob must include kind=drawio and xml";
      if (!parsed.xml.trim()) return "draw.io xml required";
      return null;
    case "excalidraw":
      if (!Array.isArray((parsed as ExcalidrawFileBlob).elements))
        return "elements must be an array";
      return null;
    case "notes":
      if (!isNotesBlob(parsed))
        return "Markdown blob must include source text, or a legacy notes blocks array";
      return null;
    case "static-site":
      // Direct manifest PUTs are not supported — `putFileBlob` short-
      // circuits before reaching here. This branch is a defensive
      // fallback for any future code path that calls the validator
      // directly (e.g. round-trip symmetry tests).
      if (!isStaticSiteBlob(parsed)) return "static-site blob shape invalid";
      return validateManifest(parsed as StaticSiteFileBlob);
    case "dbml":
      return isDbmlBlob(parsed) ? null : "DBML blob shape invalid";
    case "file":
      // Uploaded files hold arbitrary binary bytes and have no JSON blob
      // to validate. `putFileBlob` refuses them before this runs, so
      // returning "no error" keeps the validator total over `FileKind`
      // without opening a JSON write path.
      return null;
    default:
      return assertNever(kind);
  }
}

// ─── `.excalidraw` import ───────────────────────────────────────────
//
// An uploaded `.excalidraw` file carries an export envelope
// (`type`/`version`/`source`) that the stored blob does not: the seed
// from `seedManifestForKind` — and every autosave the editor writes —
// is just `{elements, appState, files}`. Normalizing here means the
// imported blob is byte-shape-identical to one the editor would have
// produced, so nothing downstream (download, rename mirroring, share
// rendering) needs an import-specific branch.
//
// Both shapes are accepted, because imports may also carry files from
// third-party exporters (and from older Inkwell downloads, which were
// envelope-free); downloads now hand back a valid export envelope.
//
// Returns the canonical blob, or an error message string (mirroring
// `validateBlobForKind`).
export function normalizeImportedExcalidraw(
  parsed: unknown,
  name: string,
): ExcalidrawFileBlob | string {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "expected a .excalidraw JSON object";
  }
  const raw = parsed as Record<string, unknown>;
  // Tolerant on purpose: third-party and older envelope-free files omit
  // `type`, while downloads now carry it — only a *present conflicting*
  // value is a rejection.
  if (raw.type !== undefined && raw.type !== "excalidraw") {
    return "not an Excalidraw file";
  }
  if (!Array.isArray(raw.elements)) return "elements must be an array";
  // Element *contents* are otherwise deliberately unvalidated — Excalidraw
  // owns that schema and changes it between versions, so the stored blob
  // round-trips whatever the editor wrote (see `validateBlobForKind`).
  // That reasoning holds for the autosave PUT, which only ever receives
  // editor-produced blobs. It does not hold here: this route accepts a
  // file from disk, so the shape is arbitrary. A `null` entry throws
  // inside Excalidraw's render path and leaves the editor a blank page
  // with no error UI, so reject anything that isn't an object. Measured
  // against Excalidraw 0.18.1: `null` crashes; other non-objects (`42`,
  // `"s"`, `true`) render harmlessly but are never valid elements, so
  // they are rejected too rather than silently dropped.
  if (raw.elements.some((el) => typeof el !== "object" || el === null)) {
    return "elements must be objects";
  }

  const appState = raw.appState;
  if (appState !== undefined && (typeof appState !== "object" || appState === null)) {
    return "appState must be an object";
  }
  const files = raw.files;
  if (files !== undefined && (typeof files !== "object" || files === null)) {
    return "files must be an object";
  }

  // `theme` is dropped for the same reason the editor's
  // `pickPersistableAppState` drops it on every save: theme is an
  // app-level preference controlled via Excalidraw's `theme` prop, and
  // persisting it on the blob would let an imported scene fight the
  // app. `name` is overwritten with the D1 row name, which is the
  // canonical scene name (same invariant `mirrorRenameIntoExcalidrawBlob`
  // maintains on rename).
  const { theme: _theme, ...restAppState } = (appState ?? {}) as Record<string, unknown>;
  return {
    elements: raw.elements,
    appState: { ...restAppState, name },
    files: (files ?? {}) as Record<string, unknown>,
  };
}

// ─── R2 writes ──────────────────────────────────────────────────────
export async function writeR2Blob(
  env: Env,
  id: string,
  body: ArrayBuffer | Uint8Array,
): Promise<void> {
  await env.R2.put(r2FileKey(id), body, {
    httpMetadata: { contentType: "application/json" },
  });
}

// ─── Shared PUT pipeline (used by owner + share-token writes) ──────
//
// Owner endpoint and the two share-token write paths (file share write,
// folder-share child write) all run the same body-validate + R2 write +
// version bump + JSON response, so the implementation lives in one
// place. `row` must already be loaded; the caller is responsible for
// authorization (owner check, share-token resolution, etc.).
export async function putFileBlob(env: Env, row: FileRow, req: Request): Promise<Response> {
  // Static-site manifests are server-managed — owners mutate the site
  // through the dedicated /api/files/:id/assets* endpoints, which keep
  // the R2 objects and the manifest in lockstep. Allowing a raw
  // manifest PUT here would let a client desync the two.
  if (row.kind === "static-site") {
    return errorResponse(400, "static-site files are managed via /api/files/:id/assets endpoints");
  }
  // An uploaded file's bytes are opaque binary — a JSON PUT would replace
  // them with JSON. Re-uploading is the only way to change them.
  if (row.kind === "file") {
    return errorResponse(400, "uploaded files are binary; upload a new file to replace it");
  }

  // Autosave writes must name the version they loaded: without
  // `If-Match`, two tabs would silently overwrite each other. 428 (rather
  // than 400/409) tells the client the request is well-formed but needs a
  // precondition. Checked before buffering so a header-less client learns
  // immediately.
  const ifMatch = req.headers.get("if-match");
  if (ifMatch === null) {
    return errorResponse(428, "If-Match required: send the file version you loaded");
  }
  const wanted = Number(ifMatch.replace(/^"|"$/g, ""));
  if (!Number.isInteger(wanted)) return await versionConflict(env, row);

  // Refuse an outsized body from its header before buffering it; the
  // byteLength check below still covers chunked/lying clients.
  if (bodyDeclaredTooLarge(req, MAX_FILE_BYTES)) {
    return errorResponse(413, "file exceeds 4 MiB");
  }

  const buf = await req.arrayBuffer();
  if (buf.byteLength === 0) return errorResponse(400, "empty body");
  if (buf.byteLength > MAX_FILE_BYTES) return errorResponse(413, "file exceeds 4 MiB");

  let parsed: FileBlob;
  try {
    parsed = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return errorResponse(400, "invalid JSON");
  }
  const validationError = validateBlobForKind(row.kind, parsed);
  if (validationError) return errorResponse(400, validationError);

  // The check lives in the same UPDATE that bumps the version (see
  // `claimVersion`) — comparing in memory here would let two concurrent
  // saves both pass and one edit vanish.
  const ts = now();
  // Claim the next version BEFORE writing R2: the loser of a race bails
  // out here with the row untouched, instead of overwriting the winner's
  // blob.
  const nextVersion = await filesRepo.claimVersion(env, row.owner, row.id, {
    expectedVersion: wanted,
    sizeBytes: buf.byteLength,
    updatedAt: ts,
  });
  if (nextVersion === null) return await versionConflict(env, row);

  let writeFailed = false;
  try {
    await writeR2Blob(env, row.id, buf);
  } catch {
    // The put can fail on the response path after R2 committed the object.
    // Confirm before rolling back: if the stored size already matches the
    // body, the write landed and the save is a success.
    const stored = await env.R2.head(r2FileKey(row.id)).catch(() => null);
    writeFailed = stored?.size !== buf.byteLength;
  }
  if (writeFailed) {
    // Roll the claim back so the client can retry with the same
    // `If-Match` instead of a 409 against a write that never happened.
    await filesRepo.releaseVersion(env, row.owner, row.id, {
      expectedVersion: nextVersion,
      sizeBytes: row.size_bytes,
      updatedAt: row.updated_at,
    });
    return errorResponse(500, "blob write failed; stored content was not updated");
  }

  const tags = await tagsRepo.listForEntity(env, "file", row.id);
  const shareMap = await sharesRepo.countActiveByTarget(env, row.owner, "file", [row.id]);
  return jsonResponse({
    id: row.id,
    folderId: row.folder_id ?? null,
    name: row.name,
    kind: row.kind,
    tags,
    version: nextVersion,
    sizeBytes: buf.byteLength,
    mime: row.mime ?? null,
    hasThumb: row.has_thumb,
    thumbUpdatedAt: row.thumb_updated_at,
    activeShareCount: shareMap.get(row.id) ?? 0,
    starredAt: row.starred_at ?? null,
    createdAt: row.created_at,
    updatedAt: ts,
  } satisfies FileMeta);
}

// 409 with the freshest metadata the caller can retry against.
async function versionConflict(env: Env, row: FileRow): Promise<Response> {
  const latest = (await filesRepo.findById(env, row.owner, row.id)) ?? row;
  const tags = await tagsRepo.listForEntity(env, "file", row.id);
  return jsonResponse(
    { error: "version mismatch", current: rowToMeta(latest, tags) },
    { status: 409 },
  );
}

// Create a file: one R2 seed blob plus the D1 row, in that order.
//
// Used by the owner create endpoint, the owner `.excalidraw` import
// endpoint, and the folder-share write endpoint (where the share's
// `owner` is the file's `owner`). `folderId === null` creates at the
// root level.
export async function createFile(
  env: Env,
  owner: string,
  folderId: string | null,
  name: string,
  kind: FileKind = "excalidraw",
  opts: {
    /** Store this blob instead of the empty per-kind seed. The import
     *  route passes the uploaded scene here. */
    seed?: FileBlob;
    /** Applied in the same call so the returned meta carries them. */
    tags?: string[];
  } = {},
): Promise<FileMeta> {
  const id = newId();
  const ts = now();
  const safe = (name || "Untitled").slice(0, 200);

  // Static-site uses a two-phase seed: write the seed asset to R2
  // first, then `writeSeedSite` builds the canonical manifest and
  // writes it to the standard blob key. The other kinds bundle the
  // seed and the manifest into one JSON blob.
  let totalBytes: number;
  if (kind === "static-site") {
    const seeded = await writeSeedSite(env, id, safe);
    totalBytes = seeded.bytes;
  } else {
    const seed = opts.seed ?? seedManifestForKind(kind, safe);
    const seedBytes = new TextEncoder().encode(JSON.stringify(seed));
    await writeR2Blob(env, id, seedBytes);
    totalBytes = seedBytes.byteLength;
  }

  await filesRepo.insert(env, {
    id,
    owner,
    folder_id: folderId,
    name: safe,
    kind,
    mime: null,
    version: 1,
    size_bytes: totalBytes,
    has_thumb: false,
    thumb_updated_at: 0,
    created_at: ts,
    updated_at: ts,
    deleted_at: null,
    trashed_via: null,
    starred_at: null,
  });

  const tags = opts.tags ? await tagsRepo.replaceForEntity(env, owner, "file", id, opts.tags) : [];

  return {
    id,
    folderId,
    name: safe,
    kind,
    tags,
    version: 1,
    sizeBytes: totalBytes,
    mime: null,
    hasThumb: false,
    thumbUpdatedAt: 0,
    activeShareCount: 0,
    starredAt: null,
    createdAt: ts,
    updatedAt: ts,
  };
}

/** Create a generic uploaded file (`kind: "file"`): stream the body to the
 *  standard blob key with the upload's Content-Type, then insert the row.
 *  The body is never parsed, so `MAX_UPLOAD_BYTES` — not the 4 MiB JSON
 *  cap — is the limit. On an insert failure the R2 object is removed again
 *  so a failed upload leaves nothing behind. */
export async function createUploadedFile(
  env: Env,
  owner: string,
  folderId: string | null,
  name: string,
  upload: { body: ReadableStream | ArrayBuffer | null; size: number; mime: string },
): Promise<FileMeta> {
  const id = newId();
  const ts = now();
  const safe = (name || "Untitled").trim().slice(0, 200) || "Untitled";
  await env.R2.put(r2FileKey(id), upload.body ?? new Uint8Array(0), {
    httpMetadata: { contentType: upload.mime },
  });
  const row: FileRow = {
    id,
    owner,
    folder_id: folderId,
    name: safe,
    kind: "file",
    version: 1,
    size_bytes: upload.size,
    mime: upload.mime,
    has_thumb: false,
    thumb_updated_at: 0,
    created_at: ts,
    updated_at: ts,
    deleted_at: null,
    trashed_via: null,
    starred_at: null,
  };
  try {
    await filesRepo.insert(env, row);
  } catch (e) {
    await env.R2.delete(r2FileKey(id)).catch(() => {});
    throw e;
  }
  return rowToMeta(row);
}

/** Blobs bigger than this are not worth parsing on a rename: the mirror is
 *  cosmetic and the parse alone costs more CPU than the rename is worth. */
const MAX_MIRROR_BYTES = 256 * 1024;

// ─── Rename: mirror new name into excalidraw appState ───────────────
//
// On rename, mirror the new name into the blob's `appState.name` so the
// R2-backed blob and the D1 row don't drift. This keeps Excalidraw's
// export-dialog filename and any downloaded `.excalidraw` consistent
// with the dashboard label until the next autosave reconciles them.
//
// Best-effort: a missing or unparseable blob is left alone (the D1 row
// remains canonical). Drawio blobs are intentionally left untouched —
// see the long comment in worker/routes/files.ts.
export async function mirrorRenameIntoExcalidrawBlob(
  env: Env,
  row: FileRow,
  nextName: string,
): Promise<void> {
  if (row.kind !== "excalidraw") return;
  const key = r2FileKey(row.id);
  // Best-effort by contract: this runs after the D1 rename has already
  // committed, so a missing blob, a huge blob (parsing it would burn the
  // request's CPU budget) or a lost precondition must never throw.
  try {
    // The retry re-reads, so the second attempt writes on top of whatever
    // autosave landed between our get and put instead of failing again.
    for (let attempt = 0; attempt < 2; attempt++) {
      const obj = await env.R2.get(key);
      if (!obj || obj.size > MAX_MIRROR_BYTES) return;
      let parsed: FileBlob;
      try {
        parsed = JSON.parse(await obj.text()) as FileBlob;
      } catch {
        return;
      }
      const body = JSON.stringify({
        ...parsed,
        appState: { ...((parsed as ExcalidrawFileBlob).appState ?? {}), name: nextName },
      });
      try {
        await env.R2.put(key, body, {
          httpMetadata: { contentType: "application/json" },
          onlyIf: { etagMatches: obj.httpEtag },
        });
        return;
      } catch {
        // Precondition lost (an autosave rewrote the blob): retry once.
      }
    }
  } catch {
    // R2 hiccup; D1 keeps the canonical name and the next autosave or
    // rename mirrors it.
  }
}
