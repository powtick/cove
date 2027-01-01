// The design-side modules both clients share: tokens, string tables, sample data and the attention rules.

import { SHARED_CONSTANTS } from "@cove/backend/ops";
import emptyEn from "@design/fixtures/empty.en.json";
import empty from "@design/fixtures/empty.json";
import files from "@design/fixtures/files.json";
import sampleEn from "@design/fixtures/sample.en.json";
import sample from "@design/fixtures/sample.json";
import settingsEn from "@design/fixtures/settings.en.json";
import settingsZh from "@design/fixtures/settings.json";
import tasksEn from "@design/fixtures/tasks.en.json";
import tasksZh from "@design/fixtures/tasks.json";
import topicsEn from "@design/fixtures/topics.en.json";
import topics from "@design/fixtures/topics.json";
import worstEn from "@design/fixtures/worst.en.json";
import worst from "@design/fixtures/worst.json";
import tokens from "@design/tokens/tokens.json";
import strings from "../../shared/strings.json";

export { ansiRuns, stripAnsi } from "@design/fixtures/ansi.js";
export type { Attention, BranchNode, GroupNode, InterruptResult, Phase, Session, SessionNode, Snapshot, Tree } from "@design/fixtures/attention.js";
export * from "@design/fixtures/attention.js";
export {
  agentsSummary,
  clock,
  connectionsOf,
  type DeviceData,
  type DomainDevice,
  deviceIn,
  devicesInError,
  HUB_COMMAND,
  hasUsage,
  installCommand,
  type Level,
  levelOf,
  offlineText,
  percents,
  type Role,
  type RoleCard,
  SAMPLE_HUB_ID,
  shortFingerprint,
  sizeLimit,
  type Usage,
  uptimeText,
} from "@design/fixtures/devices.js";
export { exampleReader } from "@design/fixtures/diff-example.js";
export { type DiffRow, diffRows } from "@design/fixtures/diffs.js";
export { currentDomain, domainOfSession, isUsable, onlyDomain, PAIR_OUTCOMES, type PairOutcome, scopeOf, shownDomains } from "@design/fixtures/domains.js";
export { extensionOf, FILE_LIMITS, fileKind, hasSource, type Kind as FileKind, LANGUAGE_NAMES, type Language, mayOpen } from "@design/fixtures/file-kinds.js";
export { codePath, hrefPath, isFolderLink, linkedFile, linkedResource, mayBeFolder, pickSuffixMatch, slug, suffixPath, textPaths } from "@design/fixtures/file-links.js";
export {
  type Binary,
  byName,
  changedFiles,
  copyName,
  copyPath,
  type Disk,
  diffHunks,
  diskOf,
  type Entry,
  exceedsEditLimit,
  FS_EDIT_MAX_BYTES,
  gitStatus,
  type Hunk,
  hunkHeader,
  inHome,
  lineMarks,
  list,
  nameOf,
  parentOf,
  read,
  relative,
  repoOf,
  search,
  sessionDirectory,
  sessionRoot,
  trash,
  within,
  write,
} from "@design/fixtures/files.js";
export { answerOf, canSubmit, type FormField, type FormValue, fieldError, initialValues, maskSecrets } from "@design/fixtures/form.js";
export {
  asyncQuestion,
  holds,
  inboxMark,
  inboxView,
  type Matter,
  type MatterRow,
  type MatterType,
  type Moved,
  type Moves,
  matterSession,
  settled,
  showQuestion,
  TABS,
  type Tab,
  tabOf,
  UNDO_MS,
} from "@design/fixtures/inbox.js";
export { insertMention, isCurrentMention, type Mention, type MentionRequest, mentionAt } from "@design/fixtures/mentions.js";
export { callOf, type NavRow, navRows, repoChoices, rowsAbove, type SessionRow, sortableOf } from "@design/fixtures/nav-rows.js";
export {
  conversationsOf,
  type DeviceNode,
  emptyLayout,
  type Hardware,
  hardwareOf,
  LAYOUT_STORE,
  type Layout,
  listedSnapshot,
  moveItem,
  type Navigation,
  navigation,
  navigationOf,
  orderKey,
  parseLayout,
  type RepoNode,
  sessionTitle,
  togglePin,
  topicList,
} from "@design/fixtures/navigation.js";
export {
  basenameFor,
  dirnameFor,
  displayNameFor,
  displayRelativePathFor,
  isAbsolutePathFor,
  isHomeRelativeFor,
  isPathWithinFor,
  isWindowsPlatform,
  joinPathFor,
  joinRelativePathFor,
  parentPathFor,
  pathComparisonKey,
  relativePathFor,
  sameNameFor,
  samePathFor,
} from "@design/fixtures/path-forms.js";
export {
  asSent,
  blankModel,
  blankProvider,
  choiceIn,
  deviceMenu,
  forModel,
  type MenuGroup,
  type ModelForm,
  menuOf,
  modelFields,
  modelForm,
  modelLabel,
  type Provider,
  type ProviderForm,
  providerCheck,
  providerForm,
  providersIn,
  toggleEffort,
  withModel,
  withoutModel,
  withoutProvider,
  withProvider,
} from "@design/fixtures/providers.js";
export type { NewAction, Rule, Run, Task, TaskAction, TaskFile, TaskFolder } from "@design/fixtures/schedule.js";
export {
  cancelRun,
  describeCron,
  describeRule,
  duplicateTask,
  EVERY,
  folderAt,
  localTime,
  nearTime,
  nextRuns,
  parseCron,
  pastTime,
  placeText,
  runTask,
  runTime,
  saveTask,
  shortRule,
  targetOf,
} from "@design/fixtures/schedule.js";
export * from "@design/fixtures/targets.js";
export { completePart, isLong, type Part, partLines, preview, sampleStep, toolDetail } from "@design/fixtures/tools.js";
export {
  countedTopics,
  dispatchRow,
  dispatchTree,
  isOver,
  outsideTopics,
  type Topic,
  type TopicHome,
  type TopicNode,
  type TopicRepo,
  takenAlong,
  topicCandidates,
  topicOf,
  topicOfSession,
  topicReposOn,
  topicState,
} from "@design/fixtures/topics.js";
export { aroundSlot, clockTime, dateTime, duration, errorSentence, fill, type Lang, makeT, relativeTime, runTimer, type Translate, toolTime, workingText } from "@design/strings/format.js";
export { AGENT_LOGOS, type Agent, HARDWARE_MARKS, LOGO, LOGO_STROKE, PLATFORM_LOGOS, type Platform } from "@design/tokens/marks.js";
export { modelCheck, readConfig } from "../../shared/model-forms";

