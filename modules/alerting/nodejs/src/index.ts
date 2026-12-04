// For a storage backend and a remote manager: the store contract the stored manager
// drives, the manager contract the operations drive, the guards each is recognised
// by, and the settings a store reads off its declaration. Importing any of it is
// optional: a store and a manager are recognised by their methods.
export type {
  Actor,
  AlertingStore,
  AlertingTransaction,
  AlertQuery,
  ClaimedDelivery,
  DeliveryRequest,
  GroupQuery,
  LeaseRequest,
  Matcher,
  NotificationQuery,
  PurgeCounts,
  SilenceQuery,
  StoreSettings,
  StoredAlert,
  StoredGroup,
  StoredNotification,
  StoredSilence,
} from "./store-contract.js";
export { isAlertingStore } from "./store-contract.js";
export type * from "./manager-contract.js";
export {
  ACKNOWLEDGEMENT_UNSUPPORTED,
  ALERT_NOT_FOUND,
  SILENCE_INVALID,
  SILENCE_NOT_FOUND,
  hasNotificationLog,
  isAlertingManager,
} from "./manager-contract.js";
export { INTEGRATION_NOT_FOUND } from "./receiver.js";
export { storeSettingsOf } from "./store-settings.js";
export { labelsMatch, matcherMatches } from "./label-matcher.js";

// Controller entry points. Each kind's `controllers:` candidate selects one of these
// by PURL fragment, so the whole module is one bundle.
export * as StoredManager from "./stored-manager-controller.js";
export * as DispatchLoop from "./dispatcher-controller.js";
export { ReceiverController as Receiver, EscalationPolicyController as EscalationPolicy, TimeIntervalController as TimeInterval } from "./receiver-controllers.js";
export {
  AlertPoster,
  ListAlerts,
  ListAlertGroups,
  SilenceCreator,
  SilenceExpirer,
  ListSilences,
  Acknowledger,
  Unacknowledge,
  ListNotifications,
} from "./operation-controllers.js";
