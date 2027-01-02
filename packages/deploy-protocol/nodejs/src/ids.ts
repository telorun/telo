/** Every id of the protocol matches this, whoever issued it; nothing else may be read out of one. */
export const ID_PATTERN = /^[a-z]{3,4}_[A-Za-z0-9]{8,64}$/;

/** The prefixes of the control plane's own ids, by what each names. */
export const ID_PREFIXES = {
  project: "prj",
  stage: "stg",
  app: "app",
  environment: "env",
  deployment: "dpl",
  volume: "vol",
  domain: "dom",
  baseDomain: "bdm",
  target: "tgt",
  agent: "agt",
  token: "tok",
  trust: "tru",
  subscription: "sub",
  needOffering: "nof",
  account: "acc",
  invitation: "inv",
} as const;

export function isId(text: string): boolean {
  return ID_PATTERN.test(text);
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** An id as the control plane makes it: the prefix and 22 base62 characters of 128 random bits. */
export function idFrom(kind: keyof typeof ID_PREFIXES, random: Uint8Array): string {
  if (random.length !== 16) throw new TypeError("an id is made from 16 random bytes");
  let value = 0n;
  for (const byte of random) value = (value << 8n) | BigInt(byte);
  let body = "";
  for (let at = 0; at < 22; at += 1) {
    body = BASE62[Number(value % 62n)] + body;
    value /= 62n;
  }
  return `${ID_PREFIXES[kind]}_${body}`;
}
