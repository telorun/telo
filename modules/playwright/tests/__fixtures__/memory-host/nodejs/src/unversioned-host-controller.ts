import type { ResourceInstance } from "@telorun/sdk";

/** A host with every method of the contract but `abi()`. */
class UnversionedHost implements ResourceInstance {
  async open(): Promise<{ tabs: [] }> {
    return { tabs: [] };
  }

  async close(): Promise<void> {}

  async perform(): Promise<Record<string, never>> {
    return {};
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(): Promise<UnversionedHost> {
  return new UnversionedHost();
}
