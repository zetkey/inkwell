import type { DbmlDiagramRelationship, DbmlDiagramTable, DbmlFileBlob } from "@/lib/api/client";

const COLUMN_GAP = 360;
const ROW_GAP = 48;
const HEADER_HEIGHT = 56;
const FIELD_HEIGHT = 28;
const INDEX_HEIGHT = 24;
const NOTE_HEIGHT = 28;

function tableHeight(table: DbmlDiagramTable): number {
  const fields = Math.max(table.fields.length, 1) * FIELD_HEIGHT;
  const indexes = table.indexes.length ? INDEX_HEIGHT + table.indexes.length * 22 : 0;
  const note = table.note ? NOTE_HEIGHT : 0;
  return HEADER_HEIGHT + fields + indexes + note;
}

const isMany = (c: string) => c === "*" || c === "0..*" || c === "1..*";
const isOne = (c: string) => c === "1" || c === "0..1";

function relationshipDirection(rel: DbmlDiagramRelationship): [string, string] | null {
  if (rel.left.tableId === rel.right.tableId) return null;
  const leftMany = isMany(rel.left.cardinality);
  const rightOne = isOne(rel.right.cardinality);
  const leftOne = isOne(rel.left.cardinality);
  const rightMany = isMany(rel.right.cardinality);
  // FK (many) -> PK (one): draw the PK side before the FK side.
  if (leftMany && rightOne) return [rel.right.tableId, rel.left.tableId];
  if (leftOne && rightMany) return [rel.left.tableId, rel.right.tableId];
  return [rel.left.tableId, rel.right.tableId];
}

export function autoLayoutDiagram(diagram: DbmlFileBlob): DbmlFileBlob {
  const { tables } = diagram;
  if (tables.length === 0) return diagram;

  const ids = tables.map((t) => t.id);
  const idSet = new Set(ids);
  const adjacency = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  let edgeCount = 0;

  for (const rel of diagram.relationships) {
    const direction = relationshipDirection(rel);
    if (!direction) continue;
    const [from, to] = direction;
    if (!idSet.has(from) || !idSet.has(to)) continue;
    const edges = adjacency.get(from);
    if (!edges || edges.has(to)) continue;
    edges.add(to);
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
    edgeCount++;
  }

  const positions = new Map<string, { x: number; y: number }>();

  if (edgeCount === 0) {
    // No relationships: a compact 4-column grid.
    const cols = Math.min(4, tables.length);
    const rows = Math.ceil(tables.length / cols);
    const rowY: number[] = [];
    let y = 0;
    for (let r = 0; r < rows; r++) {
      rowY[r] = y;
      let rowHeight = 0;
      for (let c = 0; c < cols; c++) {
        const t = tables[r * cols + c];
        if (t) rowHeight = Math.max(rowHeight, tableHeight(t));
      }
      y += rowHeight + ROW_GAP;
    }
    for (let i = 0; i < tables.length; i++) {
      positions.set(tables[i].id, {
        x: (i % cols) * COLUMN_GAP,
        y: rowY[Math.floor(i / cols)],
      });
    }
  } else {
    const layer = new Map<string, number>();
    const queue = ids.filter((id) => (indegree.get(id) ?? 0) === 0);
    for (const id of queue) layer.set(id, 0);

    for (let i = 0; i < queue.length; i++) {
      const u = queue[i];
      const base = layer.get(u) ?? 0;
      for (const v of adjacency.get(u) ?? []) {
        layer.set(v, Math.max(layer.get(v) ?? 0, base + 1));
        const next = (indegree.get(v) ?? 0) - 1;
        indegree.set(v, next);
        if (next === 0) queue.push(v);
      }
    }
    // Nodes in a dependency cycle: keep them in the first column.
    for (const id of ids) {
      if (!layer.has(id)) layer.set(id, 0);
    }

    const columns = new Map<number, DbmlDiagramTable[]>();
    for (const table of tables) {
      const col = layer.get(table.id) ?? 0;
      const list = columns.get(col);
      if (list) list.push(table);
      else columns.set(col, [table]);
    }

    const sortedLayers = [...columns.keys()].sort((a, b) => a - b);
    sortedLayers.forEach((layerIndex, colIndex) => {
      const column = columns.get(layerIndex) ?? [];
      let y = 0;
      for (const table of column) {
        positions.set(table.id, { x: colIndex * COLUMN_GAP, y });
        y += tableHeight(table) + ROW_GAP;
      }
    });
  }

  let changed = false;
  const nextTables = tables.map((table) => {
    const pos = positions.get(table.id);
    if (!pos || (table.x === pos.x && table.y === pos.y)) return table;
    changed = true;
    return { ...table, ...pos };
  });

  return changed ? { ...diagram, tables: nextTables } : diagram;
}
