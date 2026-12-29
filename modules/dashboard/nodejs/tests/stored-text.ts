import { readDeclaration } from "@telorun/analyzer";
import type { DeclarationReader } from "../src/measured-document.js";

/** `ctx.readDeclaration` as the runtime answers it. */
export const reader: DeclarationReader = {
  readDeclaration(text) {
    const { findings, document } = readDeclaration(text);
    return { diagnostics: findings.map((finding) => ({ ...finding, severity: "error" })), ...(document && { document }) };
  },
};
