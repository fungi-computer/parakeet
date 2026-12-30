import {
  SessionUploadError,
  type SavedSessionUpload,
} from "@fungi.computer/session-wire/uploads";
import { computerIds } from "@fungi.computer/computer-contract/computer-id";

/** One file riding with the draft, from pick to saved. */
export type ComposerFile = Readonly<{
  /** Stable for this chip. */
  key: string;
  /** The name the person picked; the saved name once saved. */
  name: string;
  /** Bytes. */
  size: number;
}> &
  (
    | Readonly<{
        /** Not on the Computer: still going, waiting for it, or given up. */
        state: "uploading" | "starting" | "failed";
      }>
    | Readonly<{
        /** The bytes are on the Computer. */
        state: "saved";
        /** The Computer that holds the file. */
        computerId: string;
        /** Where the file is on that Computer. */
        path: string;
      }>
  );

/** A chip whose bytes are on the Computer. */
export type SavedComposerFile = Extract<ComposerFile, { state: "saved" }>;

/** The chip of a saved upload. */
export function savedComposerFile(
  key: string,
  saved: SavedSessionUpload,
): SavedComposerFile {
  return { key, state: "saved", ...saved };
}

/** The message as sent: one line per file, so the Agent knows where each is. */
export function withChatFileLines(
  text: string,
  files: readonly SavedComposerFile[],
): string {
  return (
    text +
    files
      .map(({ computerId, path, size }) => {
        // One file, one line: nothing in an address may start another.
        const where = `${computerId}:${path}`.replace(
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
          "",
        );
        return `\nChat files saved on Computer ${where} (${String(size)} bytes)`;
      })
      .join("")
  );
}

const uploaded = String.raw`\/workspace\/uploads\/\d{4}-\d\d-\d\d\/`;
/** A saved name's characters, in any script. */
const savedName = String.raw`[\p{L}\p{M}\p{N}._-]+`;
/** The line `withChatFileLines` writes. */
const fileLine = new RegExp(
  String.raw`^Chat files saved on Computer ([^\s:]+):${uploaded}(${savedName}) \((\d+) bytes\)$`,
  "u",
);
/** One picture's address as a host writes it. */
const picturePath = String.raw`([^\s:]+):${uploaded}[0-9a-f]{32}\.(?:png|jpg|gif|webp)`;
const picturePrefix = "Chat images saved on Computer ";

/**
 * Whether this is the line a host adds for a message's pictures, which the
 * thread already draws. It names one real Computer and no more paths than
 * there are pictures: hidden words cannot pass as its address.
 */
function isPictureLine(line: string, pictures: number): boolean {
  if (!line.startsWith(picturePrefix)) return false;
  const whole = new RegExp(`^${picturePath}$`, "u");
  const named = line
    .slice(picturePrefix.length)
    .split(", ")
    .map((path) => whole.exec(path)?.[1]);
  const [first] = named;
  return (
    named.length <= pictures &&
    first !== undefined &&
    computerIds.computer.is(first) &&
    named.every((id) => id === first)
  );
}

/**
 * A sent message as a person reads it: their own words, and the files by name
 * and size. Only whole lines at the end are taken, as the writers append them;
 * a line that does not name a real Computer stays in view. A file line shows
 * as its file; a picture line shows nothing, so only the host's one, last, is
 * hidden, and only on a message with `pictures`.
 */
export function splitChatFileLines(text: string, pictures = 0) {
  const lines = text.split("\n");
  if (isPictureLine(lines.at(-1) ?? "", pictures)) lines.pop();
  const files: Readonly<{ name: string; size: number }>[] = [];
  for (let line = lines.at(-1); line !== undefined; line = lines.at(-1)) {
    const [, computer, name, size] = fileLine.exec(line) ?? [];
    if (
      computer === undefined ||
      name === undefined ||
      !computerIds.computer.is(computer)
    )
      break;
    files.unshift({ name, size: Number(size) });
    lines.pop();
  }
  return { body: lines.join("\n"), files };
}

/** A file's size, short enough for a chip. */
export function chatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  return bytes < 1024 * 1024
    ? `${String(Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Why one file was not attached, in words for the person who picked it. */
export function chatFileFailureMessage(name: string, cause: unknown): string {
  if (!(cause instanceof SessionUploadError))
    return `${name} was not attached: ${cause instanceof Error ? cause.message : "the upload failed"}.`;
  switch (cause.code) {
    case "too_large":
      return `${name} is larger than 32 MB. Attach a smaller file.`;
    case "starting":
      return "The Computer is still starting. Try again in a minute.";
    case "storage_full":
      return "The Computer has no space left. Delete some files and try again.";
    case "no_computer":
      return `${name} was not attached: this Agent has no Computer to save files on. Choose a Computer in the footer, then attach it again.`;
    case "unfunded":
      return `Your Team doesn’t have enough credit to save ${name}. Add credit, then attach it again.`;
    case "invalid_name":
      return `${name} has a name the Computer can’t save. Rename it and attach it again.`;
    case "outside_chat":
      return "Files can’t be attached in a chat shared with people outside your Team.";
    case "archived":
      return "This Agent is archived. Restore it to attach files.";
    case "not_allowed":
      return `You don’t have permission to attach ${name} in this chat.`;
    case "conflict":
      return `Another file took the name of ${name} while it uploaded. Attach it again.`;
    case "busy":
      return `${name} was not attached: this Agent is still taking other files. Attach it again in a moment.`;
    case "rate_limited":
      return "Too many files were attached in a short time. Wait a few minutes and try again.";
    case "connection":
      return `${name} was not attached: the upload did not go through. Reload the page, then attach it again.`;
    case "unavailable":
      return cause.reason === undefined
        ? `${name} was not attached: the Computer did not take it. Try again.`
        : `${name} was not attached: ${cause.reason}`;
  }
}
