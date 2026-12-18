import type { DbmlDiagramTable } from "@/lib/api/client";

// DBML accepts SQL dialect aliases; normalize those to a common base before
// comparing, so `int` pairs with `integer` while `integer` never pairs with
// `text`. Args (`varchar(255)`) and the default `public.` schema are ignored.
const TYPE_ALIASES: Record<string, string> = {
  int: "integer",
  int4: "integer",
  integer: "integer",
  serial: "integer",
  serial4: "integer",
  int2: "smallint",
  smallint: "smallint",
  smallserial: "smallint",
  serial2: "smallint",
  int8: "bigint",
  bigint: "bigint",
  bigserial: "bigint",
  serial8: "bigint",
  numeric: "decimal",
  decimal: "decimal",
  dec: "decimal",
  real: "real",
  float4: "real",
  "double precision": "double precision",
  float8: "double precision",
  double: "double precision",
  bool: "boolean",
  boolean: "boolean",
  varchar: "varchar",
  "character varying": "varchar",
  nvarchar: "varchar",
  char: "char",
  character: "char",
  nchar: "char",
  bpchar: "char",
  text: "text",
  bytea: "binary",
  blob: "binary",
  binary: "binary",
  varbinary: "binary",
  timestamp: "timestamp",
  "timestamp without time zone": "timestamp",
  timestamptz: "timestamptz",
  "timestamp with time zone": "timestamptz",
  time: "time",
  "time without time zone": "time",
  timetz: "timetz",
  "time with time zone": "timetz",
  uuid: "uuid",
  json: "json",
  jsonb: "jsonb",
  date: "date",
};

// Types within one family are compatible FK/PK pairs; anything not listed
// only matches itself (enums, domain types, custom types).
const TYPE_FAMILIES: Record<string, string> = {
  smallint: "integer",
  integer: "integer",
  bigint: "integer",
  char: "string",
  varchar: "string",
  text: "string",
  real: "float",
  "double precision": "float",
};

function baseType(type: string): string {
  let s = type.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    s = s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  s = s.toLowerCase().replace(/\s+/g, " ");
  const open = s.indexOf("(");
  if (open >= 0) s = s.slice(0, open).trim();
  if (s.startsWith("public.")) s = s.slice("public.".length);
  return TYPE_ALIASES[s] ?? s;
}

export function areDbmlTypesCompatible(left: string, right: string): boolean {
  const a = baseType(left);
  const b = baseType(right);
  if (!a || !b) return true;
  if (a === b) return true;
  const family = TYPE_FAMILIES[a];
  return family !== undefined && family === TYPE_FAMILIES[b];
}

function endpointLabel(table: DbmlDiagramTable, fieldName: string): string {
  const name = table.schema ? `${table.schema}.${table.name}` : table.name;
  return `${name}.${fieldName}`;
}

export function relationshipTypeError(
  tables: DbmlDiagramTable[],
  left: { tableId: string; fieldName: string },
  right: { tableId: string; fieldName: string },
): string | null {
  const leftTable = tables.find((t) => t.id === left.tableId);
  const rightTable = tables.find((t) => t.id === right.tableId);
  const leftField = leftTable?.fields.find((f) => f.name === left.fieldName);
  const rightField = rightTable?.fields.find((f) => f.name === right.fieldName);
  if (!leftTable || !rightTable || !leftField || !rightField) return null;
  if (areDbmlTypesCompatible(leftField.type, rightField.type)) return null;
  return `Incompatible column types: ${endpointLabel(leftTable, left.fieldName)} is ${leftField.type}, but ${endpointLabel(rightTable, right.fieldName)} is ${rightField.type}`;
}
