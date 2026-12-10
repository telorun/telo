// A store for checks that only read declarations: it is never called, so every
// method states that it holds nothing rather than pretending to answer.
const unused = (): never => {
  throw new Error("this fixture store is declared for static checks and answers nothing");
};

export async function create() {
  return {
    permissionNames: () => [],
    permissionsOfRoles: unused,
    createRole: unused,
    getRole: unused,
    updateRole: unused,
    deleteRole: unused,
    listRoles: unused,
    rolesOf: unused,
    assign: unused,
    unassign: unused,
    listAssignments: unused,
    snapshot: () => ({}),
  };
}

export function register(): void {}
