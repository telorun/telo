/**
 * Which configuration dimensions a CEL key's verdict must be split on, for
 * the module inputs it reads.
 *
 * A key types each input it reads as its witness decides it (an `enum` of the
 * one value, a member's argument, absence ruled out) and is keyed by the
 * input's declared type. The verdict holds for every other way the input's
 * dimensions decide it wherever the check read nothing that differs between
 * them: an input is discriminating when its node differs in the own type of a
 * node the engine's `schemaDependencies` lists — an `enum` / `const` by its
 * values only at a `literal` entry, by the JSON kinds they read as elsewhere.
 * A discriminating input splits the key on each dimension deciding it.
 *
 * Browser-safe.
 */

import { schemaOwnTypesAgree, type SchemaDependency } from "@telorun/cel";
import { OWN_TYPE_RESOLVER } from "./boundary-split.js";
import type { ChoiceReading } from "./choice-reading.js";
import type { Assignment, Dimension } from "./configuration-dimensions.js";
import type { DecidedInputs, InputNodeRead, ModuleGlobalsOverlays } from "./kernel-globals.js";
import { narrowingOfReads } from "./key-door.js";

/** The most ways of deciding one input judged one by one; past it the input
 *  is discriminating wherever the check read its node. */
const MOST_DECISIONS = 256;

/** Whether a check's reads of an input's node agree across the ways its
 *  dimensions decide it: one per analysis, each answer kept. */
export class DecidedInputAgreement {
  private readonly answers = new Map<string, boolean>();
  private readonly documents = new WeakMap<object, number>();
  private nextDocument = 0;

  constructor(
    private readonly overlays: ModuleGlobalsOverlays,
    private readonly choices: ChoiceReading,
  ) {}

  /** The input `read` names, as `assignment` decides it of its module's
   *  instance: what its node is built from, and that node. */
  decidedAt(
    read: InputNodeRead,
    module: string | undefined,
    importPath: readonly string[] | undefined,
    assignment: Assignment,
  ): { text: string; node: Record<string, any> | undefined } {
    const decided = onlyInput(this.choices.narrowing(assignment), read)(module, importPath);
    return { text: decidedText(decided), node: this.overlays.inputNode(read, decided) };
  }

  /** The dimensions deciding the input `read` names. */
  dimensionsOf(read: InputNodeRead, module: string | undefined, importPath: readonly string[] | undefined): readonly Dimension[] {
    return this.choices.inputDimensions(module, importPath, read.block, read.name);
  }

  /** Whether the node `read` names agrees at `entry` across every way its
   *  dimensions decide it, the witness deciding it as `witness`. */
  agrees(
    read: InputNodeRead,
    entry: Pick<SchemaDependency, "literal">,
    module: string | undefined,
    importPath: readonly string[] | undefined,
    assignment: Assignment,
    witness: { text: string; node: Record<string, any> | undefined },
  ): boolean {
    let document = this.documents.get(read.doc);
    if (document === undefined) this.documents.set(read.doc, (document = this.nextDocument++));
    const key = JSON.stringify([document, module ?? null, importPath ?? null, read.block, read.name, witness.text, read.pointer, entry.literal === true]);
    const known = this.answers.get(key);
    if (known !== undefined) return known;
    if (!witness.node || jsonText(witness.node) !== jsonText(read.node)) {
      throw new Error(`internal: the check read ${read.block}.${read.name} as a node its witness does not decide.`);
    }
    const dimensions = this.dimensionsOf(read, module, importPath);
    let agrees = true;
    if (dimensions.reduce((count, dimension) => count * dimension.values.length, 1) > MOST_DECISIONS) agrees = false;
    else {
      const at = { pointer: read.pointer, ...(entry.literal ? { literal: true as const } : {}) };
      for (const decisions of everyDecision(dimensions)) {
        const other = this.decidedAt(read, module, importPath, { ...assignment, ...decisions });
        if (other.text === witness.text) continue;
        if (!other.node || !schemaOwnTypesAgree({ node: witness.node }, { node: other.node }, at, { resolveSchemaType: OWN_TYPE_RESOLVER })) {
          agrees = false;
          break;
        }
      }
    }
    this.answers.set(key, agrees);
    return agrees;
  }
}

/** One key's reads of module inputs, and the dimensions its verdict splits on. */
export class DecidedInputSplit {
  private readonly order: string[] = [];
  private readonly marked = new Set<string>();
  private readonly decided = new Map<string, { text: string; node: Record<string, any> | undefined }>();
  private readonly splitInputs = new Set<string>();

  constructor(
    private readonly agreement: DecidedInputAgreement,
    private readonly inputAt: (document: object, pointer: string) => InputNodeRead | undefined,
    private readonly module: string | undefined,
    private readonly importPath: readonly string[] | undefined,
    private readonly assignment: Assignment,
  ) {}

  /** A check read these nodes. */
  read(dependencies: readonly SchemaDependency[]): void {
    for (const entry of dependencies) {
      const read = this.inputAt(entry.document as object, entry.pointer);
      if (!read) continue;
      const input = `${read.block}.${read.name}`;
      if (this.splitInputs.has(input)) continue;
      let witness = this.decided.get(input);
      if (!witness) this.decided.set(input, (witness = this.agreement.decidedAt(read, this.module, this.importPath, this.assignment)));
      if (this.agreement.agrees(read, entry, this.module, this.importPath, this.assignment, witness)) continue;
      this.splitInputs.add(input);
      for (const dimension of this.agreement.dimensionsOf(read, this.module, this.importPath)) {
        if (this.marked.has(dimension.key)) continue;
        this.marked.add(dimension.key);
        this.order.push(dimension.key);
      }
    }
  }

  /** The dimensions the verdict holds only at the witness's values of, in the
   *  order first read. */
  dimensions(): readonly string[] {
    return this.order;
  }
}

/** What `narrowing` decides of the one input `read` names. */
function onlyInput(narrowing: ReturnType<ChoiceReading["narrowing"]>, read: InputNodeRead) {
  return narrowingOfReads(narrowing, { whole: new Set(), entries: new Set([`${read.block}.${read.name}`]) });
}

function decidedText(decided: DecidedInputs | undefined): string {
  return decided ? jsonText([[...decided.variables], [...decided.secrets], [...(decided.present ?? [])]]) : "";
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, (_key, each) => (each instanceof Map ? [...each] : typeof each === "bigint" ? `${each}n` : each));
}

/** Every assignment of `dimensions`, each a value of its domain. */
function* everyDecision(dimensions: readonly Dimension[], from = 0, partial: Record<string, unknown> = {}): Generator<Record<string, unknown>> {
  if (from === dimensions.length) {
    yield partial;
    return;
  }
  const dimension = dimensions[from]!;
  for (const value of dimension.values) yield* everyDecision(dimensions, from + 1, { ...partial, [dimension.key]: value });
}
