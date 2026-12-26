// Whether a migration can change or remove data that is already stored. Only then is a backup taken before it
// (docs/architecture/database.md §4). The statements known to be safe are listed: anything else counts as a change.

/** What an `alter table` may do and leave every stored value as it is. */
const SAFE_ACTIONS = [/^add\b/, /^drop constraint\b/, /^validate constraint\b/, /^alter (?:column )?\S+ (?:drop not null|set not null|drop default|set default\b.*)$/];
const ALTER_TABLE = /^alter table (?:if exists )?(?:only )?\S+ (.+)$/;
const SAFE_STATEMENTS = [/^create (?:unique )?index\b/, /^create table\b/, /^comment on\b/];
const CHANGE = /\b(?:update|delete|merge|truncate)\b/;

/** Splits at `separator` outside parentheses. */
function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** Lower-case statements without comments; the contents of quotes are left out, so no word in them is taken for SQL. */
function statements(sql: string): string[] {
  const bare = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (part) => (part.startsWith("'") ? "''" : part.startsWith('"') ? "quoted" : " "));
  return split(bare.toLowerCase().replace(/\s+/g, " "), ";");
}

function leavesDataAlone(statement: string): boolean {
  const alter = ALTER_TABLE.exec(statement);
  if (alter) return split(alter[1] ?? "", ",").every((action) => SAFE_ACTIONS.some((safe) => safe.test(action)));
  if (SAFE_STATEMENTS.some((safe) => safe.test(statement))) return true;
  return statement.startsWith("insert into ") && !CHANGE.test(statement);
}

export function changesData(sql: string): boolean {
  // A dollar-quoted body is a program of its own.
  return sql.includes("$$") || /\$[a-z_]\w*\$/i.test(sql) || !statements(sql).every(leavesDataAlone);
}
