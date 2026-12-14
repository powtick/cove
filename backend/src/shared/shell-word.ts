// Quote a literal executable path for a POSIX shell command.
export function shellWord(path: string): string {
  return /^[a-zA-Z0-9_./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}
