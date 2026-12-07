// The tunnel's control messages: one JSON object per WebSocket text message,
// closed (an unknown `type` or field is a protocol error), read per direction.

/** One `tcp` port the client routes: its `ports:` key, its number, and the secondary hosts
 *  (`<label>--<port>-<share id>.<base domain>`) announced for it, none when absent. */
export interface SharePort {
  name: string;
  port: number;
  hosts?: readonly string[];
}

/** One entry of a `ports` message as it travels. */
export interface AnnouncedPort {
  name: string;
  port: number;
  hosts: string[];
}

/** What the client (the CLI) sends the relay. */
export type ClientControlMessage =
  | { type: "hello"; epoch: number | null }
  | { type: "ports"; ports: AnnouncedPort[] }
  | { type: "auth"; accessToken: string; proof: string };

/** What the relay sends the client. */
export type RelayControlMessage = { type: "hello"; epoch: number } | { type: "nonce"; nonce: string };

export type ControlMessageReading<T> = { ok: true; message: T } | { ok: false; error: string };

/** Reads a text message the client sent, as the relay judges it. */
export function readClientControlMessage(text: string): ControlMessageReading<ClientControlMessage> {
  return read(text, (object) => {
    switch (object.type) {
      case "hello":
        exactFields(object, ["type", "epoch"]);
        if (object.epoch !== null) epochField(object.epoch, "hello.epoch");
        return { type: "hello", epoch: object.epoch as number | null };
      case "ports":
        exactFields(object, ["type", "ports"]);
        return { type: "ports", ports: portsField(object.ports) };
      case "auth":
        exactFields(object, ["type", "accessToken", "proof"]);
        nonEmptyString(object.accessToken, "auth.accessToken");
        nonEmptyString(object.proof, "auth.proof");
        return { type: "auth", accessToken: object.accessToken as string, proof: object.proof as string };
      default:
        throw new Refusal(`'${object.type}' is not a message the client sends`);
    }
  });
}

/** Reads a text message the relay sent, as the client judges it. */
export function readRelayControlMessage(text: string): ControlMessageReading<RelayControlMessage> {
  return read(text, (object) => {
    switch (object.type) {
      case "hello":
        exactFields(object, ["type", "epoch"]);
        epochField(object.epoch, "hello.epoch");
        return { type: "hello", epoch: object.epoch as number };
      case "nonce":
        exactFields(object, ["type", "nonce"]);
        if (typeof object.nonce !== "string" || !NQCHAR.test(object.nonce)) {
          throw new Refusal("nonce.nonce must be a non-empty string of RFC 9449 NQCHAR");
        }
        return { type: "nonce", nonce: object.nonce };
      default:
        throw new Refusal(`'${object.type}' is not a message the relay sends`);
    }
  });
}

/** The text of a control message, as sent. */
export function encodeControlMessage(message: ClientControlMessage | RelayControlMessage): string {
  return JSON.stringify(message);
}

/** A ports list as the client announces it, each entry's hosts listed; throws a `TypeError` naming the first fault. */
export function announcedPorts(ports: readonly SharePort[]): AnnouncedPort[] {
  try {
    return portsField(ports.map((entry) => ({ ...entry, hosts: [...(entry.hosts ?? [])] })));
  } catch (err) {
    if (err instanceof Refusal) throw new TypeError(err.message);
    throw err;
  }
}

/** RFC 9449 `nonce`: one or more of `%x21 / %x23-5B / %x5D-7E`. */
const NQCHAR = /^[\x21\x23-\x5B\x5D-\x7E]+$/;

class Refusal extends Error {}

function read<T>(
  text: string,
  judge: (object: Record<string, unknown> & { type: string }) => T,
): ControlMessageReading<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `not JSON: ${(err as Error).message}` };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "not a JSON object" };
  }
  const object = value as Record<string, unknown>;
  if (typeof object.type !== "string") return { ok: false, error: "no string 'type'" };
  try {
    return { ok: true, message: judge(object as Record<string, unknown> & { type: string }) };
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, error: err.message };
    throw err;
  }
}

function exactFields(object: Record<string, unknown>, fields: readonly string[]): void {
  for (const key of Object.keys(object)) {
    if (!fields.includes(key)) throw new Refusal(`'${object.type}' has no field '${key}'`);
  }
  for (const field of fields) {
    if (!(field in object)) throw new Refusal(`'${object.type}' needs '${field}'`);
  }
}

function epochField(value: unknown, path: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Refusal(`${path} must be a non-negative integer`);
  }
}

function nonEmptyString(value: unknown, path: string): void {
  if (typeof value !== "string" || value === "") throw new Refusal(`${path} must be a non-empty string`);
}

function portsField(value: unknown): AnnouncedPort[] {
  if (!Array.isArray(value)) throw new Refusal("ports.ports must be a list");
  const names = new Set<string>();
  const hostsSeen = new Set<string>();
  return value.map((entry, index) => {
    const path = `ports.ports[${index}]`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Refusal(`${path} must be an object`);
    }
    for (const key of Object.keys(entry)) {
      if (key !== "name" && key !== "port" && key !== "hosts") throw new Refusal(`${path} has no field '${key}'`);
    }
    const { name, port, hosts } = entry as Record<string, unknown>;
    nonEmptyString(name, `${path}.name`);
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Refusal(`${path}.port must be an integer from 1 to 65535`);
    }
    if (!Array.isArray(hosts)) throw new Refusal(`${path}.hosts must be a list`);
    hosts.forEach((host, at) => {
      nonEmptyString(host, `${path}.hosts[${at}]`);
      if (hostsSeen.has(host as string)) throw new Refusal(`${path}.hosts[${at}] '${host as string}' is listed twice`);
      hostsSeen.add(host as string);
    });
    if (names.has(name as string)) throw new Refusal(`${path}.name '${name as string}' is listed twice`);
    names.add(name as string);
    return { name: name as string, port, hosts: [...(hosts as string[])] };
  });
}
