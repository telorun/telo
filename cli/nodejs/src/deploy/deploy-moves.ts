import type { TargetEnvironment } from "@telorun/deploy-protocol";

/** The moves of environments between targets, as a drain and a stage's move both make them. */

/** How often the moves are looked at. */
const MOVE_LOOK_MS = 2000;

/** Reads until nothing more moves by itself, and answers what was read last. */
export async function followMoves<Read>(read: () => Promise<Read>, settled: (last: Read) => boolean, pauseFor: (ms: number) => Promise<void>): Promise<Read> {
  for (;;) {
    const last = await read();
    if (settled(last)) return last;
    await pauseFor(MOVE_LOOK_MS);
  }
}

/** One line of an environment's move: `moved`, `moving …`, `blocked <code> <message>`, `waiting`, or its name alone where nothing moved it. */
export function moveLine(item: TargetEnvironment): string {
  const name = `${item.app.slug} · ${item.stage.slug}${item.environment.deletedAt ? " (deleted)" : ""}`;
  const move = item.move;
  if (!move) return `  ${name}`;
  switch (move.status) {
    case "moving":
      return `  ${name}  moving${move.deployment ? ` (${move.deployment.status})` : ""}`;
    case "blocked":
      return `  ${name}  blocked ${move.error?.code ?? ""} ${move.error?.message ?? ""}${move.error?.detail ? ` (${move.error.detail})` : ""}`;
    default:
      return `  ${name}  ${move.status}`;
  }
}
