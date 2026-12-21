/**
 * Signature help inside a CEL body: the signature of the module call or macro
 * the cursor is writing the arguments of, with the argument under the cursor
 * active.
 *
 * TEXTUAL, like completion's cursor chain, because it fires while the call is
 * unfinished — `Billing.total(items, ` does not parse — and a parse-first
 * approach would go silent exactly when help is asked for. The scan tracks
 * brackets and string literals, so a comma inside a list or a quoted string is
 * not an argument separator. Which receivers are modules, and what a call binds
 * to, stay the analyzer's answers.
 */
import {
  parseToAst,
  type AstDocument,
  type CelScope,
  type ManifestAnalysis,
} from "@telorun/analyzer";
import type { SignatureHelpResult } from "../types.js";
import { bodyStart, celMemberReceiver } from "../cel/cursor-chain.js";
import {
  globalMacros,
  macroReceiversOf,
  macroSignatureInfo,
  macroSignatures,
  namespaceMacros,
  receiverMacros,
} from "../cel/macros.js";
import { describeFunction, functionSignature } from "../cel/module-calls.js";
import { resolveNodeAtPosition } from "../completions/resolve-node.js";
import { docIdentity } from "../doc-identity.js";

interface Frame {
  /** The callee of a call's parenthesis — its name, and the expression it is a
   *  method of; undefined for any other bracket. */
  call?: { receiver?: string; name: string };
  commas: number;
}

/** The name immediately before a `(`. */
const CALLEE = /(?<!\w)([A-Za-z_][A-Za-z0-9_]*)\s*$/;

function calleeOf(before: string): Frame["call"] {
  const match = CALLEE.exec(before);
  if (!match) return undefined;
  const head = before.slice(0, match.index).trimEnd();
  if (!head.endsWith(".")) return { name: match[1]! };
  const receiver = celMemberReceiver(before.trimEnd());
  return receiver === undefined ? undefined : { receiver, name: match[1]! };
}

/** The innermost bracket still open at the end of `source`. */
function openFrame(source: string): Frame | undefined {
  const stack: Frame[] = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === '"' || c === "'") {
      // Skip the literal, honouring escapes; an unterminated one runs to the end.
      for (i++; i < source.length && source[i] !== c; i++) {
        if (source[i] === "\\") i++;
      }
      continue;
    }
    if (c === "(") {
      const call = calleeOf(source.slice(0, i));
      stack.push({ ...(call ? { call } : {}), commas: 0 });
    } else if (c === "[" || c === "{") {
      stack.push({ commas: 0 });
    } else if (c === ")" || c === "]" || c === "}") {
      stack.pop();
    } else if (c === "," && stack.length > 0) {
      stack[stack.length - 1]!.commas++;
    }
  }
  return stack[stack.length - 1];
}

/** Every form of the macro a call names, the first that takes the argument
 *  under the cursor active. */
function macroHelp(
  scope: CelScope,
  call: NonNullable<Frame["call"]>,
  commas: number,
): SignatureHelpResult | undefined {
  const { receiver, name } = call;
  const receivers = receiver === undefined ? [] : macroReceiversOf(scope, receiver);
  let forms = receiver === undefined ? globalMacros(scope) : namespaceMacros(scope, receiver);
  if (receiver !== undefined && forms.length === 0) {
    forms = receiverMacros(scope, receivers.length > 0 ? receivers : ["list", "map", "optional"]);
  }
  const signatures = forms
    .filter((macro) => macro.name === name)
    .flatMap((macro) =>
      macroSignatures(macro, receivers.length > 0 ? receivers : undefined).map((label) => ({
        ...macroSignatureInfo(label),
        documentation: macro.summary,
      })),
    );
  if (signatures.length === 0) return undefined;
  const fitting = signatures.findIndex((s) => s.parameters.length > commas);
  const activeSignature = fitting < 0 ? signatures.length - 1 : fitting;
  return {
    signatures,
    activeSignature,
    activeParameter: Math.min(commas, signatures[activeSignature]!.parameters.length - 1),
  };
}

export function buildSignatureHelp(
  text: string,
  line: number,
  character: number,
  docs: AstDocument[] | undefined,
  analysis: ManifestAnalysis | undefined,
): SignatureHelpResult | undefined {
  const query = analysis?.celScope;
  if (!query) return undefined;
  const astDocs = docs ?? parseToAst(text);
  const resolved = resolveNodeAtPosition(text, astDocs, line, character);
  if (!resolved?.cel) return undefined;
  const { segment, offset } = resolved.cel;

  const start = bodyStart(text, segment);
  const frame = openFrame(segment.source.slice(0, Math.max(0, offset - start)));
  if (!frame?.call) return undefined;

  const identity = docIdentity(astDocs[resolved.docIndex]);
  const resource = query.resourceFor(identity.kind, identity.name);
  if (!resource) return undefined;
  const scope = query.scopeAt(resource, resolved.concretePath ?? "");
  if (frame.call.receiver === undefined || !scope.moduleNames.has(frame.call.receiver)) {
    return macroHelp(scope, frame.call, frame.commas);
  }
  const qualified = `${frame.call.receiver}.${frame.call.name}`;
  const fn = scope.moduleFunction(qualified);
  if (!fn) return undefined;

  const signature = functionSignature(qualified, fn);
  const documentation = describeFunction(fn, scope.moduleCallFlags(qualified));
  return {
    signatures: [
      {
        label: signature.label,
        parameters: signature.parameters,
        ...(documentation ? { documentation } : {}),
      },
    ],
    activeSignature: 0,
    activeParameter: Math.min(frame.commas, Math.max(0, fn.params.length - 1)),
  };
}
