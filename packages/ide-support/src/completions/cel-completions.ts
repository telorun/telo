/**
 * Completion inside a CEL body.
 *
 * Every candidate comes from the scope the analyzer resolved for this exact
 * site, so the list is a claim that what it offers will type-check — not a
 * separate model of what CEL sees. Where the scope declares nothing (an open
 * node, a permissive contract, a live value) nothing is offered, which is the
 * honest answer rather than a guess.
 */
import type { CelScope, CelScopeQuery, CelSegment } from "@telorun/analyzer";
import type { MacroDefinition, MacroReceiver } from "@telorun/cel";
import type { CompletionResult, ReplaceRange } from "../types.js";
import { bodyStart, celCursorChain, celMemberReceiver } from "../cel/cursor-chain.js";
import {
  globalMacros,
  macroReceiversOf,
  macroSignatures,
  namespaceMacros,
  receiverMacros,
} from "../cel/macros.js";
import { describeFunction, functionSignature } from "../cel/module-calls.js";
import { celFunctions, celMemberSymbols, celRootSymbols, describeBinder, type CelSymbol } from "../cel/symbols.js";

/** The resource a cursor's document addresses. */
export interface CelCompletionTarget {
  kind?: string;
  name?: string;
}

/** Markdown listing every overload, with the function's own description above
 *  it. A single-signature function needs no list — its one signature is already
 *  on the detail line. */
function describeOverloads(signatures: string[], description?: string): string | undefined {
  if (signatures.length <= 1) return description;
  const list = signatures.map((s) => `- \`${s}\``).join("\n");
  return description ? `${description}\n\n${list}` : list;
}

function toResult(symbol: CelSymbol, replaceRange?: ReplaceRange): CompletionResult {
  return {
    label: symbol.name,
    kind: "property",
    detail: symbol.type,
    documentation: [symbol.description, describeBinder(symbol)].filter(Boolean).join("\n\n") || undefined,
    replaceRange,
  };
}

/**
 * One candidate per macro name, its forms folded in as overloads are. After a
 * member dot they sort behind the fields, which `~` does for any field name; at
 * a root position they sit among the built-ins.
 */
function macroResults(
  macros: readonly MacroDefinition[],
  sortPrefix: "~" | "z",
  receivers?: readonly MacroReceiver[],
): CompletionResult[] {
  const byName = new Map<string, MacroDefinition[]>();
  for (const macro of macros) byName.set(macro.name, [...(byName.get(macro.name) ?? []), macro]);
  return [...byName].map(([name, forms]) => {
    const signatures = forms.flatMap((m) => macroSignatures(m, receivers));
    return {
      label: name,
      kind: "value",
      detail:
        signatures.length > 1
          ? `${signatures[0]}  (+${signatures.length - 1} overloads)`
          : signatures[0],
      documentation: describeOverloads(signatures, forms[0]!.summary),
      sortText: `${sortPrefix}${name}`,
    };
  });
}

/** The macros offered after `<receiver>.`, by what the receiver is. */
function memberMacros(scope: CelScope, receiver: string): CompletionResult[] {
  const namespaced = namespaceMacros(scope, receiver);
  if (namespaced.length > 0) return macroResults(namespaced, "~");
  const receivers = macroReceiversOf(scope, receiver);
  return macroResults(receiverMacros(scope, receivers), "~", receivers);
}

/**
 * Candidates for the cursor inside `segment`.
 *
 * A member position (`req.|`) offers what the prefix declares, then the macros
 * its type takes — no functions, since a receiver-style call is rare next to a
 * field access and mixing them buries the fields. After a computed receiver
 * (`[1, 2].|`) only the macros apply. A root position offers the scope's names
 * first, then the global functions and macros the environment declares.
 *
 * In an accessor field's `!path` only a plain chain rooted at one of the field's
 * bindings is accepted, so only those bindings and their members are offered:
 * no function, no kernel global, no module call.
 */
