-- The inbox: what waits for the person, one row each (docs/architecture/inbox.md). Add only.

-- Whether a run that went well is told. One that failed always is.
alter table tasks add column report boolean not null default true;
