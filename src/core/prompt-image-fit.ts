import type { PromptCommand } from "@fungi.computer/session-wire";

export type PromptImage = NonNullable<PromptCommand["images"]>[number];

/** Session admission counts UTF-8 text bytes and base64 characters. */
export function promptImageBudget(text: string, count: number): number {
  if (count < 1 || count > 8)
    throw new Error("A message can attach at most 8 images.");
  const budget = Math.floor(
    (1024 * 1024 - new TextEncoder().encode(text).byteLength) / count,
  );
  if (budget < 4)
    throw new Error("The message text leaves no room for attached images.");
  return budget;
}

async function encodePromptImage(blob: Blob): Promise<PromptImage> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { type: "image", mimeType: blob.type, data: btoa(binary) };
}

/** Retained scale-down loop, adapted from Botanical's read-image downsampleImage. */
export async function fitPromptImage(
  source: Blob,
  budget: number,
): Promise<PromptImage> {
  let animation = source.type === "image/gif" ? "GIFs" : undefined;
  if (source.type === "image/webp") {
    if (
      !Reflect.has(globalThis, "ImageDecoder") ||
      !(await ImageDecoder.isTypeSupported(source.type))
    ) {
      if (4 * Math.ceil(source.size / 3) <= budget)
        return encodePromptImage(source);
      throw new Error(
        "This browser cannot check WebP animation; attach a still JPEG or PNG image.",
      );
    }
    const decoder = new ImageDecoder({
      data: await source.arrayBuffer(),
      type: source.type,
    });
    try {
      await decoder.tracks.ready;
      const track = decoder.tracks.selectedTrack;
      if (track === null)
        throw new Error(
          "The browser could not decode the attached WebP image.",
        );
      if (track.animated) animation = "WebP images";
    } finally {
      decoder.close();
    }
  }
  if (animation !== undefined) {
    if (4 * Math.ceil(source.size / 3) > budget)
      throw new Error(
        `Animated ${animation} can't be resized; remove it or attach a still image`,
      );
    return encodePromptImage(source);
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source);
  } catch (cause) {
    throw new Error("The browser could not decode the attached image.", {
      cause,
    });
  }
  try {
    const mimeType = source.type === "image/jpeg" ? "image/jpeg" : "image/webp";
    let edge = Math.min(1568, Math.max(bitmap.width, bitmap.height));
    let quality = 80;
    for (;;) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(bitmap.width * scale)),
        Math.max(1, Math.round(bitmap.height * scale)),
      );
      const context = canvas.getContext("2d");
      if (context === null)
        throw new Error(
          "The browser could not create an image resizing canvas.",
        );
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({
        type: mimeType,
        quality: quality / 100,
      });
      if (blob.type !== mimeType)
        throw new Error(
          `The browser could not encode the attached image as ${mimeType}.`,
        );
      if (4 * Math.ceil(blob.size / 3) <= budget) {
        return await encodePromptImage(blob);
      }
      if (edge <= 256)
        throw new Error(
          "The attached image is still too large at 256 pixels. Remove an image or shorten the message.",
        );
      edge = Math.max(256, Math.floor(edge * 0.75));
      quality = Math.max(50, quality - 10);
    }
  } finally {
    bitmap.close();
  }
}

/** Rebalance a draft's images when its text or attachment count changes. */
export async function fitPromptImages(
  text: string,
  images: readonly PromptImage[],
  picked: readonly File[] = [],
): Promise<readonly PromptImage[]> {
  const budget = promptImageBudget(text, images.length + picked.length);
  const fitted: PromptImage[] = [];
  for (const image of images) {
    if (image.data.length <= budget) fitted.push(image);
    else {
      const bytes = Uint8Array.from(atob(image.data), (char) =>
        char.charCodeAt(0),
      );
      fitted.push(
        await fitPromptImage(
          new Blob([bytes], { type: image.mimeType }),
          budget,
        ),
      );
    }
  }
  for (const file of picked) fitted.push(await fitPromptImage(file, budget));
  return fitted;
}
