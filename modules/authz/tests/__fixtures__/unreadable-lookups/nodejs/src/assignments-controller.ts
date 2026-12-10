export async function create() {
  return {
    async rolesOf(): Promise<never> {
      throw new Error("assignment storage offline");
    },
    snapshot: () => ({}),
  };
}

export function register(): void {}
