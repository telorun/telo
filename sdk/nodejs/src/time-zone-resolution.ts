/**
 * One zone a transport proposes for the viewer it serves, in the order it prefers
 * them (`ctx.resolveTimeZone`, the protocol's `TimeZone.Resolve`).
 *
 * `suppliedBy` says who wrote `timeZone`: `application` for one the application's
 * own data or configuration produced (a zone a user picked and the app stored), so
 * a name that is no zone is a defect its author must see; `client` for one the
 * viewer's client reported (a cookie, a header), which may be stale or forged.
 */
export interface TimeZoneCandidate {
  /** The zone name proposed, as received. */
  readonly timeZone: string;
  /** Where the name was read from, as the transport words it (`the tz query
   *  parameter`, `the zone cookie`); logged with a rejected candidate. */
  readonly source: string;
  readonly suppliedBy: "application" | "client";
}
