//! Where a named SHAPE can be referenced from a declaration's contract or signature. A PARTIAL
//! twin of `../../nodejs/src/contract-shapes.ts`: a kind document's shape fields; the instance and
//! forwarding field lists and the `!ref` walk are read by nothing here.

/// A kind document's contract and signature — each holds a shape at its root or at any depth.
pub const KIND_SHAPE_FIELDS: [&str; 4] = ["inputType", "outputType", "params", "returns"];
