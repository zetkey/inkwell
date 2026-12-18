import {
  type CompileError,
  Compiler,
  type Database,
  DEFAULT_ENTRY,
  MemoryProjectLayout,
} from "@dbml/parse";
import type {
  DbmlDiagramField,
  DbmlDiagramIndex,
  DbmlDiagramRelationship,
  DbmlDiagramTable,
  DbmlFileBlob,
} from "@/lib/api/client";
import { relationshipTypeError } from "./relationship";
import { tableKey } from "./serialize";

function formatFieldType(type: {
  schemaName?: string | null;
  type_name?: string;
  args?: string | null;
}): string {
  const prefix = type.schemaName && type.schemaName !== "public" ? `${type.schemaName}.` : "";
  const base = type.type_name ?? "";
  const args = !base.includes("(") && type.args ? `(${type.args})` : "";
  return `${prefix}${base}${args}`;
}

function formatDefault(
  dbdefault: { type?: string; value?: unknown } | null | undefined,
): string | null {
  if (!dbdefault) return null;
  const { type, value } = dbdefault;
  if (type === "number" || type === "boolean") return String(value);
  if (type === "string") {
    return `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  }
  return `\`${String(value)}\``;
}

function noteValue(note: { value: string } | null | undefined): string | null {
  return note?.value || null;
}

function formatCompileError(err: CompileError): string {
  const pos = err.nodeOrToken?.startPos;
  const line = pos ? `Line ${pos.line + 1}:${pos.column + 1}: ` : "";
  return `${line}${err.diagnostic || err.message}`;
}

export function parseDbmlToDiagram(
  source: string,
  prev?: Pick<DbmlFileBlob, "tables">,
): Pick<DbmlFileBlob, "tables" | "relationships" | "enums" | "source"> {
  if (!source.trim()) {
    return { tables: [], relationships: [], enums: [], source };
  }

  const layout = new MemoryProjectLayout();
  layout.setSource(DEFAULT_ENTRY, source);
  const compiler = new Compiler(layout);
  let errors: readonly Readonly<CompileError>[];
  let raw: Readonly<Database> | undefined;
  try {
    errors = compiler.parse.errors(DEFAULT_ENTRY);
    if (!errors.length) raw = compiler.parse.rawDb(DEFAULT_ENTRY);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : String(err));
  }
  if (errors.length) throw new Error(formatCompileError(errors[0]));
  if (!raw) {
    return { tables: [], relationships: [], enums: [], source };
  }

  // Unqualified objects have schemaName null; explicit "public" is also
  // normalized to null so table keys match `tableKey`.
  const normSchema = (name: string | null | undefined): string | null => {
    if (name == null || name === "public") return null;
    return name;
  };

  const prevPositions = new Map((prev?.tables ?? []).map((t) => [t.id, { x: t.x, y: t.y }]));
  const tables: DbmlDiagramTable[] = [];
  const enums: DbmlFileBlob["enums"] = [];
  const relationships: DbmlDiagramRelationship[] = [];
  let tableIndex = 0;
  let refIndex = 0;

  for (const t of raw.tables) {
    const schema = normSchema(t.schemaName);
    const id = tableKey({ schema, name: t.name });
    const pos = prevPositions.get(id) ?? {
      x: (tableIndex % 4) * 340,
      y: Math.floor(tableIndex / 4) * 260,
    };
    tableIndex++;

    const fields: DbmlDiagramField[] = t.fields.map((f) => ({
      id: `${id}.${f.name}`,
      name: f.name,
      type: formatFieldType(f.type),
      pk: Boolean(f.pk),
      unique: Boolean(f.unique),
      notNull: Boolean(f.not_null),
      increment: Boolean(f.increment),
      note: noteValue(f.note),
      defaultValue: formatDefault(f.dbdefault),
    }));

    const indexes: DbmlDiagramIndex[] = t.indexes.map((ix) => ({
      name: ix.name || null,
      columns: ix.columns.map((c) => String(c.value)),
      unique: Boolean(ix.unique),
      pk: Boolean(ix.pk),
    }));

    tables.push({
      id,
      schema,
      name: t.name,
      x: pos.x,
      y: pos.y,
      fields,
      indexes,
      note: noteValue(t.note),
      color: t.headerColor || null,
    });
  }

  for (const en of raw.enums) {
    const schema = normSchema(en.schemaName);
    enums.push({
      id: tableKey({ schema, name: en.name }),
      schema,
      name: en.name,
      values: en.values.map((v) => ({ name: v.name, note: noteValue(v.note) })),
    });
  }

  for (const ref of raw.refs) {
    const eps = ref.endpoints;
    if (!eps || eps.length < 2) continue;
    const [ep0, ep1] = eps;
    const count = Math.max(ep0.fieldNames.length, ep1.fieldNames.length, 1);
    for (let k = 0; k < count; k++) {
      const k0 = Math.min(k, Math.max(ep0.fieldNames.length - 1, 0));
      const k1 = Math.min(k, Math.max(ep1.fieldNames.length - 1, 0));
      relationships.push({
        id: ref.name ? (k === 0 ? ref.name : `${ref.name}_${k}`) : `ref_${refIndex++}`,
        left: {
          tableId: tableKey({ schema: normSchema(ep0.schemaName), name: ep0.tableName }),
          fieldName: ep0.fieldNames[k0] ?? "",
          cardinality: String(ep0.relation ?? "*"),
        },
        right: {
          tableId: tableKey({ schema: normSchema(ep1.schemaName), name: ep1.tableName }),
          fieldName: ep1.fieldNames[k1] ?? "",
          cardinality: String(ep1.relation ?? "1"),
        },
      });
    }
  }

  for (const rel of relationships) {
    const typeError = relationshipTypeError(tables, rel.left, rel.right);
    if (typeError) throw new Error(typeError);
  }

  return { tables, relationships, enums, source };
}

export type ParsedDbml = Pick<DbmlFileBlob, "tables" | "relationships" | "enums" | "source">;
