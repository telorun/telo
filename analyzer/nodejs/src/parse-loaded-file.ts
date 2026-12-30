import type { CelEnvironment } from "@telorun/cel";
import { RuntimeError, type ResourceManifest } from "@telorun/sdk";
import { documentTagFindings, siteEnvironment, type CelProgramSite } from "@telorun/templating";
import { isMap, isSeq, type Document, type Node, type YAMLError } from "yaml";
import { buildCelEnvironment } from "./cel-environment.js";
import type { LoadedFile, ParseError } from "./loaded-types.js";
import type { ParseCell } from "./parse-cell.js";
import { migrateManifests, NO_MIGRATIONS } from "./migrations/driver.js";
import type { MigrationEntry } from "./migrations/types.js";
import { documentKindRefusals } from "./document-kind-refusal.js";
import { documentNameRefusals } from "./document-name-refusal.js";
import { documentTagRefusals } from "./document-tag-refusal.js";
import { documentSchemaDepthRefusals } from "./document-schema-depth-refusal.js";
import { loaderExpansionRefusals } from "./loader-expansion-refusals.js";
import { buildDocumentPositions, buildLineOffsets, lazyLineOffsets, offsetToPosition } from "./position-metadata.js";
import { isKindExample } from "./kind-example.js";
import { expandManifestFragments } from "./manifest-schemas.js";
import { moduleCallNamesOfFile } from "./module-call-names.js";
import { precompileDoc } from "./precompile.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededSentence, VALUE_DEPTH_EXCEEDED } from "./schema-validation.js";
import { documentToAst, isNestedPastReading, parseManifestDocuments } from "./yaml-ast.js";
import { fileValueOf, type AliasFailure } from "./yaml-document-value.js";
import type { CachedYamlParse } from "./yaml-parse-cache.js";

export interface ParseOptions {
  /** When true, runs `precompileDoc` per document and stamps compiled CEL
   *  on the manifests — same flag `LoadOptions.compile` carries today. */
  compile?: boolean;
  /** CEL environment for precompile. Defaults to `buildCelEnvironment()`. */
  celEnv?: CelEnvironment;
  /** When true, the migration phase runs over the parsed documents — legacy
   *  spellings rewritten to the current ones before anything else reads the
   *  tree. Off by default so a round-trip consumer (the editor) keeps the
   *  author's vocabulary; see `LoadOptions.migrate`. */
  migrate?: boolean;
  /** Migration set. Defaults to the analyzer's own `CORE_MIGRATIONS`. */
  migrations?: readonly MigrationEntry[];
  /** The INCLUDING module's CEL call names, for a partial.
   *
   *  A file that carries its own module doc derives its names from it (they are
   *  known from the file itself, before any import resolves); a partial carries
   *  none, and its expressions belong to the module that included it — so the
   *  owner's set is passed down by whoever resolved the `include:` list. */
  moduleNames?: ReadonlySet<string>;
}

/** What each YAML error says: one closed set of kinds, one sentence each, worded by Telo
 *  rather than by a parser so that every engine reports a malformed file in the same
 *  words (the Rust loader's `parse_error_message`). Each loader classifies its own
 *  parser's errors into a kind; one it cannot place is `unreadable`. */
export const PARSE_ERROR_MESSAGES = {
  duplicateKey:
    "This key is already written earlier in the same mapping; a mapping holds each key once, so remove or rename one of the two.",
  unresolvedAlias:
    "This alias names no anchor written before it in the document; write the anchor (`&name`) on an earlier value, or write the value out in place of the alias.",
  selfContainingAlias:
    "This alias stands inside the value its own anchor names, so the value would hold itself; write the value out in place of the alias, or anchor a value that does not hold it.",
  aliasLimit:
    "The aliases in this document expand into more copies of their values than a manifest may hold; write the repeated values out, or alias them fewer times.",
  unclosedQuote: "A quoted value is never closed; end it with the quote character it opens with.",
  unclosedFlowCollection:
    "A bracketed list or map ('[…]' or '{…}') is not closed, or a line inside it is not indented past the key holding it; close it with the matching ']' or '}', and indent its continuation lines.",
  tabIndentation: "A tab indents this line; YAML indents with spaces only.",
  plainValueColon:
    "A plain (unquoted) value cannot contain ': ' (a colon followed by a space), which the parser reads as a nested mapping; wrap the value in quotes, e.g. `description: \"… encoding: base64 …\"`.",
  badIndentation:
    "This line is not indented to match the entries beside it; align it with its siblings, or indent it under the key it belongs to.",
  invalidEscape:
    "A double-quoted value holds an escape sequence YAML does not define; write the backslash itself as `\\\\`, or use single quotes, inside which a backslash is literal.",
  reservedCharacter: "A plain value cannot start with '@' or '`', which YAML reserves; wrap the value in quotes.",
  strayClosingBracket:
    "This closing bracket closes nothing that is open; remove it, or write the '[' or '{' it should close.",
  indentedFirstEntry:
    "This document's first entry is indented past a later line at its top level; start every top-level entry of a document at the same column.",
  unreadable: "This is not valid YAML; check the indentation, quoting and brackets at this position.",
} as const;

