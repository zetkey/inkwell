import type { DbmlDiagramTable, DbmlFileBlob } from "@/lib/api/client";

export function tableKey(table: Pick<DbmlDiagramTable, "schema" | "name">): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name;
}

export const CARDINALITY_OPTIONS = ["1", "*", "0..1", "0..*", "1..*"] as const;

const isMany = (c: string) => c === "*" || c === "0..*" || c === "1..*";
const isOne = (c: string) => c === "1" || c === "0..1";

/** DBML relation operator with optional `?` markers for nullable endpoints. */
export function relationshipOp(left: string, right: string): string {
  const base =
    isOne(left) && isOne(right)
      ? "-"
      : isMany(left) && isMany(right)
        ? "<>"
        : isMany(left) && isOne(right)
          ? ">"
          : isOne(left) && isMany(right)
            ? "<"
            : ">";
  return `${left.startsWith("0") ? "?" : ""}${base}${right.startsWith("0") ? "?" : ""}`;
}

function quoteIdent(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function escapeDbmlString(s: string): string {
  const normalized = s.replace(/\r\n?/g, "\n");
  if (!normalized.includes("\n") && !normalized.includes("'")) {
    return `'${normalized}'`;
  }
  return `'''${normalized.replace(/'''/g, "\\'\\'\\'")}'''`;
}

function formatType(type: string): string {
  return /[\s[\]]/.test(type) ? quoteIdent(type) : type;
}

function columnRef(col: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(col) ? col : quoteIdent(col);
}

function qualified(schema: string | null, name: string): string {
  return schema ? `${quoteIdent(schema)}.${quoteIdent(name)}` : quoteIdent(name);
}

function serializeField(f: DbmlFileBlob["tables"][number]["fields"][number]): string {
  const attrs: string[] = [];
  if (f.pk) attrs.push("pk");
  if (f.unique) attrs.push("unique");
  if (f.notNull) attrs.push("not null");
  if (f.increment) attrs.push("increment");
  if (f.defaultValue !== null && f.defaultValue !== "") attrs.push(`default: ${f.defaultValue}`);
  if (f.note) attrs.push(`note: ${escapeDbmlString(f.note)}`);
  const suffix = attrs.length ? ` [${attrs.join(", ")}]` : "";
  return `  ${quoteIdent(f.name)} ${formatType(f.type)}${suffix}`;
}

function serializeIndex(ix: DbmlFileBlob["tables"][number]["indexes"][number]): string {
  const cols =
    ix.columns.length === 1
      ? columnRef(ix.columns[0])
      : `(${ix.columns.map(columnRef).join(", ")})`;
  const attrs: string[] = [];
  if (ix.pk) attrs.push("pk");
  if (ix.unique) attrs.push("unique");
  if (ix.name) attrs.push(`name: ${escapeDbmlString(ix.name)}`);
  const suffix = attrs.length ? ` [${attrs.join(", ")}]` : "";
  return `    ${cols}${suffix}`;
}

export function serializeDbml(
  blob: Pick<DbmlFileBlob, "tables" | "relationships" | "enums">,
): string {
  const { tables, relationships, enums } = blob;
  if (tables.length === 0 && relationships.length === 0 && enums.length === 0) return "";

  const blocks: string[] = [];

  for (const en of enums) {
    const lines = [`Enum ${qualified(en.schema, en.name)} {`];
    for (const v of en.values) {
      lines.push(`  ${quoteIdent(v.name)}${v.note ? ` [note: ${escapeDbmlString(v.note)}]` : ""}`);
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }

  for (const t of tables) {
    const lines = [`Table ${qualified(t.schema, t.name)} {`];
    for (const f of t.fields) lines.push(serializeField(f));
    if (t.indexes.length > 0) {
      lines.push("  Indexes {");
      for (const ix of t.indexes) lines.push(serializeIndex(ix));
      lines.push("  }");
    }
    if (t.note) lines.push(`  Note: ${escapeDbmlString(t.note)}`);
    lines.push("}");
    blocks.push(lines.join("\n"));
  }

  const byId = new Map(tables.map((t) => [t.id, t]));
  for (const rel of relationships) {
    const left = byId.get(rel.left.tableId);
    const right = byId.get(rel.right.tableId);
    if (!left || !right) continue;
    if (!left.fields.some((f) => f.name === rel.left.fieldName)) continue;
    if (!right.fields.some((f) => f.name === rel.right.fieldName)) continue;
    const leftRef = `${qualified(left.schema, left.name)}.${quoteIdent(rel.left.fieldName)}`;
    const rightRef = `${qualified(right.schema, right.name)}.${quoteIdent(rel.right.fieldName)}`;
    const op = relationshipOp(rel.left.cardinality, rel.right.cardinality);
    blocks.push(`Ref ${quoteIdent(rel.id)}: ${leftRef} ${op} ${rightRef}`);
  }

  return `${blocks.join("\n\n")}\n`;
}

/** FNV-1a 32-bit fingerprint, mirrors `hashXml` in DrawioEditor. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}
