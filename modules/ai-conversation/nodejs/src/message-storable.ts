/** Whether a message holds raw bytes, which a JSON transcript cannot keep
 *  (media is stored by URI). */
export function holdsBytes(value: unknown): boolean {
  if (value instanceof Uint8Array) return true;
  if (Array.isArray(value)) return value.some(holdsBytes);
  if (typeof value === "object" && value !== null) return Object.values(value).some(holdsBytes);
  return false;
}

/** The ids of the tasks a message's `task-notification` parts tell the model of. */
export function notifiedTasks(message: unknown): string[] {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return [];
  const parts = content as Array<{ type?: unknown; kind?: unknown; taskId?: unknown }>;
  const ids = parts.flatMap((part) =>
    part.type === "text" && part.kind === "task-notification" && typeof part.taskId === "string" ? [part.taskId] : [],
  );
  return [...new Set(ids)];
}
