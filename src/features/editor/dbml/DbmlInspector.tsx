import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { areDbmlTypesCompatible, relationshipTypeError } from "@/features/dbml/relationship";
import { CARDINALITY_OPTIONS, tableKey } from "@/features/dbml/serialize";
import type {
  DbmlDiagramField,
  DbmlDiagramRelationship,
  DbmlDiagramTable,
  DbmlFileBlob,
} from "@/lib/api/client";

interface DbmlInspectorProps {
  diagram: DbmlFileBlob;
  selectedTable: DbmlDiagramTable | null;
  selectedRelationship: DbmlDiagramRelationship | null;
  readOnly: boolean;
  onUpdateTable: (prevId: string, next: DbmlDiagramTable) => string | null;
  onDeleteTable: (tableId: string) => void;
  onUpdateRelationship: (next: DbmlDiagramRelationship) => string | null;
  onDeleteRelationship: (relId: string) => void;
  onClose: () => void;
}

export function DbmlInspector({
  diagram,
  selectedTable,
  selectedRelationship,
  readOnly,
  onUpdateTable,
  onDeleteTable,
  onUpdateRelationship,
  onDeleteRelationship,
  onClose,
}: DbmlInspectorProps) {
  return (
    <aside
      className="w-80 shrink-0 overflow-y-auto border-l border-border bg-card p-3"
      aria-label="DBML inspector"
    >
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {selectedTable ? "Table" : "Relationship"}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector"
          className="rounded px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          ×
        </button>
      </div>
      {selectedTable ? (
        <TableForm
          key={selectedTable.id}
          table={selectedTable}
          readOnly={readOnly}
          onUpdateTable={onUpdateTable}
          onDeleteTable={onDeleteTable}
        />
      ) : selectedRelationship ? (
        <RelationshipForm
          diagram={diagram}
          rel={selectedRelationship}
          readOnly={readOnly}
          onUpdateRelationship={onUpdateRelationship}
          onDeleteRelationship={onDeleteRelationship}
        />
      ) : null}
    </aside>
  );
}

