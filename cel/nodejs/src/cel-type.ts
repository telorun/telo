/**
 * CEL's types.
 *
 * The domain is deliberately richer than the one an expression can spell, because
 * the checker's whole value is in what it can be *told*: a variable typed from a
 * JSON Schema carries its nested objects, its element types and its unions, and a
 * typo two levels down is then a type error rather than something only a running
 * request discovers.
 *
 * Four shapes exist for that reason and have no syntax of their own:
 *
 * - `record` — an object with named fields, each typed in turn; `additionalFields` types
 *   every member it does not declare (absent: closed, a member it does not declare is
 *   undeclared), `absentFields` names the members declared to hold no value,
 *   `patternParts` types every member whose name a pattern matches, one schema part at a time,
 *   and `fieldEnums` holds, per declared field, the finite set of values its schema admits.
 * - `union` — carried as a union rather than collapsed to `dyn`, so `int|null` keeps
 *   both the arithmetic and the null that makes a dereference worth reporting.
 * - `nominal` — a named type over a base, with invariant arguments: the mechanism a
 *   host registers its own vocabulary through. **A nominal is not its base**: it
 *   accepts only what is registered for it, which is what makes a slot expecting one
 *   refuse a plain value of the base. (The vectors pin this: an operator the base
 *   accepts is refused on the named type.)
 * - `parameter` — a type variable in a signature, unified per call and invariant.
 *
 * `dyn` is the top: it is assignable both ways, which is what keeps an unlisted
 * variable or an unknown call result from cascading into a second error.
 */

import { re2Pattern } from "./regular-expression.js";
import { countTypeVisit } from "./type-visits.js";
import typeText from "./type-text.json" with { type: "json" };

export type PrimitiveName =
  | "int"
  | "uint"
  | "double"
  | "bool"
  | "string"
  | "bytes"
  | "null"
  | "type"
  | "timestamp"
  | "duration";

export interface DynType {
  readonly kind: "dyn";
}
export interface PrimitiveType {
  readonly kind: "primitive";
  readonly name: PrimitiveName;
}
export interface ListType {
  readonly kind: "list";
  /** The type of every element: for a tuple, the join of every position and the rest. */
  readonly element: CelType;
  /** A tuple's leading positions, each typed in turn; absent on a plain list. */
  readonly prefixElements?: readonly CelType[];
  /**
   * The type of every element past `prefixElements`; absent means no element follows them.
   * Carried only beside `prefixElements`, which {@link tupleOf} alone builds.
   */
  readonly additionalElements?: CelType;
}
export interface MapType {
  readonly kind: "map";
  readonly key: CelType;
  readonly value: CelType;
}
export interface OptionalType {
  readonly kind: "optional";
  readonly value: CelType;
}
export interface RecordType {
  readonly kind: "record";
  readonly name?: string;
  readonly fields: ReadonlyMap<string, CelType>;
  /** The type of every member the record does not declare; absent, the record is closed. */
  readonly additionalFields?: CelType;
  /**
   * The member names whose schema admits no value: read as no member, never typed by
   * `additionalFields`. Never names a declared field; absent rather than empty.
   */
  readonly absentFields?: ReadonlySet<string>;
  /**
   * `patternProperties`, one part per schema part declaring them: a member no field declares
   * that some part's pattern (RE2) matches is the meet over the parts of each part's matching
   * entries, else that part's `additionalFields`. A declared field is already met with them.
   * Absent rather than empty.
   */
  readonly patternParts?: readonly PatternPart[];
  /**
   * Per declared field whose schema admits a finite set of values, that set, each value as
   * the field's type reads it, in canonical order ({@link compareFieldEnumValues}). Never
   * names an undeclared field, never holds an empty set; absent rather than empty.
   */
  readonly fieldEnums?: ReadonlyMap<string, readonly FieldEnumValue[]>;
}
/** A value a field's finite set holds: a string, an int, a double, a bool or null. */
export type FieldEnumValue = string | bigint | number | boolean | null;
/** One `patternProperties` entry: its pattern, and the type it gives — absent: no value. */
export interface PatternField {
  readonly pattern: string;
  readonly type?: CelType;
}
/**
 * The patterns one schema part declares, in written order, and the type it gives a member
 * another part's pattern matches and none of its own does — absent where the part is closed
 * or open to anything.
 */
export interface PatternPart {
  readonly fields: readonly PatternField[];
  readonly additionalFields?: CelType;
}
export interface UnionType {
  readonly kind: "union";
  readonly members: readonly CelType[];
}
export interface NominalType {
  readonly kind: "nominal";
  readonly name: string;
  readonly base: CelType;
  readonly args: readonly CelType[];
  /**
   * The fields a value of the type carries, where its definition declares any — read by
   * `.`, `.?` and `has()`. Absent means the type holds no members at all. Carried on the
   * type rather than looked up by name, so every reader holding the type knows its fields.
   */
  readonly fields?: ReadonlyMap<string, CelType>;
}
export interface ParameterType {
  readonly kind: "parameter";
  readonly name: string;
}

export type CelType =
  | DynType
  | PrimitiveType
  | ListType
  | MapType
  | OptionalType
  | RecordType
  | UnionType
  | NominalType
  | ParameterType;

export const DYN: DynType = { kind: "dyn" };

const primitive = (name: PrimitiveName): PrimitiveType => ({ kind: "primitive", name });

export const INT = primitive("int");
export const UINT = primitive("uint");
export const DOUBLE = primitive("double");
export const BOOL = primitive("bool");
export const STRING = primitive("string");
export const BYTES = primitive("bytes");
export const NULL = primitive("null");
export const TYPE = primitive("type");
export const TIMESTAMP = primitive("timestamp");
export const DURATION = primitive("duration");

export const listOf = (element: CelType): ListType => ({ kind: "list", element });

/**
 * The one tuple constructor: its positions, the type of every element past them (absent:
 * none), and the element type their join is.
 */
export function tupleOf(prefixElements: readonly CelType[], additionalElements?: CelType): ListType {
  return tupleJoining(prefixElements, additionalElements, typesEqual);
}

function tupleJoining(prefixElements: readonly CelType[], additionalElements: CelType | undefined, equal: TypeEquality): ListType {
  const parts = additionalElements === undefined ? prefixElements : [...prefixElements, additionalElements];
  return {
    kind: "list",
    element: unionJoining(parts, equal),
    prefixElements,
    ...(additionalElements === undefined ? {} : { additionalElements }),
  };
}

/**
 * The one record constructor: `absentFields`, `patternParts` and `fieldEnums` are dropped
 * when empty, each set is put in canonical order with its duplicates dropped, and naming a
 * declared field absent, one pattern twice within a part, a set for an undeclared field or
 * an empty set is an engine defect.
 */
