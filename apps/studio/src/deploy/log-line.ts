import type { LogEvent } from "@telorun/deploy-protocol";

/** One line of the log view for an event of a log stream; null for the events that show nothing. */
export function logLineText(event: LogEvent): string | null {
  switch (event.type) {
    case "line": {
      const text = event.kind === "record" ? `${event.level ?? event.severity ?? ""} ${event.message ?? ""}`.trim() : (event.text ?? "");
      return `${event.instance}  ${text}${event.truncated ? " …" : ""}`;
    }
    case "instance":
      return `${event.instance} ${event.state} (run ${event.run})`;
    case "gap":
      return `${event.dropped === null ? "lines" : `${event.dropped} lines`} missing${event.instance ? ` of ${event.instance}` : ""}: ${event.reason}`;
    case "end":
      return `end: ${event.message || event.code}`;
    case "live":
      return null;
  }
}
