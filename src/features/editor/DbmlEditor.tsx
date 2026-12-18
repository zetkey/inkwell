import {
  applyNodeChanges,
  Background,
  type Connection,
  Controls,
  type Edge,
  MarkerType,
  MiniMap,
  type NodeChange,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { autoLayoutDiagram } from "@/features/dbml/layout";
import { parseDbmlToDiagram } from "@/features/dbml/parse";
import { relationshipTypeError } from "@/features/dbml/relationship";
import { hashText } from "@/features/dbml/serialize";
import { DBML_TEMPLATES, type DbmlTemplate } from "@/features/dbml/templates";
import type { DbmlDiagramTable } from "@/features/dbml/types";
import { type DbmlFileBlob, emptyDbmlBlob } from "@/features/dbml/types";
import type { FileBlob, LoadedFile } from "@/lib/api/client";
import { shouldIgnoreHotkeyTarget } from "@/lib/commands/useGlobalHotkeys";
import { useTheme } from "@/lib/theme";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { DbmlInspector } from "./dbml/DbmlInspector";
import { DbmlTableNode, type DbmlTableNodeType } from "./dbml/DbmlTableNode";
import {
  addRelationship,
  createTable,
  deleteRelationship,
  deleteTable,
  duplicateTable,
  moveTable,
  pasteTable,
  updateRelationship,
  updateTable,
} from "./dbml/mutations";
import type { EditorExporter, EditorHeaderBridge, RenderEditorHeader } from "./editorHeaderBridge";
import { LeaveConfirmDialog } from "./lifecycle/LeaveConfirmDialog";
import { useLeaveConfirm } from "./lifecycle/useLeaveConfirm";
import { useSaveLifecycle } from "./lifecycle/useSaveLifecycle";
import { CodeMirrorEditor } from "./markdown/CodeMirrorEditor";
import { downloadText, exportBaseName } from "./shared/exportFile";
import { SplitDivider } from "./static-site/SplitDivider";

export interface DbmlEditorProps {
  loaded: LoadedFile;
  save: (version: number, blob: FileBlob) => Promise<{ version: number }>;
  onConflict?: () => void;
  renderHeader?: RenderEditorHeader;
}

const NODE_TYPES = { table: DbmlTableNode };

function readInitialDbmlBlob(loaded: LoadedFile): DbmlFileBlob {
  return loaded.blob.kind === "dbml" ? loaded.blob : emptyDbmlBlob();
}

function edgeIdFor(relId: string) {
  return relId;
}

type Mode = "diagram" | "dbml" | "split";

export default function DbmlEditor({ loaded, save, onConflict, renderHeader }: DbmlEditorProps) {
  const readOnly = loaded.permission !== "write";
  const { resolved } = useTheme();
  const initialBlob = useMemo(() => readInitialDbmlBlob(loaded), [loaded]);

  const [diagram, setDiagram] = useState<DbmlFileBlob>(initialBlob);
  const diagramRef = useRef(diagram);
  diagramRef.current = diagram;

  const [sourceDraft, setSourceDraft] = useState(initialBlob.source);
  const sourceDraftRef = useRef(initialBlob.source);
  sourceDraftRef.current = sourceDraft;

  const wide = useMediaQuery("(min-width: 1100px)");
  const [mode, setMode] = useState<Mode>("diagram");
  const effMode: Mode = mode === "split" && !wide ? "diagram" : mode;
  const [splitPct, setSplitPct] = useState(50);
  const splitRef = useRef<HTMLDivElement>(null);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(null);
  const [selectedTableIds, setSelectedTableIds] = useState<string[]>([]);
  const [selectedRelationshipIds, setSelectedRelationshipIds] = useState<string[]>([]);
  const selectedTableIdsRef = useRef<string[]>([]);
  const selectedRelationshipIdsRef = useRef<string[]>([]);
  const clipboardRef = useRef<DbmlDiagramTable[]>([]);
  const pasteCountRef = useRef(0);
  const pastRef = useRef<DbmlFileBlob[]>([]);
  const futureRef = useRef<DbmlFileBlob[]>([]);
  const flowRef = useRef<ReactFlowInstance<DbmlTableNodeType, Edge> | null>(null);
  const [pendingTemplate, setPendingTemplate] = useState<DbmlTemplate | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const sourceErrorRef = useRef<string | null>(null);
  const sourcePendingRef = useRef(false);
  const parseTimerRef = useRef<number | null>(null);
  const loadedVersionRef = useRef(loaded.meta.version);
  loadedVersionRef.current = loaded.meta.version;

  const cancelParseTimer = useCallback(() => {
    if (parseTimerRef.current !== null) {
      window.clearTimeout(parseTimerRef.current);
      parseTimerRef.current = null;
    }
  }, []);

  const parseSourceSync = useCallback(
    (draft: string): boolean => {
      cancelParseTimer();
      sourcePendingRef.current = false;
      try {
        const parsed = parseDbmlToDiagram(draft, { tables: diagramRef.current.tables });
        const next: DbmlFileBlob = {
          kind: "dbml",
          format: "dbml-diagram-v1",
          ...parsed,
          source: draft,
        };
        diagramRef.current = next;
        pastRef.current = [];
        futureRef.current = [];
        setDiagram(next);
        sourceErrorRef.current = null;
        setSourceError(null);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Invalid DBML";
        sourceErrorRef.current = message;
        setSourceError(message);
        return false;
      }
    },
    [cancelParseTimer],
  );

  const lifecycle = useSaveLifecycle<FileBlob>({
    initialVersion: loaded.meta.version,
    initialFingerprint: hashText(JSON.stringify(initialBlob)),
    readOnly,
    transport: {
      save: async (version) => {
        if (sourcePendingRef.current) parseSourceSync(sourceDraftRef.current);
        if (sourceErrorRef.current) throw new Error(sourceErrorRef.current);
        return save(version, diagramRef.current);
      },
    },
    getLatest: () => {
      if (sourceErrorRef.current) {
        return {
          fp: `invalid:${hashText(sourceDraftRef.current)}`,
          blob: diagramRef.current,
        };
      }
      if (sourcePendingRef.current) {
        return {
          fp: `pending:${hashText(sourceDraftRef.current)}`,
          blob: diagramRef.current,
        };
      }
      return { fp: hashText(JSON.stringify(diagramRef.current)), blob: diagramRef.current };
    },
    onConflict,
  });

  const lifecycleRef = useRef(lifecycle);
  lifecycleRef.current = lifecycle;
  // Reset only when a *different* blob is loaded: the parent keeps the
  // previous blob reference across its own saves, so a save never
  // re-baselines the editor and swallows the next edit.
  const initialBlobRef = useMemo(
    () => (loaded.blob.kind === "dbml" ? loaded.blob : emptyDbmlBlob()),
    [loaded.blob],
  );

  useEffect(() => {
    cancelParseTimer();
    const nextInitial = initialBlobRef;
    diagramRef.current = nextInitial;
    sourceDraftRef.current = nextInitial.source;
    sourceErrorRef.current = null;
    sourcePendingRef.current = false;
    setDiagram(nextInitial);
    setSourceDraft(nextInitial.source);
    setSourceError(null);
    setSelectedTableId(null);
    setSelectedRelationshipId(null);
    setSelectedTableIds([]);
    setSelectedRelationshipIds([]);
    selectedTableIdsRef.current = [];
    selectedRelationshipIdsRef.current = [];
    pastRef.current = [];
    futureRef.current = [];
    lifecycleRef.current.reset(loadedVersionRef.current, hashText(JSON.stringify(nextInitial)));
  }, [initialBlobRef, cancelParseTimer]);

  const restoreDiagram = useCallback(
    (next: DbmlFileBlob, recordHistory: boolean) => {
      cancelParseTimer();
      sourcePendingRef.current = false;
      sourceErrorRef.current = null;
      setSourceError(null);
      if (recordHistory && next !== diagramRef.current) {
        pastRef.current.push(diagramRef.current);
        if (pastRef.current.length > 100) pastRef.current.shift();
        futureRef.current = [];
      }
      diagramRef.current = next;
      sourceDraftRef.current = next.source;
      setDiagram(next);
      setSourceDraft(next.source);
      lifecycleRef.current.notifyChange();
    },
    [cancelParseTimer],
  );

  const commitDiagram = useCallback(
    (next: DbmlFileBlob) => restoreDiagram(next, true),
    [restoreDiagram],
  );

  const handleSourceChange = useCallback(
    (draft: string) => {
      setSourceDraft(draft);
      sourceDraftRef.current = draft;
      sourcePendingRef.current = true;
      cancelParseTimer();
      parseTimerRef.current = window.setTimeout(() => {
        parseTimerRef.current = null;
        parseSourceSync(draft);
      }, 400);
      lifecycleRef.current.notifyChange();
    },
    [cancelParseTimer, parseSourceSync],
  );

  const handleModeChange = useCallback(
    (next: Mode) => {
      if (next === mode) return;
      if (mode === "dbml" && next === "diagram") {
        if (!parseSourceSync(sourceDraftRef.current)) return;
      }
      setMode(next);
    },
    [mode, parseSourceSync],
  );

  // ── React Flow nodes/edges ───────────────────────────────────────────
  const [nodes, setNodes] = useState<DbmlTableNodeType[]>([]);
  useEffect(() => {
    setNodes(
      diagram.tables.map((table) => ({
        id: table.id,
        type: "table" as const,
        position: { x: table.x, y: table.y },
        selected: selectedTableIdsRef.current.includes(table.id),
        data: { table, readOnly },
      })),
    );
  }, [diagram.tables, readOnly]);

  const edges = useMemo<Edge[]>(
    () =>
      diagram.relationships
        .filter(
          (rel) =>
            diagram.tables.some((t) => t.id === rel.left.tableId) &&
            diagram.tables.some((t) => t.id === rel.right.tableId),
        )
        .map((rel) => ({
          id: edgeIdFor(rel.id),
          source: rel.left.tableId,
          target: rel.right.tableId,
          sourceHandle: `${rel.left.fieldName}:out`,
          targetHandle: `${rel.right.fieldName}:in`,
          label: `${rel.left.cardinality} → ${rel.right.cardinality}`,
          selected: selectedRelationshipIds.includes(rel.id) || rel.id === selectedRelationshipId,
          markerEnd: { type: MarkerType.ArrowClosed },
        })),
    [diagram.relationships, diagram.tables, selectedRelationshipId, selectedRelationshipIds],
  );

  const onNodesChange = useCallback((changes: NodeChange<DbmlTableNodeType>[]) => {
    setNodes((prev) => applyNodeChanges(changes, prev));
  }, []);

  const onSelectionChange = useCallback(
    ({ nodes: selNodes, edges: selEdges }: { nodes: DbmlTableNodeType[]; edges: Edge[] }) => {
      const nextTableIds = selNodes.map((n) => n.id);
      const nextRelIds = selEdges.map((e) => e.id);
      const same = (a: string[], b: string[]) =>
        a.length === b.length && a.every((v, i) => v === b[i]);
      if (!same(selectedTableIdsRef.current, nextTableIds)) {
        selectedTableIdsRef.current = nextTableIds;
        setSelectedTableIds(nextTableIds);
      }
      if (!same(selectedRelationshipIdsRef.current, nextRelIds)) {
        selectedRelationshipIdsRef.current = nextRelIds;
        setSelectedRelationshipIds(nextRelIds);
      }
      const singleTable = selNodes.length === 1 ? selNodes[0].id : null;
      const singleRel = selEdges.length === 1 ? selEdges[0].id : null;
      setSelectedTableId((prev) => (prev === singleTable ? prev : singleTable));
      setSelectedRelationshipId((prev) => (prev === singleRel ? prev : singleRel));
    },
    [],
  );

  const onNodeDragStop = useCallback(
    (_event: React.MouseEvent, node: DbmlTableNodeType) => {
      const current = diagramRef.current;
      const table = current.tables.find((t) => t.id === node.id);
      if (!table) return;
      const x = Math.round(node.position.x);
      const y = Math.round(node.position.y);
      if (table.x === x && table.y === y) return;
      commitDiagram(moveTable(current, node.id, x, y));
    },
    [commitDiagram],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (readOnly) return;
      const { source, target, sourceHandle, targetHandle } = connection;
      if (!source || !target || !sourceHandle || !targetHandle) return;
      const leftField = sourceHandle.endsWith(":out") ? sourceHandle.slice(0, -4) : sourceHandle;
      const rightField = targetHandle.endsWith(":in") ? targetHandle.slice(0, -3) : targetHandle;
      const typeError = relationshipTypeError(
        diagramRef.current.tables,
        { tableId: source, fieldName: leftField },
        { tableId: target, fieldName: rightField },
      );
      if (typeError) {
        toast.error(typeError);
        return;
      }
      const next = addRelationship(
        diagramRef.current,
        { tableId: source, fieldName: leftField, cardinality: "*" },
        { tableId: target, fieldName: rightField, cardinality: "1" },
      );
      if (next !== diagramRef.current) commitDiagram(next);
    },
    [commitDiagram, readOnly],
  );

  const selectedTable = selectedTableId
    ? (diagram.tables.find((t) => t.id === selectedTableId) ?? null)
    : null;
  const selectedRelationship = selectedRelationshipId
    ? (diagram.relationships.find((r) => r.id === selectedRelationshipId) ?? null)
    : null;

  const handleUpdateTable = useCallback(
    (prevId: string, nextTable: (typeof diagram.tables)[number]): string | null => {
      const result = updateTable(diagramRef.current, prevId, nextTable);
      if ("error" in result) return result.error;
      if (prevId !== nextTable.id) {
        selectedTableIdsRef.current = selectedTableIdsRef.current.map((id) =>
          id === prevId ? nextTable.id : id,
        );
        setSelectedTableIds(selectedTableIdsRef.current);
      }
      commitDiagram(result.diagram);
      setSelectedTableId(nextTable.id === prevId ? prevId : nextTable.id);
      return null;
    },
    [commitDiagram],
  );

  const clearSelection = useCallback(() => {
    setSelectedTableId(null);
    setSelectedRelationshipId(null);
    setSelectedTableIds([]);
    setSelectedRelationshipIds([]);
    selectedTableIdsRef.current = [];
    selectedRelationshipIdsRef.current = [];
    setNodes((prev) =>
      prev.some((n) => n.selected) ? prev.map((n) => ({ ...n, selected: false })) : prev,
    );
  }, []);

  const selectedTableIdsNow = useCallback(() => {
    if (selectedTableIds.length) return selectedTableIds;
    return selectedTableId ? [selectedTableId] : [];
  }, [selectedTableId, selectedTableIds]);

  const selectedRelationshipIdsNow = useCallback(() => {
    if (selectedRelationshipIds.length) return selectedRelationshipIds;
    return selectedRelationshipId ? [selectedRelationshipId] : [];
  }, [selectedRelationshipId, selectedRelationshipIds]);

  const copySelection = useCallback((): boolean => {
    const ids = selectedTableIdsNow();
    const tables = ids
      .map((id) => diagramRef.current.tables.find((t) => t.id === id))
      .filter((t): t is DbmlDiagramTable => t !== undefined);
    if (!tables.length) return false;
    clipboardRef.current = tables;
    pasteCountRef.current = 0;
    return true;
  }, [selectedTableIdsNow]);

  const deleteSelection = useCallback((): boolean => {
    if (readOnly) return false;
    const tableIds = selectedTableIdsNow();
    const relIds = selectedRelationshipIdsNow();
    if (!tableIds.length && !relIds.length) return false;
    let next = diagramRef.current;
    for (const id of tableIds) next = deleteTable(next, id);
    for (const id of relIds) next = deleteRelationship(next, id);
    commitDiagram(next);
    clearSelection();
    return true;
  }, [clearSelection, commitDiagram, readOnly, selectedRelationshipIdsNow, selectedTableIdsNow]);

  const pasteClipboard = useCallback((): boolean => {
    if (readOnly || clipboardRef.current.length === 0) return false;
    pasteCountRef.current += 1;
    const offset = 40 * pasteCountRef.current;
    let next = diagramRef.current;
    const newIds: string[] = [];
    for (const source of clipboardRef.current) {
      const result = pasteTable(next, source, offset);
      next = result.diagram;
      newIds.push(result.tableId);
    }
    selectedTableIdsRef.current = newIds;
    selectedRelationshipIdsRef.current = [];
    commitDiagram(next);
    setSelectedTableIds(newIds);
    setSelectedTableId(newIds.length === 1 ? newIds[0] : null);
    setSelectedRelationshipId(null);
    setSelectedRelationshipIds([]);
    return true;
  }, [commitDiagram, readOnly]);

  const cutSelection = useCallback((): boolean => {
    if (!copySelection()) return false;
    deleteSelection();
    return true;
  }, [copySelection, deleteSelection]);

  const duplicateSelection = useCallback((): boolean => {
    if (readOnly) return false;
    const ids = selectedTableIdsNow();
    if (!ids.length) return false;
    let next = diagramRef.current;
    const newIds: string[] = [];
    for (const id of ids) {
      const result = duplicateTable(next, id);
      if (!result) continue;
      next = result.diagram;
      newIds.push(result.tableId);
    }
    if (!newIds.length) return false;
    selectedTableIdsRef.current = newIds;
    selectedRelationshipIdsRef.current = [];
    commitDiagram(next);
    setSelectedTableIds(newIds);
    setSelectedTableId(newIds.length === 1 ? newIds[0] : null);
    setSelectedRelationshipId(null);
    setSelectedRelationshipIds([]);
    return true;
  }, [commitDiagram, readOnly, selectedTableIdsNow]);

  const undo = useCallback((): boolean => {
    if (readOnly) return false;
    const prev = pastRef.current.pop();
    if (!prev) return false;
    futureRef.current.push(diagramRef.current);
    restoreDiagram(prev, false);
    clearSelection();
    return true;
  }, [clearSelection, readOnly, restoreDiagram]);

  const redo = useCallback((): boolean => {
    if (readOnly) return false;
    const next = futureRef.current.pop();
    if (!next) return false;
    pastRef.current.push(diagramRef.current);
    restoreDiagram(next, false);
    clearSelection();
    return true;
  }, [clearSelection, readOnly, restoreDiagram]);

  const selectAll = useCallback(() => {
    const tableIds = diagramRef.current.tables.map((t) => t.id);
    const relIds = diagramRef.current.relationships.map((r) => r.id);
    selectedTableIdsRef.current = tableIds;
    selectedRelationshipIdsRef.current = relIds;
    setSelectedTableIds(tableIds);
    setSelectedRelationshipIds(relIds);
    setSelectedTableId(null);
    setSelectedRelationshipId(null);
    setNodes((prev) => prev.map((n) => ({ ...n, selected: true })));
  }, []);

  const handleDeleteTable = useCallback(
    (tableId: string) => {
      commitDiagram(deleteTable(diagramRef.current, tableId));
      clearSelection();
    },
    [clearSelection, commitDiagram],
  );

  const handleAddTable = useCallback(() => {
    const { diagram: next, tableId } = createTable(diagramRef.current);
    selectedTableIdsRef.current = [tableId];
    selectedRelationshipIdsRef.current = [];
    commitDiagram(next);
    setSelectedTableId(tableId);
    setSelectedRelationshipId(null);
    setSelectedTableIds([tableId]);
    setSelectedRelationshipIds([]);
  }, [commitDiagram]);

  const fitDiagram = useCallback(() => {
    window.setTimeout(() => {
      void flowRef.current?.fitView({ padding: 0.2 });
    }, 60);
  }, []);

  const handleAutoLayout = useCallback(() => {
    if (readOnly) return;
    if (sourcePendingRef.current && !parseSourceSync(sourceDraftRef.current)) {
      toast.error("Fix the DBML source before auto layout");
      return;
    }
    const next = autoLayoutDiagram(diagramRef.current);
    if (next === diagramRef.current) return;
    commitDiagram(next);
    fitDiagram();
  }, [commitDiagram, fitDiagram, parseSourceSync, readOnly]);

  const applyTemplate = useCallback(
    (template: DbmlTemplate) => {
      try {
        const parsed = parseDbmlToDiagram(template.source);
        const blob: DbmlFileBlob = {
          kind: "dbml",
          format: "dbml-diagram-v1",
          ...parsed,
        };
        commitDiagram(autoLayoutDiagram(blob));
        clearSelection();
        fitDiagram();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Template is invalid");
      }
    },
    [clearSelection, commitDiagram, fitDiagram],
  );

  const requestTemplate = useCallback(
    (template: DbmlTemplate) => {
      if (readOnly) return;
      const current = diagramRef.current;
      const isEmpty =
        current.tables.length === 0 &&
        current.relationships.length === 0 &&
        current.enums.length === 0;
      if (isEmpty) applyTemplate(template);
      else setPendingTemplate(template);
    },
    [applyTemplate, readOnly],
  );

  const hotkeysRef = useRef({
    mode,
    effMode,
    readOnly,
    copySelection,
    cutSelection,
    deleteSelection,
    pasteClipboard,
    duplicateSelection,
    undo,
    redo,
    selectAll,
  });
  hotkeysRef.current = {
    mode,
    effMode,
    readOnly,
    copySelection,
    cutSelection,
    deleteSelection,
    pasteClipboard,
    duplicateSelection,
    undo,
    redo,
    selectAll,
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const h = hotkeysRef.current;
      if (h.effMode === "dbml") return;
      if (shouldIgnoreHotkeyTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey) {
        if (key === "c" && !e.shiftKey) {
          if (h.copySelection()) e.preventDefault();
          return;
        }
        if (key === "x" && !e.shiftKey) {
          if (h.cutSelection()) e.preventDefault();
          return;
        }
        if (key === "v" && !e.shiftKey) {
          if (h.pasteClipboard()) e.preventDefault();
          return;
        }
        if (key === "d" && !e.shiftKey) {
          if (h.duplicateSelection()) e.preventDefault();
          return;
        }
        if (key === "a" && !e.shiftKey) {
          e.preventDefault();
          h.selectAll();
          return;
        }
        if (key === "z") {
          if (e.shiftKey ? h.redo() : h.undo()) e.preventDefault();
          return;
        }
        if (key === "y" && !e.shiftKey) {
          if (h.redo()) e.preventDefault();
          return;
        }
        return;
      }
      if (mod || e.altKey) return;
      if (key === "delete" || key === "backspace") {
        if (h.deleteSelection()) e.preventDefault();
      } else if (key === "escape") {
        setSelectedTableId(null);
        setSelectedRelationshipId(null);
        setSelectedTableIds([]);
        setSelectedRelationshipIds([]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveNowWrapped = useCallback(async () => {
    if (sourcePendingRef.current) parseSourceSync(sourceDraftRef.current);
    return lifecycleRef.current.saveNow();
  }, [parseSourceSync]);

  const discard = useCallback(() => {
    cancelParseTimer();
    sourcePendingRef.current = false;
    sourceErrorRef.current = null;
    setSourceError(null);
    lifecycleRef.current.discardPendingLocalWork();
    const reset = readInitialDbmlBlob(loaded);
    diagramRef.current = reset;
    sourceDraftRef.current = reset.source;
    setDiagram(reset);
    setSourceDraft(reset.source);
    setSelectedTableId(null);
    setSelectedRelationshipId(null);
  }, [cancelParseTimer, loaded]);

  const leave = useLeaveConfirm({
    isDirty:
      !readOnly && (lifecycle.isDirty || sourceError !== null || sourceDraft !== diagram.source),
    saveNow: saveNowWrapped,
    discardPendingLocalWork: discard,
    errorMessage: sourceError ?? lifecycle.errorMessage,
  });

  const exporters = useMemo<EditorExporter[]>(
    () => [
      {
        id: "dbml",
        label: ".dbml",
        hint: "DBML schema source",
        run: () =>
          downloadText(
            sourceDraftRef.current,
            `${exportBaseName(loaded.meta.name)}.dbml`,
            "text/plain",
          ),
      },
    ],
    [loaded.meta.name],
  );

  const bridge = useMemo<EditorHeaderBridge>(
    () => ({
      status: readOnly ? null : sourceError ? "error" : lifecycle.status,
      errorMessage: sourceError ?? lifecycle.errorMessage,
      saveNow: readOnly ? null : saveNowWrapped,
      flush: saveNowWrapped,
      discard,
      requestLeave: leave.requestLeave,
      exporters,
      toolbar: (
        <div className="flex items-center gap-2">
          <Segmented
            value={mode}
            onChange={handleModeChange}
            ariaLabel="Editor mode"
            options={[
              { value: "diagram", label: "Diagram" },
              { value: "dbml", label: "DBML" },
              ...(wide ? [{ value: "split" as const, label: "Split" }] : []),
            ]}
          />
          {!readOnly && effMode !== "dbml" ? (
            <>
              <Button size="sm" variant="outline" onClick={handleAddTable}>
                Add table
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleAutoLayout}
                disabled={diagram.tables.length === 0}
              >
                Auto layout
              </Button>
            </>
          ) : null}
          {!readOnly ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button size="sm" variant="outline" aria-label="Insert template" />}
              >
                Templates
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-60">
                <DropdownMenuLabel>Start from a template</DropdownMenuLabel>
                {DBML_TEMPLATES.map((template) => (
                  <DropdownMenuItem key={template.id} onClick={() => requestTemplate(template)}>
                    <div className="flex flex-col gap-0.5">
                      <span>{template.name}</span>
                      <span className="text-xs text-muted-foreground">{template.description}</span>
                    </div>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ),
    }),
    [
      readOnly,
      sourceError,
      lifecycle.status,
      lifecycle.errorMessage,
      saveNowWrapped,
      discard,
      leave.requestLeave,
      exporters,
      mode,
      effMode,
      wide,
      diagram.tables.length,
      handleModeChange,
      handleAddTable,
      handleAutoLayout,
      requestTemplate,
    ],
  );

  useEffect(() => () => cancelParseTimer(), [cancelParseTimer]);

  const sourcePane = (
    <div className="h-full min-h-0">
      <CodeMirrorEditor
        value={sourceDraft}
        onChange={handleSourceChange}
        readOnly={readOnly}
        dark={resolved === "dark"}
        fontFamily="JetBrains Mono Variable, ui-monospace, monospace"
        language="dbml"
        ariaLabel="DBML source editor"
      />
    </div>
  );

  const diagramPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      <div className="relative min-w-0 flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onConnect={onConnect}
          onInit={(instance) => {
            flowRef.current = instance;
          }}
          onSelectionChange={onSelectionChange}
          onNodeClick={(_, node) => {
            setSelectedTableId(node.id);
            setSelectedRelationshipId(null);
          }}
          onEdgeClick={(_, edge) => {
            setSelectedRelationshipId(edge.id);
            setSelectedTableId(null);
          }}
          onPaneClick={clearSelection}
          deleteKeyCode={null}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          elementsSelectable
          fitView
        >
          <Background />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </div>
      {selectedTable || selectedRelationship ? (
        <DbmlInspector
          diagram={diagram}
          selectedTable={selectedTable}
          selectedRelationship={selectedRelationship}
          readOnly={readOnly}
          onUpdateTable={handleUpdateTable}
          onDeleteTable={handleDeleteTable}
          onUpdateRelationship={(next) => {
            const current = diagramRef.current;
            const typeError = relationshipTypeError(current.tables, next.left, next.right);
            if (typeError) return typeError;
            commitDiagram(updateRelationship(current, next));
            return null;
          }}
          onDeleteRelationship={(relId) => {
            selectedRelationshipIdsRef.current = selectedRelationshipIdsRef.current.filter(
              (id) => id !== relId,
            );
            setSelectedRelationshipIds(selectedRelationshipIdsRef.current);
            commitDiagram(deleteRelationship(diagramRef.current, relId));
            setSelectedRelationshipId(null);
          }}
          onClose={clearSelection}
        />
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full w-full flex-col">
      {renderHeader?.(bridge)}
      {sourceError ? (
        <div
          role="alert"
          className="border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          {sourceError}
        </div>
      ) : null}
      {effMode === "dbml" ? (
        <div className="min-h-0 flex-1">{sourcePane}</div>
      ) : effMode === "split" ? (
        <div ref={splitRef} className="flex min-h-0 min-w-0 flex-1">
          <div className="min-h-0 min-w-0 shrink-0" style={{ width: `${splitPct}%` }}>
            {sourcePane}
          </div>
          <SplitDivider
            value={splitPct}
            onChange={setSplitPct}
            containerRef={splitRef}
            ariaLabel="Resize DBML source and diagram panes"
          />
          <div className="min-h-0 min-w-0 flex-1">{diagramPane}</div>
        </div>
      ) : (
        diagramPane
      )}
      <LeaveConfirmDialog
        open={leave.open}
        busy={leave.busy}
        errorMessage={leave.errorMessage}
        onOpenChange={leave.onOpenChange}
        onDiscard={leave.discard}
        onSaveAndLeave={() => void leave.saveAndLeave()}
      />
      <ConfirmDialog
        open={pendingTemplate !== null}
        onOpenChange={(open) => {
          if (!open) setPendingTemplate(null);
        }}
        title={`Use the ${pendingTemplate?.name ?? ""} template?`}
        description="This replaces the current tables, relationships and DBML source. You can undo the change afterward."
        confirmLabel="Use template"
        onConfirm={() => {
          const template = pendingTemplate;
          setPendingTemplate(null);
          if (template) applyTemplate(template);
        }}
      />
    </div>
  );
}
