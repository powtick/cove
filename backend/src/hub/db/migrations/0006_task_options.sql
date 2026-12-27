-- What a scheduled task does when no more of its runs may go on (docs/architecture/tables.md §3.4). Add only.

alter table tasks add column when_full text not null default 'queue' check (when_full in ('queue', 'skip'));
