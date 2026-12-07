# Changelog

## 0.2.0 - 2026-12-07
### Added
* A new module: an alert manager's state kept in the application's own database, with deliveries in a named queue table, safe from any number of replicas.
* The store enlists its connection into the zone each alert change opens, so a handler's statements and outbox enqueues on that connection commit with the change and roll back when any handler throws; an enqueue on another connection is refused at run.