export function celCompletions(
  text: string,
  segment: CelSegment,
  offset: number,
  concretePath: string,
  target: CelCompletionTarget,
  query: CelScopeQuery | undefined,
): CompletionResult[] {
  if (!query) return [];
  const resource = query.resourceFor(target.kind, target.name);
  if (!resource) return [];
  const scope = query.scopeAt(resource, concretePath);

  const chain = celCursorChain(text, segment, offset);
  const prefix = chain?.prefix ?? [];

  const bindings = scope.accessorBindings;
  if (bindings) {
    if (!chain?.member) {
      return celRootSymbols(scope)
        .filter((symbol) => bindings.includes(symbol.name))
        .map((symbol) => toResult(symbol));
    }
    return bindings.includes(prefix[0]!)
      ? celMemberSymbols(scope, prefix).map((symbol) => toResult(symbol))
      : [];
  }

  const start = bodyStart(text, segment);
  const receiver = celMemberReceiver(
    segment.source.slice(0, Math.max(0, Math.min(offset - start, segment.source.length))),
  );
  // Only a plain dotted chain names members the scope can list.
  if (receiver !== undefined && !/^[A-Za-z_]\w*(\s*\.\s*[A-Za-z_]\w*)*$/.test(receiver)) {
    return memberMacros(scope, receiver);
  }

  if (chain?.member) {
    // `<Module>.` offers the functions that module makes callable here — its own
    // through `Self` or its name, an import's exported ones through the alias.
    if (prefix.length === 1 && scope.moduleNames.has(prefix[0]!)) {
      return scope.moduleFunctionsOf(prefix[0]!).map(({ name, function: fn }) => {
        const qualified = `${prefix[0]}.${name}`;
        const about = describeFunction(fn, scope.moduleCallFlags(qualified));
        return {
          label: name,
          kind: "value" as const,
          detail: functionSignature(qualified, fn).label,
          ...(about ? { documentation: about } : {}),
        };
      });
    }
    const members = celMemberSymbols(scope, prefix).map((s) => toResult(s));
    return receiver === undefined ? members : [...members, ...memberMacros(scope, receiver)];
  }

  const roots = celRootSymbols(scope);
  const results = roots.map((s) => toResult(s));
  // A CEL type name (`double`, `int`, `string`) is registered as a variable of
  // type `type` AND as the conversion function of the same name. Both are real,
  // but two identical labels are two things an author cannot choose between, so
  // the callable form wins the slot and says it also names the type — that is
  // the form written at a root position.
  const typeNames = new Set(
    roots.filter((s) => s.celType?.kind === "primitive" && s.celType.name === "type").map((s) => s.name),
  );

  // Global functions only: a receiver-style one (`string.startsWith`) is
  // reachable through a member position, where the receiver's type is known.
  for (const fn of celFunctions(scope)) {
    if (fn.receiverType) continue;
    const alsoAType = typeNames.has(fn.name);
    if (alsoAType) {
      const at = results.findIndex((r) => r.label === fn.name);
      if (at >= 0) results.splice(at, 1);
    }
    results.push({
      label: fn.name,
      kind: "value",
      // One candidate per function, so the extra overloads are reported IN it
      // rather than as repeated labels: the count on the detail line, the
      // signatures themselves in the documentation.
      detail:
        fn.signatures.length > 1
          ? `${fn.signatures[0]}  (+${fn.signatures.length - 1} overloads)`
          : fn.signatures[0],
      documentation: describeOverloads(
        fn.signatures,
        alsoAType
          ? [fn.description, `Also names the CEL type \`${fn.name}\`.`].filter(Boolean).join("\n\n")
          : fn.description,
      ),
      // Sorted after the scope's own names: a variable is what an author is
      // reaching for at a root position far more often than a built-in.
      sortText: `z${fn.name}`,
    });
  }
  results.push(...macroResults(globalMacros(scope), "z"));
  return results;
}
