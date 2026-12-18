import { describe, expect, it } from "vitest";
import {
  addRelationship,
  createTable,
  deleteTable,
  duplicateTable,
  moveTable,
  pasteTable,
  updateRelationship,
  updateTable,
} from "@/features/editor/dbml/mutations";
import { autoLayoutDiagram } from "./layout";
import { parseDbmlToDiagram } from "./parse";
import { areDbmlTypesCompatible } from "./relationship";
import { serializeDbml, tableKey } from "./serialize";
import { DBML_TEMPLATES } from "./templates";
import { emptyDbmlBlob } from "./types";

const SAMPLE = `Table users {
  id integer [pk]
  email varchar [unique, not null]
}

Table posts {
  id integer [pk]
  user_id integer
}

Ref: posts.user_id > users.id

Enum role {
  admin
  user
}

Table analytics.events {
  id integer [pk]
}`;

describe("parseDbmlToDiagram", () => {
  it("normalizes default public schema and explicit schemas", () => {
    const parsed = parseDbmlToDiagram(SAMPLE);
    expect(parsed.tables.map((t) => [t.id, t.schema, t.name])).toEqual([
      ["users", null, "users"],
      ["posts", null, "posts"],
      ["analytics.events", "analytics", "events"],
    ]);
    expect(parsed.enums.map((e) => [e.id, e.schema])).toEqual([["role", null]]);
    expect(parsed.relationships).toHaveLength(1);
    expect(parsed.relationships[0]).toMatchObject({
      left: { tableId: "posts", fieldName: "user_id", cardinality: "*" },
      right: { tableId: "users", fieldName: "id", cardinality: "1" },
    });
  });

  it("serializes and round-trips tables, fields, relationships and enums", () => {
    const parsed = parseDbmlToDiagram(SAMPLE);
    const out = serializeDbml(parsed);
    expect(out).toContain('Table "users"');
    expect(out).toContain('Enum "role"');
    expect(out).toContain("Ref ");
    const reparsed = parseDbmlToDiagram(out);
    expect(
      reparsed.tables.map((t) => ({ schema: t.schema, name: t.name, fields: t.fields })),
    ).toEqual(parsed.tables.map((t) => ({ schema: t.schema, name: t.name, fields: t.fields })));
    expect(reparsed.enums).toEqual(parsed.enums);
    expect(reparsed.relationships.map((r) => [r.left, r.right])).toEqual(
      parsed.relationships.map((r) => [r.left, r.right]),
    );
  });

  it("throws a readable diagnostic for invalid DBML", () => {
    expect(() => parseDbmlToDiagram("Table {")).toThrow(/closing brace|name/i);
  });

  it("preserves previous table positions on reparse", () => {
    const first = parseDbmlToDiagram(SAMPLE);
    const moved = first.tables.map((t) => (t.id === "users" ? { ...t, x: 123, y: 456 } : t));
    const again = parseDbmlToDiagram(SAMPLE, { tables: moved });
    expect(again.tables.find((t) => t.id === "users")).toMatchObject({ x: 123, y: 456 });
  });
});