export function recordOf(
  fields: ReadonlyMap<string, CelType>,
  additionalFields?: CelType,
  absentFields?: ReadonlySet<string>,
  name?: string,
  patternParts?: readonly PatternPart[],
  fieldEnums?: ReadonlyMap<string, readonly FieldEnumValue[]>,
): RecordType {
  if (absentFields) {
    for (const absent of absentFields) {
      if (fields.has(absent)) throw new Error(`record type: "${absent}" is declared and absent`);
    }
  }
  for (const part of patternParts ?? []) {
    if (new Set(part.fields.map((entry) => entry.pattern)).size !== part.fields.length) {
      throw new Error("record type: a pattern is written twice in one part");
    }
  }
  let enums: Map<string, readonly FieldEnumValue[]> | undefined;
  for (const [field, values] of fieldEnums ?? []) {
    if (!fields.has(field)) throw new Error(`record type: "${field}" has a set of values and is not declared`);
    if (values.length === 0) throw new Error(`record type: "${field}" has an empty set of values`);
    (enums ??= new Map()).set(field, canonicalFieldEnum(values));
  }
  return {
    kind: "record",
    fields,
    ...(name === undefined ? {} : { name }),
    ...(additionalFields === undefined ? {} : { additionalFields }),
    ...(absentFields === undefined || absentFields.size === 0 ? {} : { absentFields }),
    ...(patternParts === undefined || patternParts.length === 0 ? {} : { patternParts }),
    ...(enums === undefined ? {} : { fieldEnums: enums }),
  };
}

const ENUM_VALUE_RANK = { null: 0, boolean: 1, bigint: 2, number: 3, string: 4 } as const;

function enumValueRank(value: FieldEnumValue): number {
  return value === null ? 0 : ENUM_VALUE_RANK[typeof value as "boolean" | "bigint" | "number" | "string"];
}

/**
 * The canonical order of a field's set: null, then bools, ints, doubles and strings, each by
 * value — a string by code point, so every engine orders it alike.
 */
