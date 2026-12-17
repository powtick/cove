// Quote a literal executable path or argument for the command line the operating system uses.
export function shellWord(path: string): string {
  return /^[a-zA-Z0-9_./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

/** Double-quoted word for cmd.exe (Windows paths cannot contain double quotes). */
export function windowsShellWord(word: string): string {
  return `"${word}"`;
}

/** Quote one word for the platform's command lines. */
export function commandWord(word: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? windowsShellWord(word) : shellWord(word);
}
