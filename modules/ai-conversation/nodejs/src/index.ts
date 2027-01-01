// For a backend: the store contract the operations call, its coded errors and
// the id minting. Importing any of it is optional — a store is recognised by
// its methods.
export type {
  AdmitRequest,
  AppendRequest,
  AppendSubagentEntryRequest,
  ApprovalDecision,
  ApprovalRecord,
  AttachmentBinding,
  AttachmentRecord,
  ConversationHeader,
  ConversationOwner,
  ConversationStore,
  CreateRequest,
  CreateTaskRequest,
  EntriesRequest,
  EntryRow,
  ExpireAttachmentsRequest,
  ListRequest,
  Page,
  ReadTaskRequest,
  RecordApprovalRequest,
  RegisterAttachmentRequest,
  SettleTaskRequest,
  Siblings,
  StoredEntry,
  SubagentEntriesRequest,
  SubagentEntryRow,
  SubagentRun,
  TaskEndState,
  TaskRecord,
  TransferRequest,
  UpdateRequest,
} from "./conversation-store-contract.js";
export { isConversationStore, resolveConversationStore, sameOwner } from "./conversation-store-contract.js";
export * from "./conversation-errors.js";
export { mintAttachmentId, mintConversationId, mintEntryId } from "./conversation-id.js";

// Controller entry points, selected by each kind's PURL fragment.
export {
  Create,
  Transfer,
  Read,
  List,
  Entries,
  Append,
  Update,
  Admit,
  Delete,
  RecordApproval,
  AppendSubagentEntry,
  SubagentEntries,
  RegisterAttachment,
  ReadAttachment,
  ExpireAttachments,
  ForgetAttachments,
  CreateTask,
  SettleTask,
  ReadTask,
  PendingTasks,
} from "./operations.js";
