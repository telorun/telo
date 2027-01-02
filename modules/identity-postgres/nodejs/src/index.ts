// Controller entry points. Each store kind's `controllers:` candidate selects one by PURL fragment.
// The implementations are the SQL family's shared ones, reached through its module's code specifier.
export { InvitationStore, UserStore } from "@telorun/identity-sql";
