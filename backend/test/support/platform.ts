// Host facts for tests whose subject is a POSIX-only detail (file modes, shell scripts, `/tmp` short socket paths).
export const posixHost = process.platform !== "win32";