function TableForm({
  table,
  readOnly,
  onUpdateTable,
  onDeleteTable,
}: {
  table: DbmlDiagramTable;
  readOnly: boolean;
  onUpdateTable: (prevId: string, next: DbmlDiagramTable) => string | null;
  onDeleteTable: (tableId: string) => void;
}) {
  const [nameDraft, setNameDraft] = useState(table.name);
  const [schemaDraft, setSchemaDraft] = useState(table.schema ?? "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(table.name);
    setSchemaDraft(table.schema ?? "");
  }, [table.name, table.schema]);

  const applyTable = (next: DbmlDiagramTable): boolean => {
    const err = onUpdateTable(table.id, next);
    setError(err);
    return err === null;
  };

  const commitIdentity = (name: string, schema: string) => {
    if (!name.trim()) {
      setError("Table name is required");
      return;
    }
    const nextSchema = schema.trim() ? schema.trim() : null;
    applyTable({ ...table, name: name.trim(), schema: nextSchema });
  };

  const updateField = (field: DbmlDiagramField, patch: Partial<DbmlDiagramField>) => {
    applyTable({
      ...table,
      fields: table.fields.map((f) => (f.id === field.id ? { ...f, ...patch } : f)),
    });
  };

  const removeField = (field: DbmlDiagramField) => {
    applyTable({ ...table, fields: table.fields.filter((f) => f.id !== field.id) });
  };

  const addField = () => {
    const existing = new Set(table.fields.map((f) => f.name));
    let n = table.fields.length + 1;
    let name = `column_${n}`;
    while (existing.has(name)) name = `column_${++n}`;
    const nextId = tableKey(table);
    applyTable({
      ...table,
      fields: [
        ...table.fields,
        {
          id: `${nextId}.${name}`,
          name,
          type: "varchar",
          pk: false,
          unique: false,
          notNull: false,
          increment: false,
          note: null,
          defaultValue: null,
        },
      ],
    });
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="space-y-2">
        <div className="block">
          <span className="text-muted-foreground">Name</span>
          <Input
            className="mt-1 h-8 text-xs"
            value={nameDraft}
            disabled={readOnly}
            aria-label="Table name"
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => commitIdentity(nameDraft, schemaDraft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitIdentity(nameDraft, schemaDraft);
            }}
          />
        </div>
        <div className="block">
          <span className="text-muted-foreground">Schema</span>
          <Input
            className="mt-1 h-8 text-xs"
            value={schemaDraft}
            disabled={readOnly}
            aria-label="Table schema"
            placeholder="default"
            onChange={(e) => setSchemaDraft(e.target.value)}
            onBlur={() => commitIdentity(nameDraft, schemaDraft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitIdentity(nameDraft, schemaDraft);
            }}
          />
        </div>
        <div className="block">
          <span className="text-muted-foreground">Note</span>
          <textarea
            className="mt-1 min-h-16 w-full rounded-md border border-input bg-background px-3 py-1.5 font-sans text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-50"
            value={table.note ?? ""}
            disabled={readOnly}
            aria-label="Table note"
            onChange={(e) => {
              const v = e.target.value;
              applyTable({ ...table, note: v ? v : null });
            }}
          />
        </div>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="font-semibold uppercase tracking-wide text-muted-foreground">
            Fields
          </span>
          {!readOnly ? (
            <Button size="xs" variant="outline" onClick={addField}>
              Add field
            </Button>
          ) : null}
        </div>
        <div className="space-y-2">
          {table.fields.map((field) => (
            <div key={field.id} className="rounded-md border border-border p-2">
              <div className="flex gap-1">
                <Input
                  className="h-7 text-xs"
                  value={field.name}
                  disabled={readOnly}
                  aria-label="Field name"
                  onChange={(e) => updateField(field, { name: e.target.value })}
                />
                <Input
                  className="h-7 w-24 text-xs"
                  value={field.type}
                  disabled={readOnly}
                  aria-label="Field type"
                  onChange={(e) => updateField(field, { type: e.target.value })}
                />
                {!readOnly ? (
                  <button
                    type="button"
                    onClick={() => removeField(field)}
                    aria-label={`Remove field ${field.name}`}
                    className="shrink-0 rounded px-1.5 text-muted-foreground hover:bg-accent hover:text-destructive"
                  >
                    ×
                  </button>
                ) : null}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {(["pk", "unique", "notNull", "increment"] as const).map((flag) => (
                  <label key={flag} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={field[flag]}
                      disabled={readOnly}
                      onChange={(e) => updateField(field, { [flag]: e.target.checked })}
                    />
                    <span>{flag === "notNull" ? "not null" : flag}</span>
                  </label>
                ))}
              </div>
              <Input
                className="mt-1.5 h-7 text-xs"
                value={field.defaultValue ?? ""}
                disabled={readOnly}
                aria-label="Field default"
                placeholder="Default value (DBML expression)"
                onChange={(e) => {
                  const v = e.target.value;
                  updateField(field, { defaultValue: v ? v : null });
                }}
              />
            </div>
          ))}
        </div>
      </div>

      {!readOnly ? (
        <Button
          size="sm"
          variant="destructive"
          onClick={() => onDeleteTable(table.id)}
          className="w-full"
        >
          Delete table
        </Button>
      ) : null}
    </div>
  );
}

