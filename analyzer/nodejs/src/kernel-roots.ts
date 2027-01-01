/**
 * The CEL roots the kernel binds. No imports: the author-schema fold every kind
 * is read through reaches this.
 */

/** The roots the kernel binds that an environment may not declare, and that no
 *  delegated site reads — `variables` aside, which the kernel writes in. */
export const KERNEL_ROOTS: readonly string[] = [
  "variables",
  "secrets",
  "needs",
  "resources",
  "ports",
  "request",
  "inputs",
  "steps",
  "self",
  "module",
];
