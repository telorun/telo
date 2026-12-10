import type { Actor } from "@telorun/authz";
import type { Row, Storage } from "./storage.js";

/** An actor written as two nullable columns: the issuer (null for this application's own callers) and the subject. */
export function actorOf<Column extends string>(
  storage: Storage<Column>,
  row: Row,
  issuerColumn: string,
  subjectColumn: string,
): Actor {
  return { issuer: storage.optionalText(row, issuerColumn), subject: storage.text(row, subjectColumn) };
}
