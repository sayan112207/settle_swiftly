-- QuickBooks Online as a record source.
--
-- On its own because Postgres won't let a new enum value be used in the same
-- transaction that added it; 20261206120100_quickbooks_integration.sql uses it.
alter type public.record_source add value if not exists 'quickbooks';
