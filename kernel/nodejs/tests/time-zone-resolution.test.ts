import type { Logger } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { CANDIDATE_REJECTED_EVENT, resolveTimeZone } from "../src/time-zone-resolution.js";

interface Recorded {
  level: "warn" | "debug";
  attributes: Record<string, unknown>;
  eventName?: string;
}

function recordingLog(): { log: Logger; records: Recorded[] } {
  const records: Recorded[] = [];
  const at =
    (level: Recorded["level"]) =>
    (_message: string, attributes?: Record<string, unknown>, options?: { eventName?: string }) =>
      records.push({ level, attributes: attributes ?? {}, eventName: options?.eventName });
  return { log: { warn: at("warn"), debug: at("debug") } as unknown as Logger, records };
}

const silent = { write: () => true } as unknown as NodeJS.WritableStream;

async function loaded(application: string, env: Record<string, string> = {}): Promise<Kernel> {
  const memory = new MemorySource();
  memory.set("app", application);
  const kernel = new Kernel({ sources: [memory], env, stdout: silent, stderr: silent });
  await kernel.load("memory://app");
  return kernel;
}

describe("ctx.resolveTimeZone", () => {
  it("answers the first candidate naming a zone, spelled as given, skipping and logging the rest by supplier", () => {
    const { log, records } = recordingLog();
    const zone = resolveTimeZone(
      [
        { timeZone: "Europe/Warsw", source: "the profile zone", suppliedBy: "application" },
        { timeZone: "Mars/Olympus", source: "the zone cookie", suppliedBy: "client" },
        { timeZone: "Asia/Calcutta", source: "the tz query parameter", suppliedBy: "application" },
        { timeZone: "Europe/Warsaw", source: "the default list", suppliedBy: "application" },
      ],
      "UTC",
      log,
    );
    expect(zone).toBe("Asia/Calcutta");
    expect(records).toEqual([
      {
        level: "warn",
        attributes: { "time_zone.source": "the profile zone", "time_zone.candidate": "Europe/Warsw" },
        eventName: CANDIDATE_REJECTED_EVENT,
      },
      {
        level: "debug",
        attributes: { "time_zone.source": "the zone cookie", "time_zone.candidate": "Mars/Olympus" },
        eventName: CANDIDATE_REJECTED_EVENT,
      },
    ]);
  });

  it("logs at most 64 characters of a rejected candidate", () => {
    const { log, records } = recordingLog();
    resolveTimeZone([{ timeZone: "x".repeat(70), source: "cookie", suppliedBy: "client" }], "UTC", log);
    expect(records[0]!.attributes["time_zone.candidate"]).toBe("x".repeat(64));
  });

  it("falls back to the Application's timeZone, and to UTC without one", async () => {
    const { log } = recordingLog();
    const reject = [{ timeZone: "CET", source: "cookie", suppliedBy: "client" as const }];
    const warsaw = await loaded(`kind: Telo.Application
metadata: { name: Zoned }
timeZone: Europe/Warsaw
`);
    const plain = await loaded(`kind: Telo.Application
metadata: { name: Plain }
`);
    try {
      expect(warsaw.resolveTimeZone(reject, log)).toBe("Europe/Warsaw");
      expect(plain.resolveTimeZone(reject, log)).toBe("UTC");
    } finally {
      await warsaw.teardown();
      await plain.teardown();
    }
  });
});

describe("the Application's timeZone", () => {
  const fromVariable = `kind: Telo.Application
metadata: { name: Reports }
timeZone: !cel "variables.tz"
variables:
  tz: { env: DEFAULT_TIME_ZONE, type: string, default: UTC }
`;

  it("is read from the variable it names", async () => {
    const kernel = await loaded(fromVariable, { DEFAULT_TIME_ZONE: "America/Argentina/Buenos_Aires" });
    try {
      expect(kernel.resolveTimeZone([], recordingLog().log)).toBe("America/Argentina/Buenos_Aires");
    } finally {
      await kernel.teardown();
    }
  });

  it("is refused at load when it names no zone, naming the key, the variable and the value", async () => {
    await expect(loaded(fromVariable, { DEFAULT_TIME_ZONE: "Nowhere" })).rejects.toMatchObject({
      code: "ERR_TIME_ZONE_UNKNOWN",
      message:
        `Telo.Application/Reports: timeZone reads variable 'tz' (env DEFAULT_TIME_ZONE), whose value "Nowhere" ` +
        `names no time zone — an abbreviation or one-segment name is not a time zone: write an IANA zone ` +
        `name in Area/Location form (Europe/Warsaw) or UTC.`,
    });
  });
});
