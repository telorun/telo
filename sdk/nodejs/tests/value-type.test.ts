import { describe, expect, it } from "vitest";
import { celDurationFromNanos, celTimestamp, celUint } from "../src/cel-value-identity.js";
import { PLAIN_ENCODINGS } from "../src/plain-encoding.js";
import {
  CEL_SCALAR_FORMS,
  decodePlainInteger,
  holdsSensitiveMember,
  hostContainsArgumentRefusal,
  hostContainsOf,
  hostEntryOf,
  hostAnchorOf,
  hostMediaTypeMismatch,
  isAbsoluteHostPath,
  markExactRendering,
  parseValueTypeEntry,
  readStructuralShapeSlot,
  readValueTypeSlot,
  redactedTextsOf,
  structuralShapeSchema,
  valueBrandBases,
  sensitiveMembersOf,
  VALUE_TYPES,
} from "../src/value-type.js";
import { composeUrl } from "../src/url-text.js";

describe("value-type vocabulary", () => {
  it("reads every entry, with an encoding on each non-live instance and none elsewhere", () => {
    const encodings = Object.fromEntries(
      [...VALUE_TYPES.values()].map((entry) => [entry.name, entry.encoding]),
    );
    expect(encodings).toEqual({
      "Telo.Bytes": "base64url",
      "Telo.Duration": "cel-duration",
      "Telo.ListenAddress": undefined,
      "Telo.Stream": undefined,
      "Telo.TcpPort": undefined,
      "Telo.Timestamp": "rfc3339",
      "Telo.UdpPort": undefined,
      "Telo.Uint64": undefined,
      "Telo.Url": "url-text",
    });
    expect(VALUE_TYPES.get("Telo.Uint64")?.celType).toBe("uint");
  });

  it("accepts an unsigned integer at the top of its range, in every representation", () => {
    const accepts = CEL_SCALAR_FORMS.uint!.range!.accepts;
    const max = 2n ** 64n - 1n;
    expect(accepts(celUint(max))).toBe(true);
    expect(accepts(max)).toBe(true);
    // A number is exact only up to 2^53 - 1; the literal of the top of the range
    // already reads as 2^64, so written as a number it is refused…
    expect(accepts(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(accepts(Number(max))).toBe(false);
    // …unless a validator's view rendered it, as a double, from the exact value.
    const view = { quota: Number(max) };
    markExactRendering(view, "quota");
    expect(accepts(view.quota, view, "quota")).toBe(true);
    expect(accepts(0)).toBe(true);
    expect(accepts(-1)).toBe(false);
    expect(accepts(2n ** 64n)).toBe(false);
    expect(accepts(1.5)).toBe(false);
  });

  it("refuses a token parameter with no pattern, and one beside another role", () => {
    const port = (parameter: Record<string, unknown>) =>
      parseValueTypeEntry("token.json", {
        name: "Telo.Port2",
        representation: "json",
        base: "integer",
        description: "x",
        parameters: [{ name: "protocol", ...parameter }],
      });
    expect(port({ token: { pattern: "[a-z]+" } }).parameters[0]!.token).toEqual({ pattern: "[a-z]+" });
    expect(port({ token: { pattern: "[a-z+]+", suffixSeparator: "+" } }).parameters[0]!.token).toEqual({ pattern: "[a-z+]+", suffixSeparator: "+" });
    expect(() => port({ token: { pattern: "x", suffixSeparator: "" } })).toThrow(/token.suffixSeparator must be a non-empty string when present/);
    expect(() => port({ token: {} })).toThrow(/token.pattern must be a non-empty string/);
    expect(() => port({ token: { pattern: "x", flags: "i" } })).toThrow(/token must be a mapping holding only 'pattern' and 'suffixSeparator'/);
    expect(() => port({ token: { pattern: "x" }, element: true })).toThrow(/declares 'token' beside another role/);
  });

  it("refuses a `celType` its base cannot carry, and one on an instance", () => {
    expect(() =>
      parseValueTypeEntry("wrong-base.json", {
        name: "Telo.Wrong",
        representation: "json",
        base: "number",
        celType: "uint",
        description: "x",
      }),
    ).toThrow(/is not a CEL type a 'number' base carries beyond its own/);
    expect(() =>
      parseValueTypeEntry("instance-cel.json", {
        name: "Telo.WrongInstance",
        representation: "instance",
        binding: "bytes",
        encoding: "base64url",
        celType: "uint",
        description: "x",
      }),
    ).toThrow(/takes no 'base' or 'celType'/);
  });

  it("reads a host path: a brand over string anchored at the working directory", () => {
    const entry = VALUE_TYPES.get("Telo.HostPath")!;
    expect(entry).toMatchObject({ base: "string", fromHost: "working-directory" });
    expect(entry.celType).toBeUndefined();
    expect(hostAnchorOf({ "x-telo-type": "Telo.HostPath" })).toBe("working-directory");
    expect(hostAnchorOf({ "x-telo-type": "Telo.TcpPort" })).toBeUndefined();
  });

  it("refuses an anchor on anything but a string, and one no runtime knows", () => {
    const hostPath = (fields: Record<string, unknown>) => () =>
      parseValueTypeEntry("anchor.json", {
        name: "Telo.Anchored",
        representation: "json",
        base: "string",
        description: "x",
        ...fields,
      });
    expect(hostPath({ base: "integer", fromHost: "working-directory" })).toThrow(/needs a 'string' base/);
    expect(hostPath({ fromHost: "home-directory" })).toThrow(/is not an anchor this runtime knows/);
  });

  it("reads a plain schema beside an encoding, and refuses one missing or anywhere else", () => {
    expect(VALUE_TYPES.get("Telo.Timestamp")!.plainSchema).toEqual({ type: "string", format: "date-time" });
    const entry = (fields: Record<string, unknown>) => () =>
      parseValueTypeEntry("plain.json", { name: "Telo.Plain", description: "x", ...fields });
    expect(entry({ representation: "instance", binding: "timestamp", encoding: "rfc3339" })).toThrow(/needs 'plainSchema'/);
    expect(entry({ representation: "json", base: "string", plainSchema: { type: "string" } })).toThrow(
      /takes no 'binding', 'encoding' or 'plainSchema'/,
    );
    expect(entry({ representation: "instance", binding: "stream", live: true, plainSchema: {} })).toThrow(
      /takes no 'encoding' or 'plainSchema'/,
    );
  });
});

describe("a structural shape", () => {
  const shape = (fields: Record<string, unknown>) => () =>
    parseValueTypeEntry("shape.json", {
      name: "Telo.Shape",
      representation: "json",
      base: "object",
      description: "x",
      members: { host: { type: "string" }, port: { type: "integer" }, secure: { type: "object" } },
      ...fields,
    });

  it("is a json entry over object with members, read by its own reader and never as a brand", () => {
    const node = { "x-telo-type": "Telo.ListenAddress" };
    expect(readValueTypeSlot(node)).toBeUndefined();
    expect(readStructuralShapeSlot(node)?.entry?.bind).toEqual({ address: "address", port: "port" });
    expect(valueBrandBases()).not.toHaveProperty(["Telo.ListenAddress"]);
    expect(shape({ base: "string" })).toThrow(/'members' belongs to a non-live 'instance' representation or a 'json' one over 'object'/);
    expect(shape({ members: { host: { type: "string", "x-telo-sensitive": true } } })).toThrow(/cannot declare 'x-telo-sensitive'/);
  });

  it("refuses a malformed member role or bind", () => {
    const memberType = { member: "port", types: { tcp: "Telo.TcpPort" }, default: "tcp" };
    expect(shape({ parameters: [{ name: "t", memberType: { ...memberType, default: "udp" } }] })).toThrow(/is not a key of its 'types'/);
    expect(shape({ parameters: [{ name: "t", memberType: { ...memberType, member: "nope" } }] })).toThrow(/names member 'nope'/);
    expect(shape({ parameters: [{ name: "t", memberType, token: { pattern: "x" } }] })).toThrow(/beside another role/);
    expect(
      shape({ parameters: [{ name: "p", memberArgument: { member: "port", parameter: "protocol", when: { present: "a", absent: "b" } } }] }),
    ).toThrow(/exactly one of 'present' or 'absent'/);
    expect(
      shape({ parameters: [{ name: "p", memberArgument: { member: "port", parameter: "protocol", when: { present: "nope" } } }] }),
    ).toThrow(/conditioned on member 'nope'/);
    expect(shape({ bind: { address: "host", port: "nope" } })).toThrow(/'bind' names member 'nope'/);
    expect(shape({ bind: { address: "host" } })).toThrow(/exactly 'address' and 'port'/);
  });

  it("composes its members into the slot's properties, picking the port's type and its conditional argument", () => {
    const node = {
      "x-telo-type": { name: "Telo.ListenAddress", transport: "udp", protocol: "dns", tlsProtocol: ["dns-over-tls"] },
      additionalProperties: false,
      required: ["port"],
      properties: { tls: { type: "object", properties: { cert: { type: "string" } } }, extra: { type: "boolean" } },
    };
    const composed = structuralShapeSchema(node)!;
    expect(composed).toMatchObject({ type: "object", additionalProperties: false, required: ["port"] });
    expect(Object.keys(composed.properties as object)).toEqual(["tls", "extra", "address", "port"]);
    const properties = composed.properties as Record<string, Record<string, unknown>>;
    expect(properties.address).toMatchObject({ type: "string", default: "0.0.0.0" });
    // With no value to judge, a conditional argument is left out.
    expect(properties.port!["x-telo-type"]).toBe("Telo.UdpPort");
    expect(properties.tls).toMatchObject({ type: "object", properties: { cert: { type: "string" } } });
    const plain = structuralShapeSchema(node, { port: 53 })!.properties as Record<string, Record<string, unknown>>;
    expect(plain.port!["x-telo-type"]).toEqual({ name: "Telo.UdpPort", protocol: "dns" });
    const secure = structuralShapeSchema(node, { port: 853, tls: {} })!.properties as Record<string, Record<string, unknown>>;
    expect(secure.port!["x-telo-type"]).toEqual({ name: "Telo.UdpPort", protocol: ["dns-over-tls"] });
    // Composing a composed node changes nothing, with or without a value.
    expect(structuralShapeSchema(composed)).toEqual(composed);
    const again = structuralShapeSchema(composed, { port: 53 })!.properties as Record<string, Record<string, unknown>>;
    expect(again.port!["x-telo-type"]).toEqual({ name: "Telo.UdpPort", protocol: "dns" });
  });

  it("conjoins a clashing slot property under allOf", () => {
    const composed = structuralShapeSchema({
      "x-telo-type": "Telo.ListenAddress",
      properties: { address: { type: "integer" } },
    })!;
    expect((composed.properties as Record<string, unknown>).address).toEqual({
      allOf: [
        { type: "string", default: "0.0.0.0", description: expect.any(String) },
        { type: "integer" },
      ],
    });
  });
});

describe("a value type with members", () => {
  const instance = (fields: Record<string, unknown>) => () =>
    parseValueTypeEntry("members.json", {
      name: "Telo.Members",
      representation: "instance",
      binding: "url",
      encoding: "url-text",
      plainSchema: { type: "string" },
      description: "x",
      ...fields,
    });

  it("reads members, a text refusal code and a member-bound parameter", () => {
    const entry = VALUE_TYPES.get("Telo.Url")!;
    expect(Object.keys(entry.members!)).toEqual(["scheme", "host", "port", "user", "password", "path", "query", "fragment"]);
    expect(entry.acceptsText).toEqual({ code: "URL_INVALID" });
    expect(entry.parameters).toMatchObject([
      { name: "scheme", member: "scheme" },
      { name: "user", member: "user" },
      { name: "password", member: "password" },
      { name: "path", member: "path" },
      { name: "query", member: "query" },
      { name: "fragment", member: "fragment" },
    ]);
    expect(sensitiveMembersOf(entry)).toEqual(["password"]);
  });

  it("reads the functions an instance declares, each implemented by its binding row", () => {
    expect(VALUE_TYPES.get("Telo.Url")!.functions).toMatchObject([
      { name: "resolve", params: [{ name: "reference", schema: { type: "string" } }], returns: { nullable: true } },
    ]);
    const declared = (name: string) => ({
      name,
      params: [],
      returns: { schema: { type: "string" } },
      description: "x",
    });
    expect(instance({ functions: [declared("unimplemented")] })).toThrow(
      /function 'unimplemented' has no implementation in binding 'url'/,
    );
    expect(instance({ functions: [declared("resolve"), declared("resolve")] })).toThrow(/declared twice/);
    expect(instance({ functions: [declared("not a name")] })).toThrow(
      /functions\[0\] name 'not a name' is not spelled as a name/,
    );
    expect(instance({ functions: [{ ...declared("resolve"), description: undefined }] })).toThrow(
      /'description' must be a non-empty string/,
    );
    expect(() =>
      parseValueTypeEntry("json-functions.json", {
        name: "Telo.JsonFunctions",
        representation: "json",
        base: "string",
        functions: [declared("resolve")],
        description: "x",
      }),
    ).toThrow(/'functions' belongs to an 'instance' representation/);
  });

  it("refuses members anywhere but a non-live instance whose encoding builds from them", () => {
    expect(instance({ members: {} })).toThrow(/non-empty mapping/);
    expect(instance({ members: { "a-b": {} } })).toThrow(/is not spelled as a name/);
    expect(() =>
      parseValueTypeEntry("json-members.json", {
        name: "Telo.JsonMembers",
        representation: "json",
        base: "string",
        members: { a: {} },
        description: "x",
      }),
    ).toThrow(/belongs to a non-live 'instance'/);
    expect(instance({ encoding: "rfc3339", members: { a: {} } })).toThrow(/builds no value from members/);
  });

  it("refuses a text refusal code that is no code, and a parameter bound to no member", () => {
    expect(instance({ acceptsText: { code: "url-invalid" } })).toThrow(/is not spelled as a diagnostic code/);
    expect(instance({ acceptsText: { code: "X", extra: 1 } })).toThrow(/holding exactly 'code'/);
    expect(instance({ members: { a: {} }, parameters: [{ name: "p", member: "b" }] })).toThrow(
      /binds 'member: b', which is not one of its 'members'/,
    );
  });

  it("names the texts a URL holding a password must never print, and none for one without", () => {
    const secret = (composeUrl({ scheme: "postgres", host: "db", user: "app", password: "p@ss" }) as { value: unknown }).value;
    expect(redactedTextsOf(secret)).toEqual(["postgres://app:p%40ss@db", "p@ss"]);
    const open = (composeUrl({ scheme: "postgres", host: "db" }) as { value: unknown }).value;
    expect(redactedTextsOf(open)).toEqual([]);
    expect(redactedTextsOf("postgres://app:p@db")).toEqual([]);
  });

  it("answers from the entry whether a value holds a sensitive member", () => {
    const secret = (composeUrl({ scheme: "postgres", host: "db", user: "app", password: "p@ss" }) as { value: unknown }).value;
    const open = (composeUrl({ scheme: "postgres", host: "db", user: "app" }) as { value: unknown }).value;
    expect([secret, open, "postgres://app:p@db", { password: "p" }].map(holdsSensitiveMember)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("a value type's integer form", () => {
  const slot = { "x-telo-type": "Telo.Duration" };
  const encode = (value: unknown) => PLAIN_ENCODINGS["cel-duration"]!.encode(value);

  // The same set the Rust SDK's `reads_an_integer_duration_as_milliseconds` reads.
  it("reads an integer as the encoding's text in the entry's unit", () => {
    expect(VALUE_TYPES.get("Telo.Duration")?.integerForm).toEqual({ unit: "ms" });
    expect(encode(decodePlainInteger(slot, 250))).toBe("0.25s");
    expect(encode(decodePlainInteger(slot, -1500))).toBe("-1.5s");
    expect(encode(decodePlainInteger(slot, 315_576_000_000_999))).toBe("315576000000.999s");
  });

  it("leaves a number it does not read for the slot's assertion to refuse", () => {
    for (const refused of [250.5, 315_576_000_001_000, 2 ** 53]) {
      expect(decodePlainInteger(slot, refused)).toBe(refused);
    }
    expect(decodePlainInteger({ "x-telo-type": "Telo.Timestamp" }, 250)).toBe(250);
  });

  it("belongs to a non-live instance whose encoding reads the unit", () => {
    const entry = (integerForm: unknown, extra: Record<string, unknown> = {}) => () =>
      parseValueTypeEntry("span.json", {
        name: "Telo.Span",
        representation: "instance",
        binding: "duration",
        encoding: "cel-duration",
        plainSchema: { type: "string" },
        integerForm,
        description: "x",
        ...extra,
      });
    expect(entry({ unit: "y" })).toThrow(/'0y' does not decode/);
    expect(entry({ unit: "ms", base: 1 })).toThrow(/exactly 'unit'|takes no 'base'/);
    expect(entry({ units: "ms" })).toThrow(/exactly 'unit'/);
    expect(entry({ unit: "ms" }, { live: true, encoding: undefined, plainSchema: undefined })).toThrow(
      /'integerForm' belongs to a non-live 'instance'/,
    );
  });
});

describe("a value type's bound parameters", () => {
  it("belong to a non-live instance with an encoding, each bound once", () => {
    const entry = (parameters: unknown[], extra: Record<string, unknown> = {}) => () =>
      parseValueTypeEntry("span.json", {
        name: "Telo.Span",
        representation: "instance",
        binding: "duration",
        encoding: "cel-duration",
        plainSchema: { type: "string" },
        parameters,
        description: "x",
        ...extra,
      });
    expect(entry([{ name: "min", bound: "minimum" }])).not.toThrow();
    expect(entry([{ name: "min", bound: "least" }])).toThrow(/bound must be one of minimum, maximum/);
    expect(
      entry([
        { name: "a", bound: "minimum" },
        { name: "b", bound: "minimum" },
      ]),
    ).toThrow(/at most one parameter may declare 'bound: minimum'/);
    expect(entry([{ name: "min", bound: "minimum" }], { representation: "json", base: "integer", binding: undefined, encoding: undefined, plainSchema: undefined })).toThrow(
      /'bound' belongs to a parameter of a non-live 'instance' with an 'encoding'/,
    );
  });
});

describe("isAbsoluteHostPath", () => {
  it("judges POSIX, drive-letter and UNC paths absolute on every host", () => {
    for (const path of ["/srv/www", "C:\\data", "c:/data", "\\\\server\\share"]) {
      expect(isAbsoluteHostPath(path)).toBe(true);
    }
    for (const path of ["./public", "public", "../up", "C:relative", ""]) {
      expect(isAbsoluteHostPath(path)).toBe(false);
    }
  });
});

describe("plain encodings", () => {
  const { base64url, rfc3339 } = PLAIN_ENCODINGS;
  const celDuration = PLAIN_ENCODINGS["cel-duration"]!;

  it("write the canonical form and read it back", () => {
    const bytes = new Uint8Array([251, 255, 0]);
    expect(base64url!.encode(bytes)).toBe("-_8A");
    expect(base64url!.decode("-_8A")).toEqual(bytes);

    // The fraction is written to the precision it carries, with no trailing zero, and
    // is absent when the instant is whole — CEL's own `string(timestamp)`.
    expect(rfc3339!.encode(rfc3339!.decode("2026-01-15T09:30:00.25+02:00"))).toBe(
      "2026-01-15T07:30:00.25Z",
    );
    expect(rfc3339!.encode(rfc3339!.decode("2026-01-15T07:30:00.000Z"))).toBe(
      "2026-01-15T07:30:00Z",
    );
    // A nanosecond instant is representable, which no host date type makes it.
    expect(rfc3339!.decode("2026-01-15T07:30:00.000000001Z")).toEqual(
      celTimestamp(1768462200n, 1),
    );
    expect(rfc3339!.encode(celTimestamp(1768462200n, 1))).toBe("2026-01-15T07:30:00.000000001Z");
    // A year below 100 is that year, as CEL's `timestamp()` reads it.
    expect(rfc3339!.decode("0050-01-01T00:00:00Z")).toEqual(celTimestamp(-60589296000n, 0));

    expect(celDuration.encode(celDuration.decode("1h30m"))).toBe("5400s");
    expect(celDuration.encode(celDurationFromNanos(-1_500_000_000n))).toBe("-1.5s");
    expect(celDuration.encode(celDuration.decode("30d"))).toBe("2592000s");
    expect(celDuration.encode(celDuration.decode("1w"))).toBe("604800s");
    expect(celDuration.encode(celDuration.decode("1d12h30m"))).toBe("131400s");
    expect(celDuration.encode(celDuration.decode("1.5d"))).toBe("129600s");
    expect(celDuration.encode(celDuration.decode("-1w"))).toBe("-604800s");
  });

  it("read nothing outside the encoding", () => {
    expect(base64url!.decode("-_8A=")).toBeUndefined();
    expect(rfc3339!.decode("2026-02-30T00:00:00Z")).toBeUndefined();
    expect(rfc3339!.decode("2026-01-15T09:30:00+24:00")).toBeUndefined();
    expect(rfc3339!.decode("2026-01-15 09:30")).toBeUndefined();
    // A tenth fractional digit is refused rather than rounded: rounding would read a
    // precision this domain does not hold as one it does.
    expect(rfc3339!.decode("2026-01-15T07:30:00.0000000001Z")).toBeUndefined();
    expect(rfc3339!.decode("10000-01-01T00:00:00Z")).toBeUndefined();
    expect(celDuration.decode("90 minutes")).toBeUndefined();
    for (const refused of ["30x", "1y", "2M", "1d 30m"]) {
      expect(celDuration.decode(refused), refused).toBeUndefined();
    }
    // **This encoding's range is protobuf's, which is WIDER than CEL's own.** A duration
    // here reaches ±10,000 years, because a journal entry, a transport's payload and a
    // controller's value all do; CEL's duration is one int64 of nanoseconds (~±292
    // years) and a value past it is refused where it enters the engine rather than
    // where it is read. Both bounds are pinned, so the one that moves is the one that
    // fails: protobuf's edge decodes, and so does a duration past CEL's own.
    expect(celDuration.encode(celDuration.decode("-315576000000.999999999s"))).toBe(
      "-315576000000.999999999s",
    );
    expect(celDuration.encode(celDuration.decode("20000000000s"))).toBe("20000000000s");
    expect(celDuration.decode("315576000001s")).toBeUndefined();
    expect(celDuration.decode(`1${"0".repeat(40)}h`)).toBeUndefined();
  });
});

describe("a host path's entry parameter", () => {
  const hostPath = (parameters: unknown[], extra: Record<string, unknown> = {}) => ({
    name: "Telo.Path2",
    representation: "json",
    base: "string",
    description: "x",
    parameters,
    ...extra,
  });

  it("is read as a token, found by its flag", () => {
    expect(hostEntryOf({ "x-telo-type": { name: "Telo.HostPath", entry: "directory" } })).toBe("directory");
    expect(hostEntryOf({ "x-telo-type": { name: "Telo.HostPath", entry: "file" } })).toBe("file");
    expect(hostEntryOf({ "x-telo-type": "Telo.HostPath" })).toBeUndefined();
    expect(hostEntryOf({ "x-telo-type": { name: "Telo.HostPath", entry: "folder" } })).toBeUndefined();
  });

  it("belongs to a type declaring fromHost, at most once", () => {
    expect(() => parseValueTypeEntry("no-anchor.json", hostPath([{ name: "entry", hostEntry: true }]))).toThrow(
      /'hostEntry' belongs to a parameter of a type declaring 'fromHost'/,
    );
    expect(() =>
      parseValueTypeEntry(
        "two.json",
        hostPath(
          [
            { name: "a", hostEntry: true },
            { name: "b", hostEntry: true },
          ],
          { fromHost: "working-directory" },
        ),
      ),
    ).toThrow(/at most one parameter may declare 'hostEntry'/);
  });
});

describe("a host path's media-type parameter", () => {
  const png = { "x-telo-type": { name: "Telo.HostPath", entry: "file", mediaType: "image/png" } };
  const head = (...bytes: number[]) => new Uint8Array(bytes);

  it("judges a file's head against the declared type's signature, naming what it found", () => {
    expect(hostMediaTypeMismatch(png, head(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBeUndefined();
    expect(hostMediaTypeMismatch(png, head(0xff, 0xd8, 0xff, 0xe0))).toEqual({
      declared: "image/png",
      found: "image/jpeg",
    });
    expect(hostMediaTypeMismatch(png, head(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))).toEqual({
      declared: "image/png",
      found: "image/webp",
    });
    expect(hostMediaTypeMismatch(png, head(0x89, 0x50))).toEqual({ declared: "image/png", found: undefined });
    expect(hostMediaTypeMismatch({ "x-telo-type": "Telo.HostPath" }, head(0xff, 0xd8, 0xff))).toBeUndefined();
  });

  it("refuses a malformed signature", () => {
    const entry = (signatures: unknown) => ({
      name: "Telo.Path2",
      representation: "json",
      base: "string",
      fromHost: "working-directory",
      description: "x",
      parameters: [{ name: "mediaType", hostMediaType: true, signatures }],
    });
    expect(() => parseValueTypeEntry("x.json", entry({ "image/png": ["89PN"] }))).toThrow(
      /must be lower-case hex byte pairs/,
    );
    expect(() => parseValueTypeEntry("x.json", entry({ "image/png": ["????"] }))).toThrow(/at least one byte fixed/);
    expect(() => parseValueTypeEntry("x.json", entry({ PNG: ["89"] }))).toThrow(/is not a lower-case media type/);
  });
});

describe("a host path's contains parameter", () => {
  it("is read as a list of relative entries, found by its flag, and only when well formed", () => {
    expect(hostContainsOf({ "x-telo-type": { name: "Telo.HostPath", contains: ["index.html", "assets/app.js"] } })).toEqual([
      "index.html",
      "assets/app.js",
    ]);
    expect(hostContainsOf({ "x-telo-type": "Telo.HostPath" })).toBeUndefined();
    expect(hostContainsOf({ "x-telo-type": { name: "Telo.HostPath", contains: ["../up"] } })).toBeUndefined();
  });

  it("refuses an argument that is not a non-empty list of distinct relative paths", () => {
    expect(hostContainsArgumentRefusal(["index.html"])).toBeUndefined();
    expect(hostContainsArgumentRefusal("index.html")).toBe("must be a non-empty list of relative paths");
    expect(hostContainsArgumentRefusal([])).toBe("must be a non-empty list of relative paths");
    expect(hostContainsArgumentRefusal(["/abs"])).toBe(`[0] "/abs" must be relative, with no leading '/'`);
    expect(hostContainsArgumentRefusal(["a//b"])).toBe(`[0] "a//b" must have no empty, '.' or '..' segment`);
    expect(hostContainsArgumentRefusal(["a\\b"])).toBe(`[0] "a\\\\b" must hold no '\\' or ':'`);
    expect(hostContainsArgumentRefusal(["a", "a"])).toBe(`[1] "a" is listed twice`);
  });

  it("belongs to a type declaring fromHost", () => {
    expect(() =>
      parseValueTypeEntry("x.json", {
        name: "Telo.Path2",
        representation: "json",
        base: "string",
        description: "x",
        parameters: [{ name: "contains", hostContains: true }],
      }),
    ).toThrow(/'hostContains' belongs to a parameter of a type declaring 'fromHost'/);
  });
});