export type ParseErrorKind = keyof typeof PARSE_ERROR_MESSAGES;

/** The kinds after which the text still reads as written. Every other error loses the
 *  document's structure, so what the parser says after it is not the author's. */
const LOCAL_ERROR_KINDS: ReadonlySet<ParseErrorKind> = new Set([
  "duplicateKey",
  "plainValueColon",
  "invalidEscape",
  "reservedCharacter",
]);

/** The kind of one of the `yaml` package's errors, read from its code and, where one code
 *  covers several causes, its message. `indentedFirstEntry` is read off the document too
 *  ({@link indentedFirstEntryRange}). */
function parseErrorKind(err: import("yaml").YAMLError): ParseErrorKind {
  const message = err.message;
  switch (err.code) {
    case "DUPLICATE_KEY":
      return "duplicateKey";
    case "TAB_AS_INDENT":
      return "tabIndentation";
    case "BAD_DQ_ESCAPE":
      return "invalidEscape";
    case "BLOCK_AS_IMPLICIT_KEY":
      return message.startsWith("Nested mappings are not allowed in compact mappings")
        ? "plainValueColon"
        : "unreadable";
    case "MISSING_CHAR":
      if (message.startsWith("Missing closing")) return "unclosedQuote";
      if (/^Flow (sequence|map) must end with/.test(message)) return "unclosedFlowCollection";
      return "unreadable";
    case "BAD_INDENT":
      if (/^Flow (sequence|map) in block collection must be sufficiently indented/.test(message)) {
        return "unclosedFlowCollection";
      }
      if (/^All (mapping|sequence) items must start at the same column/.test(message)) return "badIndentation";
      return "unreadable";
    case "BAD_SCALAR_START":
      return message.includes("reserved character") ? "reservedCharacter" : "unreadable";
    case "UNEXPECTED_TOKEN":
      return /^Unexpected flow-(map|seq)-end token in YAML /.test(message) ? "strayClosingBracket" : "unreadable";
    default:
      return "unreadable";
  }
}

/** Whether `error` is `yaml`'s complaint about a tag whose name it could read,
 *  which the tag refusals report at the node ({@link documentTagRefusals}). */
function isToldAtTaggedNode({ code, message }: YAMLError): boolean {
  return code === "TAG_RESOLVE_FAILED" && !/^(Verbatim tags|Could not resolve tag|URIError|The \S+ tag has no suffix)/.test(message);
}

function rangeOfNode(node: Node, text: string): import("./types.js").Range | undefined {
  if (!node.range) return undefined;
  const lineOffsets = buildLineOffsets(text);
  return { start: offsetToPosition(node.range[0], lineOffsets), end: offsetToPosition(node.range[1], lineOffsets) };
}

/** The yaml lib reports 1-based `{line, col}` pairs; convert to a 0-based
 *  analyzer `Range`. Returns undefined when the error carried no position. */
function rangeFromLinePos(
  linePos: import("yaml").YAMLError["linePos"],
): import("./types.js").Range | undefined {
  const start = linePos?.[0];
  if (!start) return undefined;
  const end = linePos?.[1] ?? start;
  return {
    start: { line: start.line - 1, character: start.col - 1 },
    end: { line: end.line - 1, character: end.col - 1 },
  };
}

/**
 * The YAML half of a parse — the expensive half, and the same for every load
 * variant of one text. `manifests` is a pristine snapshot that nothing may
 * mutate: every variant clones it, because migration, precompile and desugaring
 * each rewrite the tree they are given.
 */
export interface ParsedYaml {
  readonly documents: LoadedFile["documents"];
  readonly astDocuments: LoadedFile["astDocuments"];
  readonly positions: LoadedFile["positions"];
  readonly parseErrors: readonly ParseError[];
  readonly manifests: ReadonlyArray<ResourceManifest | null>;
}

