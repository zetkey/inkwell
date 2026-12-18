import { StreamLanguage, type StreamParser, StringStream } from "@codemirror/language";

const DBML_KEYWORDS = new Set([
  "table",
  "ref",
  "enum",
  "project",
  "note",
  "indexes",
  "tablegroup",
  "tablepartial",
  "as",
  "pk",
  "unique",
  "not",
  "null",
  "increment",
  "default",
  "color",
  "headercolor",
  "name",
  "type",
  "using",
  "btree",
  "hash",
  "gin",
  "gist",
  "spgist",
  "brin",
  "on",
  "delete",
  "update",
  "cascade",
  "restrict",
  "set",
  "primary",
  "key",
  "foreign",
  "references",
  "check",
  "schema",
  "view",
  "partial",
  "inject",
  "include",
  "true",
  "false",
]);

const DBML_TYPES = new Set([
  "integer",
  "int",
  "int2",
  "int4",
  "int8",
  "smallint",
  "bigint",
  "serial",
  "bigserial",
  "smallserial",
  "varchar",
  "char",
  "character",
  "text",
  "boolean",
  "bool",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "timetz",
  "numeric",
  "decimal",
  "real",
  "float",
  "double",
  "precision",
  "uuid",
  "json",
  "jsonb",
  "bytea",
  "blob",
  "binary",
  "money",
  "inet",
  "cidr",
  "xml",
  "citext",
  "interval",
]);

interface DbmlState {
  blockComment: boolean;
  tripleString: boolean;
}

const dbmlStreamParser: StreamParser<DbmlState> = {
  name: "dbml",
  startState: () => ({ blockComment: false, tripleString: false }),
  token(stream, state) {
    if (state.blockComment) {
      if (stream.skipTo("*/")) {
        stream.match("*/");
        state.blockComment = false;
      } else {
        stream.skipToEnd();
      }
      return "comment";
    }

    if (state.tripleString) {
      if (stream.skipTo("'''")) {
        stream.match("'''");
        state.tripleString = false;
      } else {
        stream.skipToEnd();
      }
      return "string";
    }

    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      state.blockComment = true;
      return "comment";
    }
    if (stream.match("'''")) {
      state.tripleString = true;
      return "string";
    }

    const quote = stream.peek();
    if (quote === "'" || quote === '"') {
      stream.next();
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === "\\") {
          stream.next();
          continue;
        }
        if (ch === quote) break;
      }
      return quote === '"' ? "variableName" : "string";
    }

    if (stream.match(/^-?(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/)) {
      return "number";
    }

    if (stream.match(/^[A-Za-z_][\w$]*/)) {
      const word = stream.current().toLowerCase();
      if (DBML_KEYWORDS.has(word)) return "keyword";
      if (DBML_TYPES.has(word)) return "typeName";
      return "variableName";
    }

    if (stream.match(/^[{}[\]().,:;]/)) return "punctuation";
    if (stream.match(/^[<>=!|?~+\-*/%]+/)) return "operator";

    stream.next();
    return null;
  },
};

export const dbmlLanguage = StreamLanguage.define<DbmlState>(dbmlStreamParser);

/** Pure token helper for tests and diagnostics. */
export function tokenizeDbmlLine(
  line: string,
  initial: DbmlState = { blockComment: false, tripleString: false },
): { tokens: Array<{ text: string; type: string | null }>; state: DbmlState } {
  const stream = new StringStream(line, 4, 2);
  const state = { ...initial };
  const tokens: Array<{ text: string; type: string | null }> = [];
  let guard = 0;
  while (!stream.eol() && guard++ < 1000) {
    stream.start = stream.pos;
    const type = dbmlStreamParser.token(stream, state);
    if (stream.pos === stream.start) stream.next();
    tokens.push({ text: stream.current(), type });
  }
  return { tokens, state };
}