export function compareFieldEnumValues(left: FieldEnumValue, right: FieldEnumValue): number {
  const rank = enumValueRank(left) - enumValueRank(right);
  if (rank !== 0 || left === null) return rank;
  if (typeof left === "string") return compareCodePoints(left, right as string);
  const [a, b] = [left as number | bigint | boolean, right as number | bigint | boolean];
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareCodePoints(left: string, right: string): number {
  const a = [...left];
  const b = [...right];
  for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
    const difference = a[at]!.codePointAt(0)! - b[at]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** A set's values in canonical order, each once, a double's negative zero read as zero. */
function canonicalFieldEnum(values: readonly FieldEnumValue[]): readonly FieldEnumValue[] {
  const sorted = values.map((value) => (value === 0 && typeof value === "number" ? 0 : value)).sort(compareFieldEnumValues);
  return sorted.filter((value, at) => at === 0 || compareFieldEnumValues(sorted[at - 1]!, value) !== 0);
}

/**
 * Per part, the positions of its entries matching a member name, in written order — RE2
 * search, as `matches` reads a pattern; nothing where no part's pattern matches. A record
 * carries only patterns RE2 reads.
 */
export function partMatches(record: RecordType, member: string): (readonly number[])[] | undefined {
  const parts = record.patternParts;
  if (parts === undefined) return undefined;
  let any = false;
  const matched = parts.map((part) => {
    const at: number[] = [];
    for (let index = 0; index < part.fields.length; index += 1) {
      const held = re2Pattern(part.fields[index]!.pattern);
      if ("pattern" in held && held.pattern.matcher(member).find()) at.push(index);
    }
    if (at.length > 0) any = true;
    return at;
  });
  return any ? matched : undefined;
}

/** Every pattern a record carries, each text once, in written order. */
export function recordPatterns(record: RecordType): string[] {
  const patterns: string[] = [];
  for (const part of record.patternParts ?? []) {
    for (const entry of part.fields) if (!patterns.includes(entry.pattern)) patterns.push(entry.pattern);
  }
  return patterns;
}

export const mapOf = (key: CelType, value: CelType): MapType => ({ kind: "map", key, value });
export const optionalOf = (value: CelType): OptionalType => ({ kind: "optional", value });
export const parameterOf = (name: string): ParameterType => ({ kind: "parameter", name });

/** A union of its distinct members; one member is that member, none is `dyn`. */
export function unionOf(members: readonly CelType[]): CelType {
  return unionJoining(members, typesEqual);
}

/** Whether two types are one, however its answers are kept. */
type TypeEquality = (left: CelType, right: CelType) => boolean;

function unionJoining(members: readonly CelType[], equal: TypeEquality): CelType {
  const flat: CelType[] = [];
  for (const member of members) {
    for (const part of member.kind === "union" ? member.members : [member]) {
      if (!flat.some((held) => equal(held, part))) flat.push(part);
    }
  }
  if (flat.length === 0) return DYN;
  if (flat.length === 1) return flat[0]!;
  if (flat.some((member) => member.kind === "dyn")) return DYN;
  return { kind: "union", members: flat };
}

/** The names the timestamp and duration types are written and printed under. */
export const WELL_KNOWN_TYPE_NAMES: Readonly<Record<string, PrimitiveName>> = {
  "google.protobuf.Timestamp": "timestamp",
  "google.protobuf.Duration": "duration",
};

const PRIMITIVE_PRINTED: Readonly<Record<PrimitiveName, string>> = {
  int: "int",
  uint: "uint",
  double: "double",
  bool: "bool",
  string: "string",
  bytes: "bytes",
  null: "null",
  type: "type",
  timestamp: "google.protobuf.Timestamp",
  duration: "google.protobuf.Duration",
};

export function isDyn(type: CelType): boolean {
  return type.kind === "dyn";
}

export function typesEqual(left: CelType, right: CelType): boolean {
  countTypeVisit();
  return equalWithoutWalk(left, right) ?? new TypePairs().walkEqual(left, right, false);
}

/** Whether two types are one, where that needs no walk beneath them; nothing where both hold types. */
function equalWithoutWalk(left: CelType, right: CelType): boolean | undefined {
  // A type is itself: a shape shared at many places is compared once, not once per path to it.
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "dyn":
      return true;
    case "primitive":
      return left.name === (right as PrimitiveType).name;
    case "parameter":
      return left.name === (right as ParameterType).name;
    default:
      return undefined;
  }
}

/** Answers about two types, by the identities of the pair. */
type PairAnswers<T> = Map<CelType, Map<CelType, T>>;

let kept = 0;

/** Every answer about a pair of types kept in this process; a gate reads the difference across the work it measures. */
export function keptPairAnswers(): number {
  return kept;
}

/** The answers about pairs of types something keeps. */
interface KeptAnswers {
  equalities?: PairAnswers<boolean>;
  assignments?: PairAnswers<boolean>;
  joins?: PairAnswers<CelType>;
}

/** Keeps an answer among those held, if any are. */
function keeping<T>(answers: PairAnswers<T> | undefined, left: CelType, right: CelType, answer: T): PairAnswers<T> {
  kept += 1;
  const held: PairAnswers<T> = answers ?? new Map();
  let row = held.get(left);
  if (!row) held.set(left, (row = new Map()));
  row.set(right, answer);
  return held;
}

/**
 * Answers about pairs of types that outlive one call — equalities, assignability and joins —
 * for a caller asking many questions of one graph of types: a schema conversion, or a rewrite
 * building a union at every level, would otherwise walk each level to its bottom again. Types
 * are immutable, so an answer never goes stale; whoever holds this decides how long they are kept.
 *
 * An equality or an assignability is kept where giving it again would cost more than a lookup: a
 * pair beneath the two needed a walk, or more than {@link ASKED_AGAIN_LIMIT} types beneath them were
 * asked about. A wide union compares every two of its members, so small ones keep nothing.
 */
export class TypeAnswers implements KeptAnswers {
  /** What is kept, written by {@link TypePairs} alone. */
  equalities?: PairAnswers<boolean>;
  assignments?: PairAnswers<boolean>;
  joins?: PairAnswers<CelType>;

  /**
   * `unlocated` is a schema conversion's alone, which tells the node a union was read from by the
   * union's identity: per union a joined container was built to hold, the copy it holds instead.
   */
  constructor(private readonly unlocated?: Map<CelType, CelType>) {}

  /** A type as a container a join builds holds it: a union, where a conversion asks, as the one copy of it no node is recorded for. */
  heldByJoined(type: CelType): CelType {
    if (this.unlocated === undefined || type.kind !== "union") return type;
    let copy = this.unlocated.get(type);
    if (copy === undefined) {
      copy = { ...type };
      this.unlocated.set(type, copy).set(copy, copy);
    }
    return copy;
  }

  /** {@link typesEqual}, answered from and into what is kept here. */
  typesEqual(left: CelType, right: CelType): boolean {
    countTypeVisit();
    return equalWithoutWalk(left, right) ?? this.equalities?.get(left)?.get(right) ?? new TypePairs(this).walkEqual(left, right, true);
  }

  /** {@link unionOf}, its duplicates found with {@link typesEqual} of this. */
  unionOf(members: readonly CelType[]): CelType {
    return unionJoining(members, (left, right) => this.typesEqual(left, right));
  }

  /** {@link tupleOf}, its element joined with {@link unionOf} of this. */
  tupleOf(prefixElements: readonly CelType[], additionalElements?: CelType): ListType {
    return tupleJoining(prefixElements, additionalElements, (left, right) => this.typesEqual(left, right));
  }

  /** {@link assignable}, answered from and into what is kept here. */
  assignable(from: CelType, to: CelType): boolean {
    countTypeVisit();
    return assignableWithoutWalk(from, to) ?? this.assignments?.get(from)?.get(to) ?? new TypePairs(this).walkAssignable(from, to, true);
  }

  /**
   * {@link unify}, answered from and into what is kept here: two calls may answer one object, so
   * whoever tells types apart by identity copies what it is handed.
   */
  unify(left: CelType, right: CelType): CelType {
    return new TypePairs(this).join(left, right, true);
  }
}

/**
 * How many types beneath a pair are asked about again rather than its answer kept. No answer depends
 * on it: it bounds what asking a pair again costs.
 */
const ASKED_AGAIN_LIMIT = 8;

/** Two types of one kind being compared, the pairs beneath them asked in order. */
interface OpenEquality {
  readonly holder: OpenEquality | undefined;
  readonly left: CelType;
  readonly right: CelType;
  /** How many of the pairs beneath are asked; for a record, which of its steps is next. */
  at: number;
  /** Whether a pair beneath holds types itself, and how many pairs beneath were asked about. */
  walked: boolean;
  asked: number;
  /** A record's fields still to compare. */
  fields: Iterator<[string, CelType]> | undefined;
  /** A record's pattern parts while they are being matched. */
  parts: OpenParts | undefined;
}

/**
 * Two records' pattern parts being matched, in any order: `part` of the left one against
 * `candidate` of the right one's not yet taken, `asked` of the two parts' types compared.
 */
interface OpenParts {
  readonly wanted: readonly PatternPart[];
  readonly unmatched: PatternPart[];
  part: number;
  candidate: number;
  asked: number;
}

function openEquality(left: CelType, right: CelType, holder: OpenEquality | undefined): OpenEquality {
  return { holder, left, right, at: 0, walked: false, asked: 0, fields: undefined, parts: undefined };
}

/** A type stood where another is wanted, the pairs beneath asked in order until one decides. */
interface OpenAssignment {
  readonly holder: OpenAssignment | undefined;
  readonly from: CelType;
  readonly to: CelType;
  at: number;
  /** Whether a pair beneath needed an answer of its own, and how many pairs beneath were asked about. */
  walked: boolean;
  asked: number;
  /** What a record's members are, once its key is taken. */
  members: readonly CelType[] | undefined;
}

/** What a join of two types is built from; `value` joins one record's members alone. */
type JoinForm = "null" | "kin" | "tuple" | "list" | "map" | "optional" | "record" | "value";

/** Two types being joined, or a record's members, the joins beneath asked in order. */
interface OpenJoin {
  readonly holder: OpenJoin | undefined;
  readonly form: JoinForm;
  readonly left: CelType;
  readonly right: CelType;
  at: number;
  /** The joins answered that the type is built from. */
  readonly answers: CelType[];
  /** The members being folded into one type, how many are, and what those join as. */
  members: readonly CelType[];
  folded: number;
  joined: CelType;
}

function openAssignment(from: CelType, to: CelType, holder: OpenAssignment | undefined): OpenAssignment {
  return { holder, from, to, at: 0, walked: false, asked: 0, members: undefined };
}

function openJoin(form: JoinForm, left: CelType, right: CelType, holder: OpenJoin | undefined): OpenJoin {
  return { holder, form, left, right, at: 0, answers: [], members: [], joined: DYN, folded: 0 };
}

/** Begins joining every member a record may hold: a record holding none answers an unresolved parameter. */
function foldMembers(open: OpenJoin, record: RecordType): void {
  open.members = recordMemberTypes(record);
  open.joined = parameterOf("V");
  open.folded = 0;
}

/**
 * One two-type walk — equality, assignability or the join — for the duration of the call:
 * types are shared graphs, so each identity pair beneath the two it began with is answered
 * once, and a type compared with itself at once. Types hold no cycle, so the answers are
 * results, never assumptions; the pair a walk begins with is never met again beneath it.
 *
 * What it answers goes to `outliving` where it was handed that; an answer as cheap to give again
 * ({@link costsToAskAgain}) is kept for this walk alone, and only where the pair stood beneath
 * another. So a join comparing every two members of two unions keeps nothing for small ones.
 *
 * Each walk is a list of open pairs on the heap, so a type of any depth costs no native
 * stack. An open pair goes on through the pairs beneath it in order; one that needs a walk
 * of its own is left in `askedLeft` / `askedRight` for the walk to open next. A join asks
 * equality and assignability, and assignability asks equality, each a walk run to its end.
 */
class TypePairs implements KeptAnswers {
  equalities?: PairAnswers<boolean>;
  assignments?: PairAnswers<boolean>;
  joins?: PairAnswers<CelType>;
  private askedLeft: CelType = DYN;
  private askedRight: CelType = DYN;

  constructor(private readonly outliving?: TypeAnswers) {}

  /** What keeps the answer of a pair: whatever outlives this walk only where asking again costs more than a lookup. */
  private keeperOf(open: OpenEquality | OpenAssignment): KeptAnswers {
    return (costsToAskAgain(open) && this.outliving) || this;
  }

  /** {@link typesEqual}; `beneath` where the pair is asked beneath another. */
  equal(left: CelType, right: CelType, beneath = false): boolean {
    countTypeVisit();
    return equalWithoutWalk(left, right) ?? this.equalHolding(left, right, beneath);
  }

  /** Whether two types of one kind that hold types are one. */
  private equalHolding(left: CelType, right: CelType, beneath: boolean): boolean {
    return this.equalAnswered(left, right) ?? this.walkEqual(left, right, true, beneath);
  }

  private equalAnswered(left: CelType, right: CelType): boolean | undefined {
    return this.equalities?.get(left)?.get(right) ?? this.outliving?.equalities?.get(left)?.get(right);
  }

  /** {@link typesEqual} of two types of one kind that hold types; `kept` where the pair may be asked again, `beneath` where it is asked beneath another. */
  walkEqual(left: CelType, right: CelType, kept: boolean, beneath = false): boolean {
    let open = openEquality(left, right, undefined);
    for (;;) {
      const answer = this.goOnEqual(open);
      if (answer === undefined) {
        open.walked = true;
        open = openEquality(this.askedLeft, this.askedRight, open);
        continue;
      }
      for (;;) {
        const holder: OpenEquality | undefined = open.holder;
        if (holder !== undefined || (costsToAskAgain(open) ? kept : beneath)) {
          const keeper = this.keeperOf(open);
          keeper.equalities = keeping(keeper.equalities, open.left, open.right, answer);
        }
        if (holder === undefined) return answer;
        open = holder;
        if (answer) break;
        // A part refused leaves its record the next candidate; any other pair refused refuses its holder.
        if (open.parts) {
          nextCandidate(open.parts);
          break;
        }
      }
    }
  }

  /** The equality of a pair beneath an open one, or nothing where it is to be opened. */
  private askEqual(open: OpenEquality, left: CelType, right: CelType): boolean | undefined {
    countTypeVisit();
    open.asked += 1;
    const quick = equalWithoutWalk(left, right);
    if (quick !== undefined) return quick;
    const held = this.equalAnswered(left, right);
    if (held !== undefined) {
      open.walked = true;
      return held;
    }
    this.askedLeft = left;
    this.askedRight = right;
    return undefined;
  }

  private askOptionalEqual(open: OpenEquality, left: CelType | undefined, right: CelType | undefined): boolean | undefined {
    return left === undefined || right === undefined ? left === right : this.askEqual(open, left, right);
  }

  /** Compares the types two lists hold in turn, from the first not yet asked. */
  private goOnEqualLists(open: OpenEquality, left: readonly CelType[], right: readonly CelType[]): boolean | undefined {
    if (left.length !== right.length) return false;
    while (open.at < left.length) {
      const at = open.at;
      open.at += 1;
      const answer = this.askEqual(open, left[at]!, right[at]!);
      if (answer !== true) return answer;
    }
    return true;
  }

  /** Goes on with an open pair: its answer, or nothing where a pair beneath it is to be opened first. */
  private goOnEqual(open: OpenEquality): boolean | undefined {
    const { left, right } = open;
    switch (left.kind) {
      case "list": {
        const other = right as ListType;
        // A tuple's element is derived from its positions and rest, so two tuples compare those alone.
        if (left.prefixElements || other.prefixElements) return this.goOnEqualTuples(open, left, other);
        open.at += 1;
        return open.at > 1 || this.askEqual(open, left.element, other.element);
      }
      case "map": {
        const other = right as MapType;
        if (open.at === 0) {
          open.at = 1;
          const answer = this.askEqual(open, left.key, other.key);
          if (answer !== true) return answer;
        }
        open.at += 1;
        return open.at > 2 || this.askEqual(open, left.value, other.value);
      }
      case "optional":
        open.at += 1;
        return open.at > 1 || this.askEqual(open, left.value, (right as OptionalType).value);
      case "record":
        return this.goOnEqualRecords(open, left, right as RecordType);
      case "union":
        return this.goOnEqualLists(open, left.members, (right as UnionType).members);
      case "nominal":
        return left.name === (right as NominalType).name && this.goOnEqualLists(open, left.args, (right as NominalType).args);
      default:
        return equalWithoutWalk(left, right)!;
    }
  }

  private goOnEqualTuples(open: OpenEquality, left: ListType, right: ListType): boolean | undefined {
    if (left.prefixElements === undefined || right.prefixElements === undefined) return false;
    if (open.at > left.prefixElements.length) return true;
    const positions = this.goOnEqualLists(open, left.prefixElements, right.prefixElements);
    if (positions !== true) return positions;
    open.at += 1;
    return this.askOptionalEqual(open, left.additionalElements, right.additionalElements);
  }

  /** The undeclared members' type, then the absent names, the pattern parts, the value sets and each field. */
  private goOnEqualRecords(open: OpenEquality, left: RecordType, right: RecordType): boolean | undefined {
    if (open.at === 0) {
      if (left.name !== right.name || left.fields.size !== right.fields.size) return false;
      open.at = 1;
      const answer = this.askOptionalEqual(open, left.additionalFields, right.additionalFields);
      if (answer !== true) return answer;
    }
    if (open.at === 1) {
      if (!namesEqual(left.absentFields, right.absentFields)) return false;
      if ((left.patternParts?.length ?? 0) !== (right.patternParts?.length ?? 0)) return false;
      open.at = 2;
      if (left.patternParts && right.patternParts) {
        open.parts = { wanted: left.patternParts, unmatched: [...right.patternParts], part: 0, candidate: 0, asked: 0 };
      }
    }
    if (open.at === 2) {
      if (open.parts) {
        const answer = this.goOnEqualParts(open, open.parts);
        if (answer !== true) return answer;
        open.parts = undefined;
      }
      if (!fieldEnumsEqual(left.fieldEnums, right.fieldEnums)) return false;
      open.at = 3;
      open.fields = left.fields[Symbol.iterator]();
    }
    for (;;) {
      const next = open.fields!.next();
      if (next.done) return true;
      const held = right.fields.get(next.value[0]);
      if (!held) return false;
      const answer = this.askEqual(open, next.value[1], held);
      if (answer !== true) return answer;
    }
  }

  /** The same parts in any order: each left part takes the first right one not taken that is equal to it. */
  private goOnEqualParts(open: OpenEquality, parts: OpenParts): boolean | undefined {
    while (parts.part < parts.wanted.length) {
      if (parts.candidate === parts.unmatched.length) return false;
      const answer = this.goOnEqualPart(open, parts, parts.wanted[parts.part]!, parts.unmatched[parts.candidate]!);
      if (answer === undefined) return undefined;
      if (!answer) {
        nextCandidate(parts);
        continue;
      }
      parts.unmatched.splice(parts.candidate, 1);
      parts.part += 1;
      parts.candidate = 0;
      parts.asked = 0;
    }
    return true;
  }

  /** Two parts giving the same undeclared type and the same patterns in any order. */
  private goOnEqualPart(open: OpenEquality, parts: OpenParts, left: PatternPart, right: PatternPart): boolean | undefined {
    if (parts.asked === 0) {
      if (left.fields.length !== right.fields.length) return false;
      parts.asked = 1;
      const answer = this.askOptionalEqual(open, left.additionalFields, right.additionalFields);
      if (answer !== true) return answer;
    }
    while (parts.asked <= left.fields.length) {
      const entry = left.fields[parts.asked - 1]!;
      parts.asked += 1;
      const held = right.fields.find((other) => other.pattern === entry.pattern);
      if (!held) return false;
      const answer = this.askOptionalEqual(open, entry.type, held.type);
      if (answer !== true) return answer;
    }
    return true;
  }

  private assignable(from: CelType, to: CelType): boolean {
    countTypeVisit();
    return assignableWithoutWalk(from, to) ?? this.assignableAnswered(from, to) ?? this.walkAssignable(from, to, true);
  }

  private assignableAnswered(from: CelType, to: CelType): boolean | undefined {
    return this.assignments?.get(from)?.get(to) ?? this.outliving?.assignments?.get(from)?.get(to);
  }

  /** Whether a type beneath an open pair stands where another is wanted, or nothing where the two are to be opened. */
  private askAssignable(open: OpenAssignment, from: CelType, to: CelType): boolean | undefined {
    countTypeVisit();
    open.asked += 1;
    const quick = assignableWithoutWalk(from, to);
    if (quick !== undefined) return quick;
    open.walked = true;
    const held = this.assignableAnswered(from, to);
    if (held !== undefined) return held;
    this.askedLeft = from;
    this.askedRight = to;
    return undefined;
  }

  /** {@link assignable} where it needs a walk beneath the two; `kept` where the pair may be asked again. */
  walkAssignable(from: CelType, to: CelType, kept: boolean): boolean {
    let open = openAssignment(from, to, undefined);
    for (;;) {
      const answer = this.goOnAssignable(open);
      if (answer === undefined) {
        open = openAssignment(this.askedLeft, this.askedRight, open);
        continue;
      }
      for (;;) {
        const holder: OpenAssignment | undefined = open.holder;
        if (holder !== undefined || (kept && costsToAskAgain(open))) {
          const keeper = this.keeperOf(open);
          keeper.assignments = keeping(keeper.assignments, open.from, open.to, answer);
        }
        if (holder === undefined) return answer;
        open = holder;
        // One member of a wanted union that takes the type decides it; elsewhere one pair refused does.
        if (answer !== standsWhereOneDoes(open)) break;
      }
    }
  }

  /** Goes on with an open pair: its answer, or nothing where a pair beneath it is to be opened first. */
  private goOnAssignable(open: OpenAssignment): boolean | undefined {
    const { from, to } = open;
    if (from.kind === "union") return this.goOnEveryAssignable(open, from.members, to);
    if (to.kind === "union") {
      while (open.at < to.members.length) {
        const member = to.members[open.at]!;
        open.at += 1;
        const answer = this.askAssignable(open, from, member);
        if (answer !== false) return answer;
      }
      return false;
    }
    if (from.kind === "nominal" || to.kind === "nominal") return this.equal(from, to, open.holder !== undefined);
    switch (to.kind) {
      case "list":
        if (from.kind !== "list") return false;
        if (from.prefixElements && to.prefixElements) return this.goOnTupleAssignable(open, from, to, from.prefixElements, to.prefixElements);
        open.at += 1;
        return open.at > 1 || this.askAssignable(open, from.element, to.element);
      case "map": {
        // A record is a map with named keys, so it stands where a string-keyed map does.
        if (from.kind !== "map" && from.kind !== "record") return false;
        if (open.at === 0) {
          open.at = 1;
          const answer = this.askAssignable(open, from.kind === "map" ? from.key : STRING, to.key);
          if (answer !== true) return answer;
        }
        if (from.kind === "record") {
          // Every field, every pattern's members and every member it does not declare, judged against the map's value type.
          if (isDyn(to.value)) return true;
          open.members ??= recordMemberTypes(from);
          return this.goOnEveryAssignable(open, open.members, to.value, 1);
        }
        open.at += 1;
        return open.at > 2 || this.askAssignable(open, from.value, to.value);
      }
      case "optional":
        if (from.kind !== "optional") return false;
        open.at += 1;
        return open.at > 1 || this.askAssignable(open, from.value, to.value);
      case "record":
        return from.kind === "record" && this.equal(from, to, open.holder !== undefined);
      default:
        return this.equal(from, to, open.holder !== undefined);
    }
  }

  /** Stands each of `held` where `to` is wanted, from the first not yet asked; `before` pairs were asked first. */
  private goOnEveryAssignable(open: OpenAssignment, held: readonly CelType[], to: CelType, before = 0): boolean | undefined {
    while (open.at - before < held.length) {
      const type = held[open.at - before]!;
      open.at += 1;
      const answer = this.askAssignable(open, type, to);
      if (answer !== true) return answer;
    }
    return true;
  }

  /**
   * A tuple where a tuple is wanted: element by element, and position by position where both
   * declare one. A position standing where its counterpart does stands where the wanted element
   * does, so each is asked once: the shared positions pairwise, then the rest of `from`'s
   * members against the wanted element — unless `from`'s element is `dyn`, which stands anywhere.
   */
  private goOnTupleAssignable(
    open: OpenAssignment,
    from: ListType,
    to: ListType,
    held: readonly CelType[],
    wanted: readonly CelType[],
  ): boolean | undefined {
    const shared = Math.min(held.length, wanted.length);
    while (open.at < shared) {
      const at = open.at;
      open.at += 1;
      const answer = this.askAssignable(open, held[at]!, wanted[at]!);
      if (answer !== true) return answer;
    }
    if (isDyn(from.element)) return true;
    while (open.at < held.length) {
      const type = held[open.at]!;
      open.at += 1;
      const answer = this.askAssignable(open, type, to.element);
      if (answer !== true) return answer;
    }
    open.at += 1;
    return open.at > held.length + 1 || from.additionalElements === undefined || this.askAssignable(open, from.additionalElements, to.element);
  }

  /**
   * This walk's equality for the unions a join builds and takes null out of: one at every
   * level, so its members are compared once rather than to their bottom each time.
   */
  private get equality(): TypeEquality {
    return (left, right) => this.equal(left, right);
  }

  /** A type as a container this walk builds holds it ({@link TypeAnswers.heldByJoined}). */
  private held(type: CelType): CelType {
    return this.outliving?.heldByJoined(type) ?? type;
  }

  /** {@link unify}; `kept` where the pair may be asked again. */
  join(left: CelType, right: CelType, kept: boolean): CelType {
    return this.askJoin(left, right) ?? this.walkJoin(undefined, kept);
  }

  recordValue(record: RecordType): CelType {
    const open = openJoin("value", record, record, undefined);
    foldMembers(open, record);
    return this.walkJoin(open, false);
  }

  /** Joins what `begun` is open on, or the pair asked last. */
  private walkJoin(begun: OpenJoin | undefined, kept: boolean): CelType {
    let open = begun;
    let answer: CelType | undefined;
    for (;;) {
      if (open !== undefined) answer = this.goOnJoin(open, answer);
      if (answer === undefined) {
        const [left, right] = [this.askedLeft, this.askedRight];
        const form = this.joinForm(left, right);
        if (typeof form === "string") {
          open = openJoin(form, left, right, open);
          continue;
        }
        answer = form;
        // Nothing in common is seen from the two alone, and a wide union asks it of every member.
        if (!isDyn(form) && (open !== undefined || kept)) this.keepJoin(left, right, form);
      } else {
        const { holder, left, right }: OpenJoin = open!;
        if (holder !== undefined || kept) this.keepJoin(left, right, answer);
        open = holder;
      }
      if (open === undefined) return answer;
    }
  }

  private keepJoin(left: CelType, right: CelType, answer: CelType): void {
    const keeper: KeptAnswers = this.outliving ?? this;
    keeper.joins = keeping(keeper.joins, left, right, answer);
  }

  /** The join of a pair where it was answered before or equality, an unresolved parameter or `dyn` decides it; nothing where it is to be opened. */
  private askJoin(left: CelType, right: CelType): CelType | undefined {
    countTypeVisit();
    const equal = equalWithoutWalk(left, right);
    if (equal === true) return left;
    const answer = (this.outliving?.joins ?? this.joins)?.get(left)?.get(right);
    if (answer !== undefined) return answer;
    if (equal === undefined && this.equalHolding(left, right, false)) return left;
    if (left.kind === "parameter") return right;
    if (right.kind === "parameter") return left;
    if (isDyn(left) || isDyn(right)) return DYN;
    this.askedLeft = left;
    this.askedRight = right;
    return undefined;
  }

  /** What two types that are not one are joined by, or their join where no join beneath them is needed. */
  private joinForm(left: CelType, right: CelType): JoinForm | CelType {
    // Null joins apart: the rest is joined, and null added back where either side admitted it.
    if (admitsNull(left) || admitsNull(right)) {
      if (!isNull(left) && !isNull(right)) return "null";
      return unionJoining([withoutNullJoining(isNull(left) ? right : left, this.equality), NULL], this.equality);
    }
    // A union joined with a type it includes is that union.
    if (this.includes(left, right)) return left;
    if (this.includes(right, left)) return right;
    if (left.kind === "union" || right.kind === "union") return "kin";
    if (left.kind === "list" && right.kind === "list") {
      const [prefix, other] = [left.prefixElements, right.prefixElements];
      return prefix && other && prefix.length === other.length ? "tuple" : "list";
    }
    if (left.kind === "map" && right.kind === "map") return "map";
    if (left.kind === "optional" && right.kind === "optional") return "optional";
    // A record is a map with named keys (see `assignable`), so against a map, or a record of
    // another shape, it joins as that map.
    if (left.kind === "record" && (right.kind === "record" || right.kind === "map")) return "record";
    if (right.kind === "record" && left.kind === "map") return "record";
    return DYN;
  }

  /** Whether a union holds every member of `part` (or `part` itself). */
  private includes(union: CelType, part: CelType): boolean {
    if (union.kind !== "union") return false;
    const parts = part.kind === "union" ? part.members : [part];
    return parts.every((held) => union.members.some((member) => this.equal(member, held)));
  }

  /**
   * Goes on with an open join: its type, or nothing where a join beneath it is to be opened
   * first. `answer` is the join opened last, where the pair was waiting for one.
   */
  private goOnJoin(open: OpenJoin, answer: CelType | undefined): CelType | undefined {
    const { left, right } = open;
    switch (open.form) {
      case "null": {
        const joined = answer ?? this.askJoin(withoutNullJoining(left, this.equality), withoutNullJoining(right, this.equality));
        return joined && (isDyn(joined) ? DYN : unionJoining([joined, NULL], this.equality));
      }
      case "kin":
        return this.goOnJoiningKin(open, answer);
      case "tuple":
        return this.goOnJoiningTuples(open, left as ListType, right as ListType, answer);
      case "list": {
        const element = answer ?? this.askJoin((left as ListType).element, (right as ListType).element);
        return element && listOf(this.held(element));
      }
      case "map": {
        let value = answer;
        if (open.answers.length === 0) {
          const key = value ?? this.askJoin((left as MapType).key, (right as MapType).key);
          if (key === undefined) return undefined;
          open.answers.push(key);
          value = undefined;
        }
        value ??= this.askJoin((left as MapType).value, (right as MapType).value);
        return value && mapOf(open.answers[0]!, this.held(value));
      }
      case "optional": {
        const value = answer ?? this.askJoin((left as OptionalType).value, (right as OptionalType).value);
        return value && optionalOf(this.held(value));
      }
      case "record":
        return left.kind === "record"
          ? this.goOnJoiningRecordAsMap(open, left, right as RecordType | MapType, answer)
          : this.goOnJoiningRecordAsMap(open, right as RecordType, left as MapType, answer);
      case "value":
        return this.goOnFolding(open, answer);
    }
  }

  /**
   * A union against another type — the left one where both are unions — one member of the other
   * at a time: a member that stands where some member of the union does is absorbed, one whose
   * join with some member of the union is one type is kept as a member of its own, and one with
   * nothing in common with any makes the join `dyn`, "not one type". The members stay in
   * written order, the union's all kept.
   */
  private goOnJoiningKin(open: OpenJoin, answered: CelType | undefined): CelType | undefined {
    const { left, right, answers: kept } = open;
    const union = (left.kind === "union" ? left : right) as UnionType;
    const other = union === left ? right : left;
    const members = other.kind === "union" ? other.members : [other];
    let answer = answered;
    for (; open.at < members.length; open.at += 1) {
      const member = members[open.at]!;
      if (open.folded === 0 && union.members.some((held) => this.assignable(member, held))) continue;
      while (answer === undefined || isDyn(answer)) {
        if (open.folded === union.members.length) return DYN;
        const held = union.members[open.folded]!;
        open.folded += 1;
        answer = this.askJoin(member, held);
        if (answer === undefined) return undefined;
      }
      kept.push(member);
      open.folded = 0;
      answer = undefined;
    }
    return unionJoining(union === left ? [...union.members, ...kept] : [...kept, ...union.members], this.equality);
  }

  /** Two tuples of as many positions join position by position, after their rest: the join of the rests they have. */
  private goOnJoiningTuples(open: OpenJoin, left: ListType, right: ListType, answered: CelType | undefined): CelType | undefined {
    const prefix = left.prefixElements!;
    let answer = answered;
    if (open.at === 0) {
      const [rest, other] = [left.additionalElements, right.additionalElements];
      if (rest !== undefined && other !== undefined) {
        answer ??= this.askJoin(rest, other);
        if (answer === undefined) return undefined;
        open.joined = answer;
        answer = undefined;
      } else {
        open.joined = rest ?? other ?? open.joined;
      }
      open.at = 1;
    }
    while (open.answers.length < prefix.length) {
      const at = open.answers.length;
      answer ??= this.askJoin(prefix[at]!, right.prefixElements![at]!);
      if (answer === undefined) return undefined;
      open.answers.push(answer);
      answer = undefined;
    }
    const closed = left.additionalElements === undefined && right.additionalElements === undefined;
    return tupleJoining(open.answers.map((position) => this.held(position)), closed ? undefined : this.held(open.joined), this.equality);
  }

  /** The key, then the record's members as one type, then the other side's value, then the join of the two. */
  private goOnJoiningRecordAsMap(
    open: OpenJoin,
    record: RecordType,
    other: RecordType | MapType,
    answered: CelType | undefined,
  ): CelType | undefined {
    const { answers } = open;
    let answer = answered;
    if (answers.length === 0) {
      const key = other.kind === "map" ? (answer ?? this.askJoin(STRING, other.key)) : STRING;
      if (key === undefined) return undefined;
      answers.push(key);
      answer = undefined;
      foldMembers(open, record);
    }
    while (answers.length < 3) {
      const value = answers.length === 2 && other.kind === "map" ? other.value : this.goOnFolding(open, answer);
      if (value === undefined) return undefined;
      answers.push(value);
      answer = undefined;
      if (answers.length === 2 && other.kind === "record") foldMembers(open, other);
    }
    const value = answer ?? this.askJoin(answers[1]!, answers[2]!);
    return value && mapOf(answers[0]!, this.held(value));
  }

  /** The type `open.members` join as, one after another. */
  private goOnFolding(open: OpenJoin, answered: CelType | undefined): CelType | undefined {
    if (answered !== undefined) open.joined = answered;
    while (open.folded < open.members.length) {
      const member = open.members[open.folded]!;
      open.folded += 1;
      const joined = this.askJoin(open.joined, member);
      if (joined === undefined) return undefined;
      open.joined = joined;
    }
    return open.joined;
  }
}

/** Whether asking a pair again would cost more than looking its answer up. */
function costsToAskAgain(open: OpenEquality | OpenAssignment): boolean {
  return open.walked || open.asked > ASKED_AGAIN_LIMIT;
}

function nextCandidate(parts: OpenParts): void {
  parts.candidate += 1;
  parts.asked = 0;
}

/** Whether one pair beneath standing decides an open one: a type that is no union, where a union is wanted. */
function standsWhereOneDoes(open: OpenAssignment): boolean {
  return open.from.kind !== "union" && open.to.kind === "union";
}

/** The same fields carrying a set, each the same set: canonical order makes it a comparison in order. */
function fieldEnumsEqual(
  left: ReadonlyMap<string, readonly FieldEnumValue[]> | undefined,
  right: ReadonlyMap<string, readonly FieldEnumValue[]> | undefined,
): boolean {
  if ((left?.size ?? 0) !== (right?.size ?? 0)) return false;
  for (const [field, values] of left ?? []) {
    const held = right!.get(field);
    if (!held || held.length !== values.length) return false;
    if (values.some((value, at) => compareFieldEnumValues(value, held[at]!) !== 0)) return false;
  }
  return true;
}

function namesEqual(left: ReadonlySet<string> | undefined, right: ReadonlySet<string> | undefined): boolean {
  if ((left?.size ?? 0) !== (right?.size ?? 0)) return false;
  for (const name of left ?? []) if (!right!.has(name)) return false;
  return true;
}

/**
 * How many type nodes a printed type writes before it is cut: a type a check reports or a
 * message names can hold more than any reader wants, and a shared graph prints as a tree.
 */
export const TYPE_TEXT_NODE_LIMIT: number = typeText.typeTextNodeLimit;

/**
 * How a type is written. `top` collapses a list or map of `dyn` to its bare name,
 * which is how the whole type of an expression is reported.
 *
 * **Written whole up to {@link TYPE_TEXT_NODE_LIMIT} type nodes, then cut.** Printing walks
 * the type in pre-order — a union's members in order, a container's arguments in order, a
 * record as its one name — and each type node written counts one (a union writes only its
 * members). The node that would exceed the limit is written `...` and printing stops there,
 * every open bracket closed, so the text is bounded by the limit whatever the type's size.
 * This is the one writer of a type a check reports and a message names.
 */
export function formatType(type: CelType, top = false): string {
  return writtenType(type, top, TYPE_TEXT_NODE_LIMIT);
}

/**
 * A type written whole, however large — the text a signature and the environment's listing
 * are identified by, which a cut would let two different types share. Never shown as a
 * checked type: that is {@link formatType}'s.
 */
export function exactTypeText(type: CelType, top = false): string {
  return writtenType(type, top, Infinity);
}

/** A type whose arguments, or a union's members, are being written: the next one, and what stands between and after them. */
interface OpenTypeText {
  readonly holder: OpenTypeText | undefined;
  readonly types: readonly CelType[];
  readonly separator: string;
  readonly close: string;
  at: number;
}

/** A type's text, cut at `limit` type nodes (at least one), written off a heap list. */
function writtenType(type: CelType, top: boolean, limit: number): string {
  const whole = textWithoutWalk(type, top);
  if (whole !== undefined) return whole;
  const text: string[] = [];
  let written = 0;
  let stopped = false;
  let next: CelType | undefined = type;
  let open: OpenTypeText | undefined;
  for (;;) {
    if (next === undefined) {
      if (open === undefined) return text.join("");
      if (stopped || open.at === open.types.length) {
        text.push(open.close);
        open = open.holder;
        continue;
      }
      if (open.at > 0) text.push(open.separator);
      next = open.types[open.at]!;
      open.at += 1;
    }
    const held: CelType = next;
    next = undefined;
    // A union writes only its members, so it counts none of its own.
    if (held.kind === "union") {
      open = { holder: open, types: held.members, separator: "|", close: "", at: 0 };
    } else if (written === limit) {
      text.push("...");
      stopped = true;
    } else {
      written += 1;
      const name = textWithoutWalk(held, false);
      if (name !== undefined) {
        text.push(name);
      } else {
        text.push(held.kind === "nominal" ? held.name : held.kind, "<");
        open = { holder: open, types: argumentsOf(held), separator: ", ", close: ">", at: 0 };
      }
    }
  }
}

/** The text of a type written with no type beneath it; nothing where it has arguments or members. */
function textWithoutWalk(type: CelType, top: boolean): string | undefined {
  switch (type.kind) {
    case "dyn":
      return "dyn";
    case "primitive":
      return PRIMITIVE_PRINTED[type.name];
    case "record":
      // An unnamed record is the shape a map has at runtime, and that is how a
      // message names it; its fields are what a diagnostic lists, not its type.
      return type.name ?? "map";
    case "parameter":
      return type.name;
    case "nominal":
      return type.args.length === 0 ? type.name : undefined;
    case "list":
      return top && isDyn(type.element) ? "list" : undefined;
    case "map":
      return top && isDyn(type.key) && isDyn(type.value) ? "map" : undefined;
    default:
      return undefined;
  }
}

/** The types a container's text writes between its brackets. */
function argumentsOf(type: CelType): readonly CelType[] {
  switch (type.kind) {
    case "list":
      return [type.element];
    case "map":
      return [type.key, type.value];
    case "optional":
      return [type.value];
    case "nominal":
      return type.args;
    default:
      return [];
  }
}

/** The numeric types, over which CEL compares and converts across type. */
const NUMERIC = new Set<PrimitiveName>(["int", "uint", "double"]);

export function isNumeric(type: CelType): boolean {
  return type.kind === "primitive" && NUMERIC.has(type.name);
}

/**
 * The type with every unresolved type parameter replaced by `dyn` — the last step before a
 * type is REPORTED.
 *
 * cel-spec's rule is that an unresolved parameter behaves as `dyn` wherever it is used, and
 * the type handed out is a use like any other: a consumer that reads `list<T>` has to know
 * what `T` means to this engine, and the answer is "nothing — it was never resolved". A
 * parameter survives only where it is DECLARED: a signature's text, a nominal type's
 * parameter list.
 */
export function withoutParameters(type: CelType): CelType {
  return rewriteType(type, WITHOUT_PARAMETERS);
}

/** What one rewrite of a whole type does at each type it reaches. */
export interface TypeRewrite {
  /** The answer for a type that needs none of its parts; nothing where they are rewritten first. */
  leaf(type: CelType): CelType | undefined;
  /** Pushes the parts rewritten first, in order. */
  pushParts(type: CelType, parts: CelType[]): void;
  /**
   * The type over its parts' answers, `parts` from `from` on; `moved` where some answer is not
   * the part itself. A union or a tuple is built through `answers`, the walk's own.
   */
  rebuild(type: CelType, parts: readonly CelType[], from: number, moved: boolean, answers: TypeAnswers): CelType;
  /** Whether each type object is answered once per call, so a shared part stays shared. */
  readonly once: boolean;
}

/** A type whose parts are being rewritten in place on the walk's one list: from `from`, `at` the next. */
interface OpenRewrite {
  readonly holder: OpenRewrite | undefined;
  readonly type: CelType;
  readonly from: number;
  at: number;
  moved: boolean;
}

/** A type rebuilt from its parts up, each part before the type holding it and left to right, on a heap list. */
export function rewriteType(type: CelType, rewrite: TypeRewrite): CelType {
  const whole = rewrite.leaf(type);
  if (whole !== undefined) return whole;
  let answered: Map<CelType, CelType> | undefined;
  const answers = new TypeAnswers();
  const parts: CelType[] = [];
  let open: OpenRewrite = { holder: undefined, type, from: 0, at: 0, moved: false };
  rewrite.pushParts(type, parts);
  for (;;) {
    let answer: CelType | undefined;
    if (open.at < parts.length) {
      const part = parts[open.at]!;
      answer = rewrite.leaf(part) ?? answered?.get(part);
      if (answer === undefined) {
        open = { holder: open, type: part, from: parts.length, at: parts.length, moved: false };
        rewrite.pushParts(part, parts);
        continue;
      }
    } else {
      answer = rewrite.rebuild(open.type, parts, open.from, open.moved, answers);
      if (open.holder === undefined) return answer;
      if (rewrite.once) (answered ??= new Map()).set(open.type, answer);
      while (parts.length > open.from) parts.pop();
      open = open.holder;
    }
    if (answer !== parts[open.at]) {
      parts[open.at] = answer;
      open.moved = true;
    }
    open.at += 1;
  }
}

/** Pushes one list's types onto another, however many they are. */
export function pushTypes(types: readonly CelType[], onto: CelType[]): void {
  for (const type of types) onto.push(type);
}

/** {@link withoutParameters}, one type at a time. */
const WITHOUT_PARAMETERS: TypeRewrite = {
  once: true,
  leaf(type) {
    countTypeVisit();
    if (type.kind === "parameter") return DYN;
    return type.kind === "dyn" || type.kind === "primitive" ? type : undefined;
  },
  pushParts(type, parts) {
    switch (type.kind) {
      case "list":
        if (!type.prefixElements) parts.push(type.element);
        else pushTypes(type.prefixElements, parts);
        if (type.additionalElements !== undefined) parts.push(type.additionalElements);
        return;
      case "map":
        parts.push(type.key, type.value);
        return;
      case "optional":
        parts.push(type.value);
        return;
      case "union":
        return pushTypes(type.members, parts);
      case "nominal":
        return pushTypes(type.args, parts);
      case "record":
        for (const held of type.fields.values()) parts.push(held);
        if (type.additionalFields !== undefined) parts.push(type.additionalFields);
        for (const part of type.patternParts ?? []) {
          for (const entry of part.fields) if (entry.type !== undefined) parts.push(entry.type);
          if (part.additionalFields !== undefined) parts.push(part.additionalFields);
        }
    }
  },
  rebuild(type, parts, from, moved, answers) {
    if (type.kind === "union") return answers.unionOf(parts.slice(from));
    if (!moved) return type;
    switch (type.kind) {
      case "list": {
        if (!type.prefixElements) return listOf(parts[from]!);
        const rest = from + type.prefixElements.length;
        return answers.tupleOf(parts.slice(from, rest), type.additionalElements && parts[rest]);
      }
      case "map":
        return mapOf(parts[from]!, parts[from + 1]!);
      case "optional":
        return optionalOf(parts[from]!);
      case "nominal":
        return { ...type, args: parts.slice(from) };
      case "record":
        return rebuiltRecord(type, parts, from);
      default:
        return type;
    }
  },
};

/** A record over its parts' answers, in the order {@link WITHOUT_PARAMETERS} pushes them. */
function rebuiltRecord(type: RecordType, answers: readonly CelType[], from: number): RecordType {
  let at = from;
  const next = () => answers[at++]!;
  const fields = new Map<string, CelType>();
  for (const name of type.fields.keys()) fields.set(name, next());
  const additional = type.additionalFields === undefined ? undefined : next();
  const parts = type.patternParts?.map((part): PatternPart => {
    const entries = part.fields.map((entry): PatternField => {
      const held = entry.type === undefined ? undefined : next();
      return held === entry.type ? entry : { pattern: entry.pattern, type: held };
    });
    return { fields: entries, ...(part.additionalFields === undefined ? {} : { additionalFields: next() }) };
  });
  return recordOf(fields, additional, type.absentFields, type.name, parts, type.fieldEnums);
}

/** Whether `type` admits a null value — a null, or a union holding one. */
export function admitsNull(type: CelType): boolean {
  if (type.kind === "primitive") return type.name === "null";
  if (type.kind === "union") return type.members.some(admitsNull);
  return false;
}

/** The type with every null taken out of it; `dyn` and a bare null are unchanged. */
export function withoutNull(type: CelType): CelType {
  return withoutNullJoining(type, typesEqual);
}

function withoutNullJoining(type: CelType, equal: TypeEquality): CelType {
  if (type.kind !== "union") return type;
  const members = type.members.filter((member) => !admitsNull(member));
  return members.length === 0 ? type : unionJoining(members, equal);
}

/**
 * Whether a value of `from` may stand where `to` is wanted.
 *
 * `dyn` passes both ways; a nominal type accepts only itself (its base is a
 * different type); a union passes where every member does, and accepts a value any
 * member accepts. Numeric types do **not** convert implicitly — CEL's cross-type
 * arithmetic and comparison are declared overloads, not coercions.
 */
export function assignable(from: CelType, to: CelType): boolean {
  countTypeVisit();
  return assignableWithoutWalk(from, to) ?? new TypePairs().walkAssignable(from, to, false);
}

/** {@link assignable} where it needs no walk beneath the two; nothing where it does. */
function assignableWithoutWalk(from: CelType, to: CelType): boolean | undefined {
  // Every type stands where it is itself wanted.
  if (from === to || isDyn(from) || isDyn(to)) return true;
  // An unresolved parameter is an unknown type: it stands where anything is wanted and
  // accepts anything, exactly as `dyn` does. What it does NOT have is members — asking
  // for one has no answer, and the checker refuses there rather than here.
  if (to.kind === "parameter" || from.kind === "parameter") return true;
  if (from.kind === "primitive" && to.kind === "primitive") return from.name === to.name;
  return undefined;
}

/** The type of every member a record may hold: each field, each part's patterns and undeclared members, then its own undeclared members'. */
export function recordMemberTypes(record: RecordType): CelType[] {
  const types = [...record.fields.values()];
  for (const part of record.patternParts ?? []) {
    for (const entry of part.fields) if (entry.type !== undefined) types.push(entry.type);
    if (part.additionalFields !== undefined) types.push(part.additionalFields);
  }
  if (record.additionalFields !== undefined) types.push(record.additionalFields);
  return types;
}

/**
 * The one type both arms can be. Unlike assignability this is symmetric, and it is
 * what an aggregate literal's elements and a ternary's branches are reduced through:
 * nothing in common is `dyn`, which is CEL's own reading of a heterogeneous literal.
 *
 * **An unresolved parameter yields to the other side**, so the element type of
 * `[[[[]]]], [], [[[]]]]` is the deepest list rather than `dyn`: an empty aggregate
 * says nothing about its elements and must not erase what a sibling does say.
 *
 * **Null is joined apart**: the two sides are joined without it and null is added back
 * where either admitted it, a side that is only null joining as the other side plus null,
 * so `c ? x : null` is `T|null`. And a union joined with a type it includes is that union.
 *
 * **A union joined with a type it does not include widens by kin** (`TypePairs.goOnJoiningKin`).
 */
export function unify(left: CelType, right: CelType): CelType {
  return new TypePairs().join(left, right, false);
}

/** Whether a type admits null and nothing else: taking null out of it would leave it as it is. */
function isNull(type: CelType): boolean {
  if (type.kind === "union") return type.members.every(isNull);
  return type.kind === "primitive" && type.name === "null";
}

/**
 * The value type of the string-keyed map a record is: every field, pattern and undeclared
 * member type joined — what a record joined with a map or another record's shape reads. A
 * record holding no member type answers an unresolved parameter, as an empty map literal does.
 */
export function recordValueType(record: RecordType): CelType {
  return new TypePairs().recordValue(record);
}
