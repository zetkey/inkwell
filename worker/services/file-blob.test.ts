import { describe, expect, it } from "vitest";
import type { FileBlob } from "../types";
import { isNotesBlob, seedManifestForKind, validateBlobForKind } from "./file-blob";

describe("Markdown file blobs", () => {
  it("seeds new notes-kind files as canonical Markdown", () => {
    expect(seedManifestForKind("notes", "Readme")).toEqual({
      kind: "notes",
      format: "markdown-v1",
      source: "",
    });
  });

  it("accepts canonical Markdown and legacy BlockNote blobs", () => {
    expect(isNotesBlob({ kind: "notes", format: "markdown-v1", source: "# Hi" })).toBe(true);
    expect(isNotesBlob({ kind: "notes", blocks: [] })).toBe(true);
  });

  it("seeds and validates DBML diagrams", () => {
    expect(seedManifestForKind("dbml", "Schema")).toEqual({
      kind: "dbml",
      format: "dbml-diagram-v1",
      tables: [],
      relationships: [],
      enums: [],
      source: "",
    });
    const valid = {
      kind: "dbml",
      format: "dbml-diagram-v1",
      source: 'Table "users" { id integer [pk] }',
      tables: [
        {
          id: "users",
          schema: null,
          name: "users",
          x: 0,
          y: 0,
          fields: [
            {
              id: "users.id",
              name: "id",
              type: "integer",
              pk: true,
              unique: false,
              notNull: true,
              increment: false,
              note: null,
              defaultValue: null,
            },
          ],
          indexes: [{ name: null, columns: ["id"], unique: false, pk: true }],
          note: null,
          color: null,
        },
      ],
      relationships: [
        {
          id: "rel_1",
          left: { tableId: "users", fieldName: "id", cardinality: "*" },
          right: { tableId: "users", fieldName: "id", cardinality: "1" },
        },
      ],
      enums: [{ id: "role", schema: null, name: "role", values: [{ name: "admin", note: null }] }],
    };
    expect(validateBlobForKind("dbml", valid as unknown as FileBlob)).toBeNull();
    for (const bad of [
      { ...valid, format: "wrong" },
      { ...valid, source: undefined },
      { ...valid, tables: "nope" },
      { ...valid, tables: [{ ...valid.tables[0], x: Number.NaN }] },
      { ...valid, relationships: [{ id: "r", left: {}, right: "x" }] },
      { ...valid, enums: [{ id: "e", name: "e", schema: null, values: [{}] }] },
    ]) {
      expect(validateBlobForKind("dbml", bad as unknown as FileBlob)).toBeTruthy();
    }
  });

  it("rejects malformed or ambiguous notes blobs", () => {
    for (const value of [
      { kind: "notes", format: "markdown-v1", source: 42 },
      { kind: "notes", format: "markdown-v1", source: "ok", blocks: [] },
      { kind: "notes" },
    ]) {
      expect(validateBlobForKind("notes", value as unknown as FileBlob)).toBeTruthy();
    }
  });
});