/** The extra spaces before the first entry of `doc`'s top level, when `error` is the
 *  parser giving up on a later line at a lower column: the mistake is the first entry's
 *  indentation, not the line the parser stopped at. A byte order mark is no indentation. */
function indentedFirstEntryRange(
  doc: Document,
  error: YAMLError,
  text: string,
  linesOf: () => number[],
): import("./types.js").Range | undefined {
  const root = doc.contents;
  if (error.code !== "UNEXPECTED_TOKEN" || !/^Unexpected \S+ at node end/.test(error.message)) return undefined;
  if (!(isMap(root) || isSeq(root)) || root.flow || !root.range || error.pos[0] < root.range[1]) return undefined;
  const lineOffsets = linesOf();
  const { line } = offsetToPosition(root.range[0], lineOffsets);
  const start = lineOffsets[line]! + (line === 0 && text.startsWith("\uFEFF") ? 1 : 0);
  let end = start;
  while (text[end] === " ") end++;
  const column = rangeFromLinePos(error.linePos)?.start.character;
  if (column === undefined || end - start <= column) return undefined;
  return { start: offsetToPosition(start, lineOffsets), end: offsetToPosition(end, lineOffsets) };
}

/** What the parser refuses of `doc`, read from `text` (`linesOf` its line table): every local error written before
 *  the first one that loses the document's structure, then that one, in the parser's
 *  order. `broken` says there is such a one, after which nothing else is said of the
 *  document. */
export function documentErrors(
  doc: Document,
  documentIndex: number,
  text: string,
  linesOf: () => number[],
): { errors: ParseError[]; broken: boolean } {
  const read = doc.errors.filter((error) => !isToldAtTaggedNode(error)).map((error) => {
    const kind = isNestedPastReading(error) ? undefined : parseErrorKind(error);
    return { error, kind, local: kind !== undefined && LOCAL_ERROR_KINDS.has(kind) };
  });
  // First by position in the text, the parser's order breaking a tie.
  let lost: (typeof read)[number] | undefined;
  for (const entry of read) {
    if (!entry.local && (!lost || entry.error.pos[0] < lost.error.pos[0])) lost = entry;
  }
  const reported = lost
    ? read.filter((entry) => entry === lost || (entry.local && entry.error.pos[0] < lost.error.pos[0]))
    : read;
  const errors = reported.map((entry): ParseError => {
    const range = rangeFromLinePos(entry.error.linePos);
    if (entry.kind === undefined) {
      return { documentIndex, code: SCHEMA_NESTING_EXCEEDED, message: NESTED_TOO_DEEP, range };
    }
    const indented = entry === lost ? indentedFirstEntryRange(doc, entry.error, text, linesOf) : undefined;
    return indented
      ? { documentIndex, message: PARSE_ERROR_MESSAGES.indentedFirstEntry, range: indented }
      : { documentIndex, message: PARSE_ERROR_MESSAGES[entry.kind], range };
  });
  return { errors, broken: lost !== undefined };
}

/** What a document nesting past the levels a validation follows is told. */
export const NESTED_TOO_DEEP = schemaNestingExceededSentence("The document", VALUE_DEPTH_EXCEEDED);

/** An alias of `text` standing for nothing, told at the alias — but for one past
 *  how far aliases may multiply, which is the document's. */
export function aliasError({ kind, node }: AliasFailure, documentIndex: number, text: string): ParseError {
  const range = kind === "aliasLimit" ? undefined : rangeOfNode(node, text);
  return { documentIndex, message: PARSE_ERROR_MESSAGES[kind], ...(range ? { range } : {}) };
}

export function parseYamlText(text: string): ParsedYaml {
  const documents = parseManifestDocuments(text);
  const astDocuments = documents.map((doc) => documentToAst(doc, text));
  const positions = buildDocumentPositions(text, astDocuments);

  const linesOf = lazyLineOffsets(text);
  const parsed = documents.map((doc, documentIndex) => documentErrors(doc, documentIndex, text, linesOf));
  const findings: ParseError[] = [];
  const manifests = documents.map((doc, documentIndex) => {
    const read = fileValueOf(doc);
    if ("failure" in read) {
      findings.push(aliasError(read.failure, documentIndex, text));
      return null;
    }
    return (read.value ?? null) as ResourceManifest | null;
  });
  // These run on a broken document too: each drops what no later reader can hold.
  findings.push(...documentKindRefusals(manifests, positions));
  findings.push(...documentNameRefusals(manifests, positions));
  const tags = documents.map(documentTagFindings);
  findings.push(...documentTagRefusals(text, tags.map(({ refusals }) => refusals)));
  findings.push(...documentSchemaDepthRefusals(manifests, positions));
  const misuses = tags.map(({ expansion }) => expansion);
  findings.push(...loaderExpansionRefusals(text, misuses, manifests, positions));
  const parseErrors = [
    ...parsed.flatMap(({ errors }) => errors),
    ...findings.filter(({ documentIndex }) => !parsed[documentIndex]?.broken),
  ];
  return { documents, astDocuments, positions, parseErrors, manifests };
}

