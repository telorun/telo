-- Why an environment is suspended: `requested`, `restored` or `finished`; null exactly while it is not.
ALTER TABLE environments ADD COLUMN suspended_reason text;
UPDATE environments SET suspended_reason = 'requested' WHERE suspended = 1;
