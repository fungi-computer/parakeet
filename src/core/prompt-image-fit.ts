import {
  promptImageCharacters,
  type PromptCommand,
} from "@fungi.computer/session-wire";

export type PromptImage = NonNullable<PromptCommand["images"]>[number];

/** Image admission and browser failures retain a stable code and native cause. */
export class PromptImageError extends Error {
  override readonly name = "PromptImageError";
  constructor(
    readonly code:
      "text_budget" | "decode" | "read" | "canvas" | "encode" | "image_budget",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Below this long edge small text in a screenshot is no longer readable. */
const readableEdge = 1024;
/** What a person should know about an image as it will be sent. */
type Loss = Readonly<{ small: boolean; still: boolean }>;
const losses = new WeakMap<PromptImage, Loss>();

/**
 * Base64 characters for each of `count` images. The images of one message share
 * what the text leaves, so more images are each smaller.
 */
export function promptImageBudget(text: string, count: number): number {
  const budget = promptImageCharacters(text, count);
  if (budget < 4)
    throw new PromptImageError(
      "text_budget",
      "The message text leaves no room for attached images.",
    );
  return budget;
}

/** One line for the person when images lose something in fitting the message. */
export function promptImageNotice(
  images: readonly PromptImage[],
): string | undefined {
  const lost = images.map((image) => losses.get(image));
  const small = lost.filter((loss) => loss?.small === true).length;
  const still = lost.filter((loss) => loss?.still === true).length;
  const lines: string[] = [];
  if (small > 0)
    lines.push(
      images.length === 1
        ? "The picture was made smaller to fit. Small text in it may be hard to read."
        : `${String(small)} ${small === 1 ? "picture was" : "pictures were"} made smaller to fit. Send fewer at once for small text.`,
    );
  if (still > 0)
    lines.push(
      still === 1
        ? "An animation was too large, so only its first frame is sent."
        : `${String(still)} animations were too large, so only their first frames are sent.`,
    );
  return lines.length === 0 ? undefined : lines.join(" ");
}

async function readPromptImage(blob: Blob): Promise<ArrayBuffer> {
  try {
    return await blob.arrayBuffer();
  } catch (cause) {
    throw new PromptImageError(
      "read",
      "The browser could not read the attached image.",
      { cause },
    );
  }
}

async function encodePromptImage(blob: Blob): Promise<PromptImage> {
  const bytes = new Uint8Array(await readPromptImage(blob));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { type: "image", mimeType: blob.type, data: btoa(binary) };
}

/** Whether these bytes move; a browser that cannot tell takes every GIF as moving. */
async function isAnimated(source: Blob): Promise<boolean> {
  if (source.type !== "image/gif" && source.type !== "image/webp") return false;
  if (
    !Reflect.has(globalThis, "ImageDecoder") ||
    !(await ImageDecoder.isTypeSupported(source.type))
  )
    return source.type === "image/gif";
  try {
    const decoder = new ImageDecoder({
      data: await readPromptImage(source),
      type: source.type,
    });
    try {
      await decoder.tracks.ready;
      const track = decoder.tracks.selectedTrack;
      if (track === null)
        throw new PromptImageError(
          "decode",
          "The browser could not decode the attached image.",
        );
      return track.animated;
    } finally {
      decoder.close();
    }
  } catch (cause) {
    if (cause instanceof PromptImageError) throw cause;
    throw new PromptImageError(
      "decode",
      "The browser could not decode the attached image.",
      { cause },
    );
  }
}

/**
 * Retained scale-down loop, adapted from Botanical's read-image downsampleImage.
 * An animation that fits is sent as it is; a larger one as its first frame.
 */
export async function fitPromptImage(
  source: Blob,
  budget: number,
): Promise<PromptImage> {
  const moving = await isAnimated(source);
  // Without ImageDecoder a WebP may move unseen; one that fits stays as it is.
  if (
    (moving || source.type === "image/webp") &&
    4 * Math.ceil(source.size / 3) <= budget
  )
    return encodePromptImage(source);
  const url = URL.createObjectURL(source);
  try {
    // Use the display decoder so images the composer can show also resize.
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch (cause) {
      throw new PromptImageError(
        "decode",
        "The browser could not decode the attached image.",
        {
          cause,
        },
      );
    }
    // WebP keeps far more of a screenshot in the same bytes. Safari cannot
    // write it and answers with PNG; it then writes JPEG.
    let mimeType = "image/webp";
    let edge = Math.min(
      1568,
      Math.max(image.naturalWidth, image.naturalHeight),
    );
    let quality = 80;
    for (;;) {
      const scale = Math.min(
        1,
        edge / Math.max(image.naturalWidth, image.naturalHeight),
      );
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(image.naturalWidth * scale)),
        Math.max(1, Math.round(image.naturalHeight * scale)),
      );
      const context = canvas.getContext("2d");
      if (context === null)
        throw new PromptImageError(
          "canvas",
          "The browser could not create an image resizing canvas.",
        );
      let blob: Blob;
      try {
        if (mimeType === "image/jpeg") {
          // JPEG has no transparency; without a ground it would turn black.
          context.fillStyle = "white";
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        blob = await canvas.convertToBlob({
          type: mimeType,
          quality: quality / 100,
        });
      } catch (cause) {
        throw new PromptImageError(
          "encode",
          `The browser could not encode the attached image as ${mimeType}.`,
          { cause },
        );
      }
      if (blob.type !== mimeType && mimeType === "image/webp") {
        mimeType = "image/jpeg";
        continue;
      }
      if (blob.type !== mimeType)
        throw new PromptImageError(
          "encode",
          `The browser could not encode the attached image as ${mimeType}.`,
        );
      if (4 * Math.ceil(blob.size / 3) <= budget) {
        const fitted = await encodePromptImage(blob);
        const original = Math.max(image.naturalWidth, image.naturalHeight);
        losses.set(fitted, {
          small: edge < Math.min(readableEdge, original),
          still: moving,
        });
        return fitted;
      }
      if (edge <= 256)
        throw new PromptImageError(
          "image_budget",
          "The attached image is still too large at 256 pixels. Remove an image or shorten the message.",
        );
      edge = Math.max(256, Math.floor(edge * 0.75));
      quality = Math.max(50, quality - 10);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Rebalance a draft's images when its text or attachment count changes. */
export async function fitPromptImages(
  text: string,
  images: readonly PromptImage[],
  picked: readonly File[] = [],
  /** Told as each picked picture is done with, fitted or not. */
  each?: Readonly<{
    fitted: (file: File) => void;
    /** Absent, the first picture that does not fit throws. */
    failed: (file: File, cause: unknown) => void;
  }>,
): Promise<readonly PromptImage[]> {
  const budget = promptImageBudget(text, images.length + picked.length);
  const fitted: PromptImage[] = [];
  for (const image of images) {
    if (image.data.length <= budget) fitted.push(image);
    else {
      const bytes = Uint8Array.from(atob(image.data), (char) =>
        char.charCodeAt(0),
      );
      const smaller = await fitPromptImage(
        new Blob([bytes], { type: image.mimeType }),
        budget,
      );
      const before = losses.get(image);
      const now = losses.get(smaller);
      losses.set(smaller, {
        small: before?.small === true || now?.small === true,
        still: before?.still === true || now?.still === true,
      });
      fitted.push(smaller);
    }
  }
  for (const file of picked) {
    try {
      fitted.push(await fitPromptImage(file, budget));
      each?.fitted(file);
    } catch (cause) {
      if (each === undefined) throw cause;
      each.failed(file, cause);
    }
  }
  return fitted;
}