function RelationshipForm({
  diagram,
  rel,
  readOnly,
  onUpdateRelationship,
  onDeleteRelationship,
}: {
  diagram: DbmlFileBlob;
  rel: DbmlDiagramRelationship;
  readOnly: boolean;
  onUpdateRelationship: (next: DbmlDiagramRelationship) => string | null;
  onDeleteRelationship: (relId: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const tables = diagram.tables;
  const fieldsOf = (tableId: string) =>
    tables.find((t) => t.id === tableId)?.fields.map((f) => f.name) ?? [];
  const typeOf = (tableId: string, fieldName: string) =>
    tables.find((t) => t.id === tableId)?.fields.find((f) => f.name === fieldName)?.type;
  const currentError = relationshipTypeError(tables, rel.left, rel.right);

  const updateEnd = (side: "left" | "right", patch: Partial<DbmlDiagramRelationship["left"]>) => {
    const nextEnd = { ...rel[side], ...patch };
    if (patch.tableId !== undefined) {
      const tableId = patch.tableId;
      const fields = fieldsOf(tableId).filter((f) => f);
      const otherEnd = side === "left" ? rel.right : rel.left;
      const otherType = typeOf(otherEnd.tableId, otherEnd.fieldName);
      const exists = fields.includes(nextEnd.fieldName);
      const compatibleField = fields.find((f) => {
        const t = typeOf(tableId, f);
        return t !== undefined && otherType !== undefined && areDbmlTypesCompatible(t, otherType);
      });
      if (!exists || (compatibleField && !fields.includes(nextEnd.fieldName))) {
        nextEnd.fieldName = compatibleField ?? fields[0] ?? "";
      }
    }
    setError(onUpdateRelationship({ ...rel, [side]: nextEnd }));
  };

  const endFields = (side: "left" | "right") => {
    const fields = fieldsOf(rel[side].tableId);
    return fields.includes(rel[side].fieldName) || !rel[side].fieldName
      ? fields
      : [rel[side].fieldName, ...fields];
  };

  return (
    <div className="space-y-3 text-xs">
      {(["left", "right"] as const).map((side) => (
        <div key={side} className="space-y-1.5 rounded-md border border-border p-2">
          <div className="font-semibold uppercase tracking-wide text-muted-foreground">
            {side === "left" ? "Left (from)" : "Right (to)"}
          </div>
          <label className="block">
            <span className="text-muted-foreground">Table</span>
            <select
              className="mt-1 h-7 w-full rounded-md border border-input bg-background px-2 text-xs disabled:opacity-50"
              value={rel[side].tableId}
              disabled={readOnly}
              aria-label={`${side} table`}
              onChange={(e) => updateEnd(side, { tableId: e.target.value })}
            >
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-muted-foreground">Field</span>
            <select
              className="mt-1 h-7 w-full rounded-md border border-input bg-background px-2 text-xs disabled:opacity-50"
              value={rel[side].fieldName}
              disabled={readOnly}
              aria-label={`${side} field`}
              onChange={(e) => updateEnd(side, { fieldName: e.target.value })}
            >
              {endFields(side).map((f) => {
                const type = typeOf(rel[side].tableId, f);
                return (
                  <option key={f} value={f}>
                    {type ? `${f} (${type})` : f}
                  </option>
                );
              })}
            </select>
          </label>
          <label className="block">
            <span className="text-muted-foreground">Cardinality</span>
            <select
              className="mt-1 h-7 w-full rounded-md border border-input bg-background px-2 text-xs disabled:opacity-50"
              value={rel[side].cardinality}
              disabled={readOnly}
              aria-label={`${side} cardinality`}
              onChange={(e) => updateEnd(side, { cardinality: e.target.value })}
            >
              {!CARDINALITY_OPTIONS.includes(
                rel[side].cardinality as (typeof CARDINALITY_OPTIONS)[number],
              ) ? (
                <option value={rel[side].cardinality}>{rel[side].cardinality}</option>
              ) : null}
              {CARDINALITY_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        </div>
      ))}
      {(error ?? currentError) ? (
        <p role="alert" className="text-destructive">
          {error ?? currentError}
        </p>
      ) : null}
      {!readOnly ? (
        <Button
          size="sm"
          variant="destructive"
          onClick={() => onDeleteRelationship(rel.id)}
          className="w-full"
        >
          Delete relationship
        </Button>
      ) : null}
    </div>
  );
}
