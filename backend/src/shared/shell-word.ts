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

/** Read literal words of a cmd.exe command line: double quotes group, operators and expansions are refused. */
export function windowsCommandWords(source: string): string[] | undefined {
  if (/[\r\n\0]/.test(source)) return undefined;
  const words: string[] = [];
  let word = "";
  let quoted = false;
  let started = false;
  for (const char of source) {
    if (char === '"') {
      quoted = !quoted;
      started = true;
      continue;
    }
    if (quoted) {
      word += char;
      continue;
    }
    if (char === " " || char === "\t") {
      if (started) {
        words.push(word);
        word = "";
        started = false;
      }
      continue;
    }
    if (/[;&|<>^%!]/.test(char)) return undefined;
    word += char;
    started = true;
  }
  if (quoted) return undefined;
  if (started) words.push(word);
  return words;
}
