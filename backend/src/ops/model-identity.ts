/** Strip alias decorations in order, keeping the model namespace and its original casing. */
export const MODEL_ALIAS_SUFFIXES = [/\[1m\]$/i, /(?:-(?:latest|(?:19|20)[0-9]{2}-?[0-9]{2}-?[0-9]{2}))+$/i] as const;

export function modelIdentity(name: string): string {
  return MODEL_ALIAS_SUFFIXES.reduce((value, suffix) => value.replace(suffix, ""), name);
}
