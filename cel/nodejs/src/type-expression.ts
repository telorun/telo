/**
 * Types as text: `list<int>`, `map<string, int>`, `optional<T>`, `Money<string>`.
 *
 * A host declares a variable's or a signature's type as a string, and the signature
 * data a port reads is text, so one grammar reads both. It is deliberately the same
 * spelling `exactTypeText` writes, so a type that round-trips through text is the type
 * it started as — which is what lets the definition listing and the signature data
 * be compared without a second parser. (`formatType` writes it too, cut past its bound.)
 *
 * A bare capital letter is a type **parameter**, which is how a signature says "the
 * same type here and there". A name the host registered as a nominal type resolves
 * to it; any other name is refused rather than guessed — as a
 * {@link CelUnknownTypeNameError}, which a caller holding the name's source may turn
 * into a verdict — because a misspelled type in a signature would otherwise register a
 * function nothing can call.
 */

import type { CelType, PrimitiveName } from "./cel-type.js";
import {
  BOOL,
  BYTES,
  DOUBLE,
  DYN,
  DURATION,
  INT,
  listOf,
  mapOf,
  NULL,
  optionalOf,
  parameterOf,
  STRING,
  TIMESTAMP,
  TYPE,
  UINT,
  WELL_KNOWN_TYPE_NAMES,
} from "./cel-type.js";

export class CelTypeExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CelTypeExpressionError";
  }
}

/**
 * A well-formed type expression naming a type nothing is registered under.
 *
 * It is **not** a `CelTypeExpressionError`, and the split is the whole point: that error
 * is about text this grammar cannot read, while this one is about a name the HOST and its
 * own registry disagree about. A caller that holds where the name was written can turn it
 * into a ranged verdict instead of a crash — which is what a namespace declaration built
 * out of a host's data does — and a caller that cannot still lets it fly.
 */
export class CelUnknownTypeNameError extends Error {
  /** The name nothing is registered under. */
  readonly typeName: string;

  constructor(typeName: string) {
    super(`no type is registered under the name ${JSON.stringify(typeName)}`);
    this.name = "CelUnknownTypeNameError";
    this.typeName = typeName;
  }
}

const PRIMITIVES: Readonly<Record<string, CelType>> = {
  dyn: DYN,
  int: INT,
  uint: UINT,
  double: DOUBLE,
  bool: BOOL,
  string: STRING,
  bytes: BYTES,
  null: NULL,
  null_type: NULL,
  type: TYPE,
  timestamp: TIMESTAMP,
  duration: DURATION,
};

const PARAMETER = /^[A-Z]$/;

/** What a name that is neither a primitive nor a parameter resolves to. */
export type NominalResolver = (name: string, args: readonly CelType[]) => CelType | undefined;

/**
 * Reads one type expression. `resolveNominal` is consulted for every name the
 * language itself does not define.
 */
export function parseTypeExpression(text: string, resolveNominal?: NominalResolver): CelType {
  const reader = new TypeReader(text, resolveNominal);
  const type = reader.read();
  reader.expectEnd();
  return type;
}

/**
 * What a name with its type arguments resolves to, read as this grammar reads one: CEL's own
 * types first — the well-known `google.protobuf.Timestamp` / `google.protobuf.Duration`
 * included — then a type parameter, then `resolveNominal`. Nothing where no type is
 * registered under the name; a language type given the wrong arguments is refused.
 */
export function resolveTypeName(
  name: string,
  args: readonly CelType[],
  resolveNominal?: NominalResolver,
): CelType | undefined {
  const wellKnown = WELL_KNOWN_TYPE_NAMES[name];
  if (wellKnown) return noArguments(name, args, PRIMITIVES[wellKnown as PrimitiveName]!);
  if (name === "list") return args.length === 1 ? listOf(args[0]!) : listOf(DYN);
  if (name === "map") return args.length === 2 ? mapOf(args[0]!, args[1]!) : mapOf(DYN, DYN);
  if (name === "optional") {
    if (args.length !== 1) {
      throw new CelTypeExpressionError("optional takes exactly one type argument");
    }
    return optionalOf(args[0]!);
  }
  const primitive = PRIMITIVES[name];
  if (primitive) return noArguments(name, args, primitive);
  if (PARAMETER.test(name)) return noArguments(name, args, parameterOf(name));
  return resolveNominal?.(name, args);
}

function noArguments(name: string, args: readonly CelType[], type: CelType): CelType {
  if (args.length > 0) throw new CelTypeExpressionError(`${name} takes no type arguments`);
  return type;
}

class TypeReader {
  private at = 0;

  constructor(
    private readonly text: string,
    private readonly resolveNominal?: NominalResolver,
  ) {}

  /**
   * Reads one type. A name whose arguments are still being read waits on a heap list, so a
   * type nested to any depth is read; each name is resolved once its arguments are.
   */
  read(): CelType {
    const open: { readonly name: string; readonly args: CelType[] }[] = [];
    for (;;) {
      const name = this.readName();
      this.skipSpace();
      if (this.text[this.at] === "<") {
        this.at += 1;
        open.push({ name, args: [] });
        continue;
      }
      let type = this.resolve(name, []);
      for (;;) {
        const holder = open.at(-1);
        if (holder === undefined) return type;
        holder.args.push(type);
        if (this.readsAnotherArgument()) break;
        open.pop();
        type = this.resolve(holder.name, holder.args);
      }
    }
  }

  expectEnd(): void {
    this.skipSpace();
    if (this.at !== this.text.length) {
      throw new CelTypeExpressionError(`${JSON.stringify(this.text)} is not one type expression`);
    }
  }

  private skipSpace(): void {
    while (this.text[this.at] === " ") this.at += 1;
  }

  private readName(): string {
    this.skipSpace();
    const from = this.at;
    while (this.at < this.text.length && /[A-Za-z0-9_.]/.test(this.text[this.at]!)) this.at += 1;
    if (this.at === from) {
      throw new CelTypeExpressionError(`${JSON.stringify(this.text)} names no type at offset ${from}`);
    }
    return this.text.slice(from, this.at);
  }

  /** Reads what follows a type argument: whether another one does, or the list is closed. */
  private readsAnotherArgument(): boolean {
    this.skipSpace();
    const next = this.text[this.at];
    if (next !== "," && next !== ">") {
      throw new CelTypeExpressionError(`${JSON.stringify(this.text)} has no closing '>' for its type arguments`);
    }
    this.at += 1;
    return next === ",";
  }

  private resolve(name: string, args: readonly CelType[]): CelType {
    const type = resolveTypeName(name, args, this.resolveNominal);
    if (type) return type;
    throw new CelUnknownTypeNameError(name);
  }
}
