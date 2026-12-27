-- Options of a scheduled task (docs/architecture/tables.md §3.4). Add only.

alter table tasks add column when_full text not null default 'queue' check (when_full in ('queue', 'skip'));

alter table tasks add column close_session boolean not null default false;

-- A run that succeeded and whose session is still to be closed.
alter table task_runs add column closes boolean not null default false;

create index task_runs_closes on task_runs (finished_at) where closes;

-- A task that works in one session, and which one it is once a run opened it.
alter table tasks add column same_session boolean not null default false;

alter table tasks add column session_id text references sessions (id) on delete set null;

create index tasks_session on tasks (session_id) where session_id is not null;

-- The session this run opens is the one its task goes on in, until the task is changed.
alter table task_runs add column opens boolean not null default false;
