/** A registry reply that was not 2xx: its status and what was being read, so a
 *  caller can tell a missing manifest from a refusal. */
export interface RegistryReply {
  status: number;
  read: "manifest" | "blob" | "tags";
}

// A registered symbol, so a reply is recognised across copies of this module.
const REGISTRY_REPLY = Symbol.for("@telorun/oci-client:registry-reply");

export function registryReplyError(message: string, reply: RegistryReply): Error {
  return Object.assign(new Error(message), { [REGISTRY_REPLY]: reply });
}

/** The registry reply `error` reports, when it is one this client raised. */
export function registryReplyOf(error: unknown): RegistryReply | undefined {
  return (error as { [REGISTRY_REPLY]?: RegistryReply } | undefined)?.[REGISTRY_REPLY];
}
