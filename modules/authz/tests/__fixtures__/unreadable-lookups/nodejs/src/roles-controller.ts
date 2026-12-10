export async function create() {
  return {
    async permissionsOfRoles(): Promise<never> {
      throw new Error("role storage offline");
    },
    snapshot: () => ({}),
  };
}

export function register(): void {}
