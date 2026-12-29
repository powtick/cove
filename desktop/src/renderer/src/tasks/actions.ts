import { live } from "../data/live";
import type { SavedTask } from "../data/task-ops";
import { hubActions } from "../data/tasks-web";
import type { Picked } from "../detail/drafts";
import type { Task } from "../shared";
import { sampleActions } from "./sample";

/** What the dialog saves. */
export interface TaskDraft extends SavedTask {
  readonly was?: Task | undefined;
  readonly domain: string;
  /** Where a refusal is said. */
  readonly at: string;
  readonly files: readonly Picked[];
}

/** What is done to an automation. A refusal is said on its row and page (the key is its id), a save's in the form. */
export interface TaskActions {
  run(id: string): void;
  pause(id: string, paused: boolean): void;
  /** Pauses a domain's automations together, or lets them go on. */
  hold(domain: string, paused: boolean): void;
  /** Takes a queued run out of the queue. */
  cancel(task: string, run: string): void;
  /** Copies it, paused, and opens the copy. */
  duplicate(id: string): void;
  remove(id: string): void;
  /** Its latest failure has been looked at. */
  see(id: string): void;
  /** Its id once it is saved, null when it was not. */
  save(draft: TaskDraft): Promise<string | null>;
}

export const taskActions: TaskActions = live ? hubActions(live) : sampleActions;
