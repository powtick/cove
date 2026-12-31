import { expect, test } from "bun:test";
import { OPS, SHARED_CONSTANTS, SharedConstantsSchema } from "../../src/ops/index.js";

test("hello advertises topic homes before any topics exist and accepts missing limits", () => {
  const current = SharedConstantsSchema.parse(SHARED_CONSTANTS);
  expect(current).toMatchObject({ topic_repos_max: 200, topic_repo_note_max_chars: 1024 });
  const { topic_repos_max: _, topic_repo_note_max_chars: __, ...withoutTopics } = current;
  expect(SharedConstantsSchema.parse(withoutTopics)).toEqual(withoutTopics);
  expect(SharedConstantsSchema.safeParse({ ...current, topic_repos_max: 0 }).success).toBe(false);
});

test("topic operations enforce the advertised repository and trimmed note limits", () => {
  const { topic_repos_max: count, topic_repo_note_max_chars: chars } = SHARED_CONSTANTS;
  const entry = { device: "d", workspace: "w", note: "x".repeat(chars) };
  const repos = Array.from({ length: count }, (_, i) => ({ ...entry, workspace: String(i) }));
  for (const op of ["topic/start", "topic/create", "topic/repos"] as const) {
    const list = OPS[op].params.shape.repos;
    expect(list.safeParse(repos).success).toBe(true);
    expect(list.safeParse([...repos, entry]).success).toBe(false);
    expect(list.safeParse([{ ...entry, note: " " + entry.note + " " }]).success).toBe(true);
    expect(list.safeParse([{ ...entry, note: entry.note + "!" }]).success).toBe(false);
  }
});
