export {
  buildCelEnvironment,
  CATALOG_PLACEHOLDERS,
  DIALECT_SUPPLIED_LIBRARIES,
  buildCelLanguageEnvironment,
  celBuiltinFunctions,
  celFunctionCatalog,
  type CelHandlers,
} from "./cel/environment.js";
// `namespaceDispatchOf` is the ONE adapter a host's dispatch table crosses to
// become the engine's namespace seam — exported because the analyzer evaluates
// rule conditions and function bodies through the same table, and a second
// adapter is what let it convert arguments differently from the kernel.
export {
  compileExpression,
  namespaceDispatchOf,
  siteEnvironment,
  type CelProgramSite,
} from "./cel/compile.js";
export {
  interpolationShape,
  literalFragments,
  readInterpolationHoles,
  type HoleReading,
  type InterpolationHole,
  type InterpolationShape,
} from "./cel/interpolation-holes.js";
export {
  EACH_SEGMENT,
  ELEMENT_SEGMENT,
  PRESENCE_SEGMENT,
  extractAccessChains,
  extractReadChains,
  extractValueReadChains,
  INDEX_SEGMENT,
  schemaConjuncts,
  validateChainAgainstSchema,
} from "./cel/analyze.js";
export {
  auditCalls,
  explainUnresolved,
  type CallAudit,
  type ModuleCallFlags,
} from "./cel/diagnose.js";
// The rewrite, its reader, and the activation key the kernel binds a scope's
// dispatch table under. The unbound message and the receiver and bound-name
// walks are read inside this package only.
// `ModuleCallTypeResolver` is here because `AnalyzeEnv` names it: an exported
// interface whose field type cannot be named is not usable from outside.
export {
  celNamespaceNames,
  EVALUATION_NOW_KEY,
  MODULE_CALL_DISPATCH_KEY,
  moduleCallNames,
  moduleCallOf,
  type ModuleCallDispatch,
  type ModuleCallTypeResolver,
} from "./cel/module-call.js";
export { walkCelExpressions } from "./cel/walk.js";
export {
  literalValueOf,
  writtenCalls,
  type LiteralValue,
  type WrittenArgument,
  type WrittenCall,
} from "./cel/literal-argument.js";

export { celEngine } from "./engines/cel.js";
export {
  includeBytesEngine,
  includeTextEngine,
  normalizeIncludePath,
  normalizeModulePath,
  type NormalizedIncludePath,
} from "./engines/include.js";
export { interpolateEngine } from "./engines/interpolate.js";
export { literalEngine } from "./engines/literal.js";
export { modulePathEngine } from "./engines/module-path.js";
export { nativePathEngine, parseNativePath, type NativePathTarget } from "./engines/native-path.js";
export { pathChainOfSource, pathEngine } from "./engines/path.js";
export {
  parseRefSource,
  REF_MEMBER_INVALID,
  refEngine,
  refRefusalMessage,
  type ParsedRef,
  type RefIndex,
  type RefRefusal,
  type RefVerdict,
} from "./engines/ref.js";
export {
  buildExpansionTags,
  EXPANSION_MARKER,
  EXPANSION_TAGS,
  expansionBody,
  expansionShapeCode,
  expansionTagLabel,
  expansionTagOf,
  isExpansionSentinel,
  isExpansionTag,
  SPLICE_KEY,
  type ExpansionSentinel,
  type ExpansionTag,
  type ExpansionTagMisuse,
} from "./expansion-tags.js";
export {
  documentTagFindings,
  teloTags,
  YAML_TAGS,
  type DocumentTagFindings,
  type TagFinding,
  type TagProblem,
} from "./tag-refusals.js";
export { sqlEngine, isParameterizedSql, type ParameterizedSql } from "./engines/sql.js";

export { TemplatingEngineRegistry } from "./registry.js";
export {
  builtinEngines,
  celExpressionsOf,
  createDefaultRegistry,
  defaultRegistry,
  producedTypeOf,
  repeatableSource,
} from "./builtins.js";
export type {
  AnalyzeEnv,
  AnalyzeResult,
  CallArgument,
  CallSite,
  CompileEnv,
  DiagnosticFix,
  EngineDiagnostic,
  EngineFileClaim,
  ExpressionRegion,
  TemplatingEngine,
} from "./engine.js";

export {
  CEL_ENGINE,
  INCLUDE_BYTES_ENGINE,
  INCLUDE_ENGINE_NAMES,
  INCLUDE_TEXT_ENGINE,
  isIncludeSentinel,
  isModulePathSentinel,
  isNativePathSentinel,
  isPathSentinel,
  isRefSentinel,
  isTaggedSentinel,
  makeTaggedSentinel,
  MODULE_FILE_ENGINE_NAMES,
  MODULE_PATH_ENGINE,
  NATIVE_PATH_ENGINE,
  PATH_ENGINE,
  plainChainOf,
  REF_ENGINE,
  type RefSentinel,
  type TaggedSentinel,
} from "./sentinel.js";
export { buildCustomTags, defaultCustomTags, type ManifestTag } from "./yaml-tags.js";
