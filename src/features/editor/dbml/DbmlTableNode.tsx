import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import type { DbmlDiagramTable } from "@/lib/api/client";
import { cn } from "@/lib/utils";

export type DbmlTableNodeData = {
  table: DbmlDiagramTable;
  readOnly?: boolean;
};

export type DbmlTableNodeType = Node<DbmlTableNodeData, "table">;

export function DbmlTableNode({ data, selected }: NodeProps<DbmlTableNodeType>) {
  const { table, readOnly } = data;
  const label = table.schema ? `${table.schema}.${table.name}` : table.name;
  return (
    <div
      className={cn(
        "min-w-[220px] rounded-lg border bg-card text-card-foreground shadow-sm",
        selected ? "border-primary ring-2 ring-ring/30" : "border-border",
      )}
    >
      {table.color ? (
        <div className="h-1.5 rounded-t-lg" style={{ backgroundColor: table.color }} />
      ) : null}
      <div className="border-b border-border px-3 py-2 font-mono text-xs font-semibold">
        {label}
      </div>
      <div className="divide-y divide-border/60">
        {table.fields.map((field) => (
          <div
            key={field.id}
            className="relative flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
          >
            <Handle
              type="target"
              position={Position.Left}
              id={`${field.name}:in`}
              isConnectable={!readOnly}
              className="!size-2 !border-0 !bg-primary/60"
            />
            <span className="flex min-w-0 items-center gap-1 font-mono">
              <span className="truncate">{field.name}</span>
              <span className="text-muted-foreground">{field.type}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {field.pk ? <Badge>PK</Badge> : null}
              {field.unique ? <Badge>UQ</Badge> : null}
              {field.notNull ? <Badge>NN</Badge> : null}
            </span>
            <Handle
              type="source"
              position={Position.Right}
              id={`${field.name}:out`}
              isConnectable={!readOnly}
              className="!size-2 !border-0 !bg-primary/60"
            />
          </div>
        ))}
        {table.fields.length === 0 ? (
          <div className="px-3 py-2 text-xs text-muted-foreground">No fields</div>
        ) : null}
      </div>
      {table.note ? (
        <div className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
          {table.note}
        </div>
      ) : null}
    </div>
  );
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] leading-none text-accent-foreground">
      {children}
    </span>
  );
}