/** A parse restored from a {@link YamlParseCache}: the cached manifests and
 *  positions, and the `yaml` documents parsed from `text` only if something
 *  reads them. */
export function restoredYaml(text: string, cached: CachedYamlParse): ParsedYaml {
  let full: ParsedYaml | undefined;
  const parse = () => (full ??= parseYamlText(text));
  return {
    get documents() {
      return parse().documents;
    },
    get astDocuments() {
      return parse().astDocuments;
    },
    positions: cached.positions as LoadedFile["positions"],
    parseErrors: [],
    manifests: cached.manifests,
  };
}

/** Pure: text in, structured load result out. No I/O, no caches — a caller
 *  holding the `cell` of this exact `text` passes it to skip the YAML parse, and
 *  the file then reads its YAML tree and position tables through it. */
export function parseLoadedFile(
  source: string,
  requestedUrl: string,
  text: string,
  options?: ParseOptions,
  cell?: ParseCell,
): LoadedFile {
  const parsed = cell?.read() ?? parseYamlText(text);
  const parseErrors = [...parsed.parseErrors];
  const manifests = (
    cell ? structuredClone(parsed.manifests) : parsed.manifests
  ) as Array<ResourceManifest | null>;

  // The migration phase, immediately after parse. It runs BEFORE precompile so
  // matchers see the values the author wrote rather than `CompiledValue`
  // wrappers, and — through the loader — before `desugarLoadedFile`, so a rule
  // only ever matches author-written nodes: a synthetic Telo.Import manifest
  // has no YAML document to edit, records a path the file never had, and
  // carries its `variables` / `secrets` by reference from the module doc, so a
  // match inside one would apply twice.
  const migrations = options?.migrate
    ? migrateManifests({ source, manifests, entries: options.migrations })
    : NO_MIGRATIONS;

  // Shared structural fragments (`telo://manifest#/$defs/InvokeStep`) are
  // expanded for EVERY consumer, deliberately ungated.
  //
  // They are not authoring sugar the way `imports:` or a `!ref` tag is — they are
  // the analyzer's own closed set, and nothing downstream is equipped to meet one
  // unresolved: the editor's schema resolver handles document-local `#/` refs
  // only and THROWS on anything else, so a gated expansion took every canvas that
  // renders a `Run` step down. Round-tripping is unaffected because a save writes
  // the YAML documents the editor holds separately (`saveModuleFromDocuments`),
  // never a manifest object — so unlike `migrate`, no expansion here can reach an
  // author's file.
  for (const manifest of manifests) {
    if (manifest) expandManifestFragments(manifest);
  }

  let env: CelEnvironment | undefined;
  let celProgramSites: CelProgramSite[] | undefined;
  if (options?.compile) {
    // Resolution needs the declaring module's names, and they are read from the
    // documents as they stand here — after migration and fragment expansion,
    // before desugaring, which is where the author's `imports:` map still is.
    const moduleNames = moduleCallNamesOfFile(manifests, options.moduleNames);
    celProgramSites = [];
    for (let i = 0; i < manifests.length; i++) {
      const raw = manifests[i];
      if (raw === null) continue;
      // One environment for the whole file, so every expression in it can be
      // emitted into one module.
      env ??= siteEnvironment(options.celEnv ?? buildCelEnvironment(), moduleNames);
      try {
        manifests[i] = precompileDoc(raw, env, moduleNames, "", celProgramSites, (path) => isKindExample(raw, path)) as ResourceManifest;
      } catch (error) {
        const message = `Failed to compile manifest in ${source}: ${error instanceof Error ? error.message : String(error)}`;
        if (error instanceof RuntimeError) throw new RuntimeError(error.code, message);
        throw new Error(message);
      }
    }
  }

  const file = {
    source,
    requestedUrl,
    text,
    documentCount: parsed.manifests.length,
    manifests,
    positions: cell?.positions ?? parsed.positions,
    parseErrors,
    migrations,
    ...(celProgramSites ? { celProgramSites } : {}),
  };
  return cell
    ? cell.withDocuments(file)
    : { ...file, documents: parsed.documents, astDocuments: parsed.astDocuments };
}
