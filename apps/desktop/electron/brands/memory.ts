import fs from "node:fs/promises";
import path from "node:path";
import { brandDir } from "./paths";

/**
 * A project's memory: one Markdown file in its folder.
 *
 * What the agent learns about a project while working in it (the look the
 * user settled on, the pacing they liked, a correction they made twice) and
 * would otherwise forget at the end of the chat. Instructions are the user's
 * direction; memory is what the agent noticed, and the user can read and
 * correct it from the project page. A file rather than a field in
 * `brand.json` so it can be opened and edited by hand like the rest of the
 * folder.
 */
export const MEMORY_FILE = "MEMORY.md";

/**
 * The most it may hold. It goes into the prompt whole on every turn, so this
 * is what keeps one project's notes from crowding out the conversation.
 */
export const MAX_MEMORY_CHARS = 20_000;

export class MemoryFullError extends Error {}

function memoryPath(id: string): string {
  return path.join(brandDir(id), MEMORY_FILE);
}

/** Empty when nothing has been written yet. */
export async function readMemory(id: string): Promise<string> {
  return fs.readFile(memoryPath(id), "utf8").catch(() => "");
}

/**
 * One write at a time per project. Several videos in the same project can
 * each be running a turn, and two appends read-then-written at once would
 * lose one of them.
 */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(id) ?? Promise.resolve()).then(work, work);
  queues.set(id, run.catch(() => {}));
  return run;
}

async function store(id: string, content: string): Promise<string> {
  const next = content.trim() ? `${content.trim()}\n` : "";
  if (next.length > MAX_MEMORY_CHARS) {
    throw new MemoryFullError(
      `Memory holds at most ${MAX_MEMORY_CHARS.toLocaleString("en")} characters; this would be ${next.length.toLocaleString("en")}.`,
    );
  }
  const file = memoryPath(id);
  // Through a temporary file, so a crash mid-write leaves the old memory
  // rather than half of the new one.
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, next, "utf8");
  await fs.rename(temp, file);
  return next;
}

/** Replace the whole memory. Empty clears it. */
export function writeMemory(id: string, content: string): Promise<string> {
  return serial(id, () => store(id, content));
}

/** Add to the end, as a new paragraph. */
export function appendMemory(id: string, addition: string): Promise<string> {
  return serial(id, async () => {
    const current = (await readMemory(id)).trimEnd();
    return store(id, current ? `${current}\n\n${addition.trim()}` : addition);
  });
}
