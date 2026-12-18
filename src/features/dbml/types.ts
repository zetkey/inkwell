import type {
  DbmlDiagramEnum,
  DbmlDiagramField,
  DbmlDiagramIndex,
  DbmlDiagramRelationship,
  DbmlDiagramTable,
  DbmlFileBlob,
} from "@/lib/api/client";

export type {
  DbmlDiagramEnum,
  DbmlDiagramField,
  DbmlDiagramIndex,
  DbmlDiagramRelationship,
  DbmlDiagramTable,
  DbmlFileBlob,
};

export function emptyDbmlBlob(): DbmlFileBlob {
  return {
    kind: "dbml",
    format: "dbml-diagram-v1",
    tables: [],
    relationships: [],
    enums: [],
    source: "",
  };
}