export type Dataset = "demo" | "topics" | "worst" | "empty";
/** The settings, tasks and plugins of a sample: the topics are laid over the demo's. */
const baseOf = (dataset: Dataset) => (dataset === "topics" ? "demo" : dataset);
export type Theme = "dark" | "light";
export type MarkStyle = "mono" | "brand";

import type { Snapshot } from "@design/fixtures/attention.js";
import type { DeviceData } from "@design/fixtures/devices.js";
import type { FilesData } from "@design/fixtures/files.js";
import type { Task } from "@design/fixtures/schedule.js";
import { type SampleTopics, withSampleTopics } from "@design/fixtures/topics.js";
import type { Lang } from "@design/strings/format.js";

const TOPICS = { zh: topics, en: topicsEn } as Record<Lang, SampleTopics>;

const DATA: Record<ReturnType<typeof baseOf>, Record<Lang, unknown>> = {
  demo: { zh: sample, en: sampleEn },
  worst: { zh: worst, en: worstEn },
  empty: { zh: empty, en: emptyEn },
};

export function loadSnapshot(dataset: Dataset, lang: Lang): Snapshot {
  const snap = structuredClone(DATA[baseOf(dataset)][lang]) as Snapshot;
  for (const domain of snap.domains) domain.topicRepos = { max: SHARED_CONSTANTS.topic_repos_max, noteMax: SHARED_CONSTANTS.topic_repo_note_max_chars };
  return dataset === "topics" ? withSampleTopics(snap, structuredClone(TOPICS[lang])) : snap;
}

export function loadTasks(dataset: Dataset, lang: Lang): Task[] {
  return structuredClone((lang === "zh" ? tasksZh : tasksEn)[baseOf(dataset)]) as Task[];
}

/** The file panel's sample disk (design/fixtures/files.json), the same in both languages: it is code. */
export const FILES: FilesData = files;

type SettingsSample = (typeof settingsZh)["demo"];

/**
 * What the device module reads: the settings sample (design/fixtures/settings.json), or in the App the
 * hub data in its shape (data/view.ts). The per-domain and per-device records are keyed by id; each screen reads
 * them through its own record type.
 */
export type SettingsData = Omit<SettingsSample, "domains" | "machines" | "devices" | "clients"> & Record<"domains" | "machines" | "devices" | "clients", Readonly<Record<string, unknown>>>;

/**
 * The same sample as the device rules read it (devices.js): its JSON types the numbers and roles
 * loosely (a plain array where the rules read a used/total pair), so reading it goes through here.
 * The one place that crosses over; when the sample becomes a schema this parses instead.
 */
export function deviceData(data: unknown): DeviceData {
  return data as DeviceData;
}

export function loadSettings(dataset: Dataset, lang: Lang): SettingsData {
  return structuredClone((lang === "zh" ? settingsZh : settingsEn)[baseOf(dataset)]) as SettingsData;
}

export const STRINGS = { zh: strings.zh, en: strings.en };
export const SIZE = tokens.size.desktop;
export const TOUCH = tokens.size.touch;
export const BREAKPOINT = tokens.breakpoint;
export const ICON_STROKE = tokens.stroke.icon;
export const DELAY = tokens.delay;
export const DURATION = tokens.duration;
export const EASE = tokens.ease;
