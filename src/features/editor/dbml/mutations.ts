import { relationshipTypeError } from "@/features/dbml/relationship";
import { serializeDbml, tableKey } from "@/features/dbml/serialize";
import type {
  DbmlDiagramField,
  DbmlDiagramRelationship,
  DbmlDiagramTable,
  DbmlFileBlob,
} from "@/lib/api/client";

function nextId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function withSource(
  diagram: DbmlFileBlob,
  next: Pick<DbmlFileBlob, "tables" | "relationships" | "enums">,
): DbmlFileBlob {
  return {
    ...diagram,
    ...next,
    source: serializeDbml(next),
  };
}

export function createTable(diagram: DbmlFileBlob): { diagram: DbmlFileBlob; tableId: string } {
  const used = new Set(diagram.tables.map((t) => t.name));
  let n = 1;
  while (used.has(`table_${n}`)) n++;
  const name = `table_${n}`;
  const id = tableKey({ schema: null, name });
  const field: DbmlDiagramField = {
    id: `${id}.id`,
    name: "id",
    type: "integer",
    pk: true,
    unique: false,
    notNull: true,
    increment: false,
    note: null,
    defaultValue: null,
  };
  const maxX = diagram.tables.reduce((m, t) => Math.max(m, t.x), -360);
  const table: DbmlDiagramTable = {
    id,
    schema: null,
    name,
    x: diagram.tables.length ? maxX + 360 : 0,
    y: 0,
    fields: [field],
    indexes: [],
    note: null,
    color: null,
  };
  return {
    diagram: withSource(diagram, { ...diagram, tables: [...diagram.tables, table] }),
    tableId: id,
  };
}

export function pasteTable(
  diagram: DbmlFileBlob,
  source: DbmlDiagramTable,
  offset = 40,
): { diagram: DbmlFileBlob; tableId: string } {
  const used = new Set(diagram.tables.map((t) => t.id));
  let name = source.name;
  let n = 1;
  while (used.has(tableKey({ schema: source.schema, name }))) {
    name = n === 1 ? `${source.name}_copy` : `${source.name}_copy_${n}`;
    n++;
  }
  const id = tableKey({ schema: source.schema, name });
  const table: DbmlDiagramTable = {
    ...source,
    id,
    name,
    x: source.x + offset,
    y: source.y + offset,
    fields: source.fields.map((f) => ({ ...f, id: `${id}.${f.name}` })),
    indexes: source.indexes.map((ix) => ({ ...ix, columns: [...ix.columns] })),
  };
  return {
    diagram: withSource(diagram, { ...diagram, tables: [...diagram.tables, table] }),
    tableId: id,
  };
}

export function duplicateTable(
  diagram: DbmlFileBlob,
  tableId: string,
): { diagram: DbmlFileBlob; tableId: string } | null {
  const source = diagram.tables.find((t) => t.id === tableId);
  return source ? pasteTable(diagram, source) : null;
}

export function updateTable(
  diagram: DbmlFileBlob,
  prevTableId: string,
  nextTable: DbmlDiagramTable,
): { diagram: DbmlFileBlob } | { error: string } {
  const prev = diagram.tables.find((t) => t.id === prevTableId);
  if (!prev) return { error: "Table not found" };
  const nextTableId = tableKey(nextTable);
  if (nextTableId !== prevTableId && diagram.tables.some((t) => t.id === nextTableId)) {
    return { error: `A table named "${nextTable.name}" already exists` };
  }

  const renamed = new Map<string, string>();
  for (const field of prev.fields) {
    const same = nextTable.fields.find((f) => f.id === field.id);
    if (same && same.name !== field.name) renamed.set(field.name, same.name);
  }
  const liveFields = new Set(nextTable.fields.map((f) => f.name));

  const remapEnd = (
    end: DbmlDiagramRelationship["left"],
  ): DbmlDiagramRelationship["left"] | null => {
    if (end.tableId !== prevTableId) return end;
    const fieldName = renamed.get(end.fieldName) ?? end.fieldName;
    if (!liveFields.has(fieldName)) return null;
    return { ...end, tableId: nextTableId, fieldName };
  };

  const relationships: DbmlDiagramRelationship[] = [];
  for (const rel of diagram.relationships) {
    const left = remapEnd(rel.left);
    const right = remapEnd(rel.right);
    if (left && right) relationships.push({ ...rel, left, right });
  }

  const tables = diagram.tables.map((t) => (t.id === prevTableId ? nextTable : t));
  for (const rel of relationships) {
    const typeError = relationshipTypeError(tables, rel.left, rel.right);
    if (typeError) return { error: typeError };
  }
  return { diagram: withSource(diagram, { ...diagram, tables, relationships }) };
}

export function deleteTable(diagram: DbmlFileBlob, tableId: string): DbmlFileBlob {
  const tables = diagram.tables.filter((t) => t.id !== tableId);
  const relationships = diagram.relationships.filter(
    (r) => r.left.tableId !== tableId && r.right.tableId !== tableId,
  );
  return withSource(diagram, { ...diagram, tables, relationships });
}

export function moveTable(
  diagram: DbmlFileBlob,
  tableId: string,
  x: number,
  y: number,
): DbmlFileBlob {
  const nx = Math.round(x);
  const ny = Math.round(y);
  const tables = diagram.tables.map((t) => (t.id === tableId ? { ...t, x: nx, y: ny } : t));
  return withSource(diagram, { ...diagram, tables });
}

export function addRelationship(
  diagram: DbmlFileBlob,
  left: DbmlDiagramRelationship["left"],
  right: DbmlDiagramRelationship["right"],
): DbmlFileBlob {
  if (left.tableId === right.tableId && left.fieldName === right.fieldName) return diagram;
  if (relationshipTypeError(diagram.tables, left, right)) return diagram;
  const duplicate = diagram.relationships.some(
    (r) =>
      (r.left.tableId === left.tableId &&
        r.left.fieldName === left.fieldName &&
        r.right.tableId === right.tableId &&
        r.right.fieldName === right.fieldName) ||
      (r.right.tableId === left.tableId &&
        r.right.fieldName === left.fieldName &&
        r.left.tableId === right.tableId &&
        r.left.fieldName === right.fieldName),
  );
  if (duplicate) return diagram;
  const rel: DbmlDiagramRelationship = {
    id: nextId("rel"),
    left: { ...left, cardinality: left.cardinality || "*" },
    right: { ...right, cardinality: right.cardinality || "1" },
  };
  return withSource(diagram, { ...diagram, relationships: [...diagram.relationships, rel] });
}

export function updateRelationship(
  diagram: DbmlFileBlob,
  nextRel: DbmlDiagramRelationship,
): DbmlFileBlob {
  if (relationshipTypeError(diagram.tables, nextRel.left, nextRel.right)) return diagram;
  const relationships = diagram.relationships.map((r) => (r.id === nextRel.id ? nextRel : r));
  return withSource(diagram, { ...diagram, relationships });
}

export function deleteRelationship(diagram: DbmlFileBlob, relId: string): DbmlFileBlob {
  const relationships = diagram.relationships.filter((r) => r.id !== relId);
  return withSource(diagram, { ...diagram, relationships });
}
