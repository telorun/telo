// Controller entry points. Each kind's `controllers:` candidate selects one of these by PURL
// fragment. The implementation is the SQL family's shared one, reached through its module's
// code specifier.
export { AssignmentStore, RoleStore } from "@telorun/authz-sql";