describe("dbml mutations", () => {
  it("creates a table with an unused name and default field", () => {
    const { diagram, tableId } = createTable(emptyDbmlBlob());
    expect(tableId).toBe("table_1");
    expect(diagram.tables[0].fields[0]).toMatchObject({ name: "id", type: "integer", pk: true });
    expect(diagram.source).toContain('Table "table_1"');
  });

  it("rejects duplicate names and rewrites references on rename", () => {
    const parsed = parseDbmlToDiagram(SAMPLE);
    const base = { ...emptyDbmlBlob(), ...parsed };
    const users = base.tables.find((t) => t.name === "users");
    if (!users) throw new Error("missing users");
    const dup = updateTable(base, "users", { ...users, name: "posts" });
    expect("error" in dup).toBe(true);

    const renamed = updateTable(base, "users", {
      ...users,
      name: "people",
      fields: users.fields.map((f) => (f.name === "id" ? { ...f, name: "uid" } : f)),
    });
    if ("error" in renamed) throw new Error(renamed.error);
    const rel = renamed.diagram.relationships[0];
    expect(rel.right.tableId).toBe("people");
    expect(rel.right.fieldName).toBe("uid");
  });

  it("prunes relationships when deleting a table", () => {
    const parsed = parseDbmlToDiagram(SAMPLE);
    const base = { ...emptyDbmlBlob(), ...parsed };
    expect(deleteTable(base, "users").relationships).toEqual([]);
  });

  it("validates relationship column types", () => {
    const parsed = parseDbmlToDiagram(SAMPLE);
    const base = { ...emptyDbmlBlob(), ...parsed };
    // Same family: int/integer, varchar/text, but never integer/text.
    expect(areDbmlTypesCompatible("int", "integer")).toBe(true);
    expect(areDbmlTypesCompatible("varchar(255)", "text")).toBe(true);
    expect(areDbmlTypesCompatible("serial", "bigint")).toBe(true);
    expect(areDbmlTypesCompatible("integer", "text")).toBe(false);
    expect(areDbmlTypesCompatible("integer", "uuid")).toBe(false);
    expect(areDbmlTypesCompatible("boolean", "integer")).toBe(false);
    expect(areDbmlTypesCompatible("role", "role")).toBe(true);
    expect(areDbmlTypesCompatible("role", "text")).toBe(false);

    const incompatible = addRelationship(
      base,
      { tableId: "posts", fieldName: "user_id", cardinality: "*" },
      { tableId: "users", fieldName: "email", cardinality: "1" },
    );
    expect(incompatible).toBe(base);

    const rel = base.relationships[0];
    const badUpdate = updateRelationship(base, {
      ...rel,
      right: { ...rel.right, fieldName: "email" },
    });
    expect(badUpdate).toBe(base);

    expect(() =>
      parseDbmlToDiagram(
        `Table users {\n  id integer [pk]\n}\nTable posts {\n  user_id text\n}\nRef: posts.user_id > users.id`,
      ),
    ).toThrow(/Incompatible column types/);
  });

  it("rejects a table edit that breaks an existing relationship", () => {
    const parsed = parseDbmlToDiagram(SAMPLE);
    const base = { ...emptyDbmlBlob(), ...parsed };
    const posts = base.tables.find((t) => t.name === "posts");
    if (!posts) throw new Error("missing posts");
    const changed = updateTable(base, "posts", {
      ...posts,
      fields: posts.fields.map((f) => (f.name === "user_id" ? { ...f, type: "text" } : f)),
    });
    expect("error" in changed && changed.error).toMatch(/Incompatible column types/);
  });

  it("duplicates and pastes tables with unique names and remapped fields", () => {
    const base = { ...emptyDbmlBlob(), ...parseDbmlToDiagram(SAMPLE) };
    const users = base.tables.find((t) => t.name === "users");
    if (!users) throw new Error("missing users");
    const dup = duplicateTable(base, "users");
    if (!dup) throw new Error("duplicateTable returned null");
    expect(dup.tableId).toBe("users_copy");
    const copy = dup.diagram.tables.find((t) => t.id === "users_copy");
    expect(copy).toMatchObject({
      name: "users_copy",
      x: users.x + 40,
      y: users.y + 40,
    });
    expect(copy?.fields.map((f) => f.id)).toEqual(["users_copy.id", "users_copy.email"]);
    expect(dup.diagram.relationships).toEqual(base.relationships);

    const again = duplicateTable(dup.diagram, "users");
    expect(again?.tableId).toBe("users_copy_2");

    const pasted = pasteTable(base, users, 80);
    expect(pasted.tableId).toBe("users_copy");
    expect(pasted.diagram.tables.find((t) => t.id === "users_copy")).toMatchObject({
      x: users.x + 80,
      y: users.y + 80,
    });
  });

  it("dedups relationships, blocks self-links and rounds moves", () => {
    const base = { ...emptyDbmlBlob(), ...parseDbmlToDiagram(SAMPLE) };
    const same = addRelationship(
      base,
      { tableId: "users", fieldName: "id", cardinality: "*" },
      { tableId: "users", fieldName: "id", cardinality: "1" },
    );
    expect(same).toBe(base);
    const moved = moveTable(base, "users", 10.6, -3.2);
    expect(moved.tables.find((t) => t.id === "users")).toMatchObject({ x: 11, y: -3 });
    expect(tableKey({ schema: "analytics", name: "events" })).toBe("analytics.events");
  });
});

describe("auto layout and templates", () => {
  it("lays out connected tables by relationship layers", () => {
    const base = { ...emptyDbmlBlob(), ...parseDbmlToDiagram(SAMPLE) };
    const moved = {
      ...base,
      tables: base.tables.map((t) => ({ ...t, x: 9999, y: 9999 })),
    };
    const laidOut = autoLayoutDiagram(moved);
    const users = laidOut.tables.find((t) => t.id === "users");
    const posts = laidOut.tables.find((t) => t.id === "posts");
    const events = laidOut.tables.find((t) => t.id === "analytics.events");
    expect(users).toBeDefined();
    expect(posts).toBeDefined();
    expect(events).toBeDefined();
    if (!users || !posts || !events) throw new Error("missing table");
    expect(posts.x).toBeGreaterThan(users.x);
    expect(users.x).not.toBe(9999);
    expect(events.x).toBe(0);
  });

  it("lays out unconnected tables in a grid and is idempotent", () => {
    const base = { ...emptyDbmlBlob(), ...parseDbmlToDiagram(SAMPLE) };
    const withoutRefs = { ...base, relationships: [] };
    const laidOut = autoLayoutDiagram(withoutRefs);
    const first = autoLayoutDiagram(laidOut);
    expect(first).toBe(laidOut);
    expect(new Set(laidOut.tables.map((t) => `${t.x},${t.y}`)).size).toBe(laidOut.tables.length);
  });

  it("ships valid starter templates with compatible relationships", () => {
    expect(DBML_TEMPLATES.length).toBeGreaterThan(0);
    for (const template of DBML_TEMPLATES) {
      const parsed = parseDbmlToDiagram(template.source);
      expect(parsed.tables.length).toBeGreaterThan(0);
      expect(parsed.relationships.length).toBeGreaterThan(0);
    }
  });

  it("tokenizes DBML syntax for highlighting", async () => {
    const { tokenizeDbmlLine } = await import("@/features/editor/dbml/dbmlLanguage");
    const { tokens } = tokenizeDbmlLine(`Table "users" { // note`);
    expect(tokens.filter((t) => t.type !== null)).toEqual([
      { text: "Table", type: "keyword" },
      { text: '"users"', type: "variableName" },
      { text: "{", type: "punctuation" },
      { text: "// note", type: "comment" },
    ]);
    const num = tokenizeDbmlLine("  id integer [pk, default: 42]").tokens;
    expect(num.find((t) => t.text === "integer")).toEqual({ text: "integer", type: "typeName" });
    expect(num.find((t) => t.text === "42")).toEqual({ text: "42", type: "number" });
  });
});
