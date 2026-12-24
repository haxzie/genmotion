import { detectAgents } from "./detect";
import { listModels, type AgentModel } from "./models";
import type { AgentAvailability } from "./types";
import { readSettings, update, type Settings } from "../settings-store";

export type HarnessId = "claude-code" | "codex";

/** Mirrors the Claude Agent SDK's named reasoning-effort levels. */
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export const EFFORT_LEVELS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** Only Claude Code's turns take an effort level today — see `claude-code.ts`. */
export const DEFAULT_EFFORT: EffortLevel = "medium";

export interface HarnessOption extends AgentAvailability {
  /** False while a harness is detected but this build can't drive it yet. */
  supported: boolean;
  /** Why it can't be selected, when it can't. */
  unavailableReason: string | null;
}

export interface HarnessState {
  active: HarnessId;
  /** The model driving the chat, or null to let the harness pick its default. */
  activeModel: string | null;
  /** The reasoning effort the active harness's turns run at. */
  activeEffort: EffortLevel;
  options: HarnessOption[];
  /** Every model the picker can offer, across harnesses. */
  models: AgentModel[];
  /**
   * Harnesses whose own model list couldn't be read, so the picker can say so
   * rather than passing off a nameless placeholder as their lineup.
   */
  modelsUnread: HarnessId[];
}

const DEFAULT: HarnessId = "claude-code";

function storedHarness(settings: Settings): HarnessId | null {
  return settings.harness === "claude-code" || settings.harness === "codex"
    ? settings.harness
    : null;
}

function storedEffort(settings: Settings, harness: HarnessId): EffortLevel {
  const stored = settings.effort?.[harness];
  return (EFFORT_LEVELS as string[]).includes(stored ?? "")
    ? (stored as EffortLevel)
    : DEFAULT_EFFORT;
}

/**
 * Which harnesses this machine could use, and which one is driving the chat.
 *
 * Detection runs per call rather than being cached at launch: a user who
 * installs Claude Code while the app is open should see it appear when they
 * open the picker, not after a restart.
 *
 * `force` is the picker's Retry: re-ask every harness for its models now,
 * ignoring both the cache and the cooldown after a failure.
 */
/**
 * Which harness the next turn runs on, without reading the model list.
 *
 * `harnessState` asks each harness for its models, which can mean starting
 * the CLI just to answer. This is for a caller that needs only the name.
 */
export async function activeHarnessId(): Promise<HarnessId> {
  const detected = await detectAgents();
  const stored = storedHarness(await readSettings());
  const installed = (id: string) => detected.some((agent) => agent.id === id && agent.installed);
  return ((stored && installed(stored) ? stored : detected.find((agent) => agent.installed)?.id) ??
    DEFAULT) as HarnessId;
}

export async function harnessState(force = false): Promise<HarnessState> {
  const detected = await detectAgents();
  const missing: Record<string, string> = {
    "claude-code": "Not found on PATH — install Claude Code and sign in.",
    codex: "Not found on PATH — install the Codex CLI and run codex login.",
  };
  const options: HarnessOption[] = detected.map((agent) => ({
    ...agent,
    supported: true,
    unavailableReason: agent.installed ? null : (missing[agent.id] ?? agent.detail),
  }));

  const settings = await readSettings();
  const stored = storedHarness(settings);
  const usable = options.find((o) => o.id === stored && o.supported && o.installed);
  const fallback = options.find((o) => o.supported && o.installed);
  const active = usable?.id ?? fallback?.id ?? DEFAULT;

  const { models, unread } = await listModels(force).catch(() => ({
    models: [] as AgentModel[],
    unread: [] as HarnessId[],
  }));
  // A stored model that the harness no longer lists — renamed, retired, or
  // chosen on another machine — falls back to the harness's own default rather
  // than being sent as-is and failing at the first turn.
  const chosen = settings.models?.[active];
  const activeModel =
    chosen && models.some((m) => m.harness === active && m.id === chosen) ? chosen : null;

  return {
    active,
    activeModel,
    activeEffort: storedEffort(settings, active),
    options,
    models,
    modelsUnread: unread,
  };
}

/**
 * Pick what drives the chat.
 *
 * Model and harness move together because the picker presents them together:
 * choosing "Sonnet" is choosing Claude Code, and there is no sensible state
 * where the harness is Codex and the model is a Claude one.
 */
export async function setHarness(id: HarnessId, model?: string | null): Promise<HarnessState> {
  const state = await harnessState();
  const option = state.options.find((o) => o.id === id);
  if (!option?.supported || !option.installed) {
    throw new Error(option?.unavailableReason ?? `Unknown harness ${id}`);
  }
  if (model && !state.models.some((m) => m.harness === id && m.id === model)) {
    throw new Error(`${option.label} does not offer a model called ${model}.`);
  }

  await update((settings) => {
    const models = { ...settings.models };
    if (model) models[id] = model;
    return { ...settings, harness: id, models };
  });
  return { ...state, active: id, activeModel: model ?? state.activeModel };
}

/**
 * Set the reasoning effort the given harness's turns run at.
 *
 * Kept separate from `setHarness`: the slider moves independently of the
 * model row, and folding it into that call would mean every model switch had
 * to carry the current effort along or risk resetting it.
 */
export async function setEffort(id: HarnessId, effort: EffortLevel): Promise<HarnessState> {
  if (!EFFORT_LEVELS.includes(effort)) throw new Error(`Unknown effort level ${effort}`);
  const state = await harnessState();
  await update((settings) => ({
    ...settings,
    effort: { ...settings.effort, [id]: effort },
  }));
  return state.active === id ? { ...state, activeEffort: effort } : state;
}

/** The model the next turn should run on, or null for the harness's default. */
export async function activeModel(harness: HarnessId): Promise<string | null> {
  const state = await harnessState();
  if (state.active !== harness) return null;
  return state.activeModel;
}

/** The reasoning effort the next turn should run at. */
export async function activeEffort(harness: HarnessId): Promise<EffortLevel> {
  const state = await harnessState();
  return state.active === harness ? state.activeEffort : DEFAULT_EFFORT;
}
