/** The Node checker for the `time-zone` Telo format: an IANA zone name, asked of
 *  `@telorun/cel`'s one predicate, so the format, the kernel's `timeZone:` and
 *  `ctx.resolveTimeZone` answer alike. Browser-safe. */

import { TZDATA_RELEASE, timeZoneNameRefusal, type TimeZoneNameRefusal } from "@telorun/cel";
import type { TeloFormatChecker } from "./telo-format.js";

/** Why a text is not a time zone, as every refusal of one words it. */
export function timeZoneRefusalReason(refusal: TimeZoneNameRefusal): string {
  switch (refusal.reason) {
    case "case":
      return `zone names are matched in exact case: write ${refusal.suggestion}`;
    case "offset":
      return "a fixed UTC offset is not a time zone: write an IANA zone name in Area/Location form (Europe/Warsaw) or UTC";
    case "single-segment":
      return "an abbreviation or one-segment name is not a time zone: write an IANA zone name in Area/Location form (Europe/Warsaw) or UTC";
    case "unknown":
      return `IANA tzdata ${TZDATA_RELEASE} has no zone of this name`;
  }
}

export const timeZoneChecker: TeloFormatChecker = {
  check(value) {
    const refusal = timeZoneNameRefusal(value);
    return refusal === undefined ? undefined : { reason: timeZoneRefusalReason(refusal), offset: 0 };
  },
};
