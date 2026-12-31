-- Retain the display name and installation identity for a receipt after removal.
alter table inbox_entries add column plugin_id text, add column plugin_name text;
create index inbox_entries_plugin on inbox_entries(plugin_id) where plugin_id is not null;
