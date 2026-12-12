import { Blob as BufferBlob } from "node:buffer";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fitPromptImage,
  fitPromptImages,
  promptImageBudget,
} from "../src/core/prompt-image-fit.js";

beforeEach(() => {
  vi.stubGlobal("Blob", BufferBlob);
});
afterEach(() => vi.unstubAllGlobals());

function codec(size: (width: number) => number) {
  const close = vi.fn();
  const frames: {
    width: number;
    height: number;
    type: string;
    quality: number;
  }[] = [];
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValue({ width: 4000, height: 3000, close }),
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return { drawImage: vi.fn() };
      }
      convertToBlob(options: { type: string; quality: number }) {
        frames.push({ width: this.width, height: this.height, ...options });
        const bytes = new Uint8Array(size(this.width));
        return {
          type: options.type,
          size: bytes.length,
          arrayBuffer: () => Promise.resolve(bytes.buffer),
        };
      }
    },
  );
  return { close, frames };
}

it("scales a phone JPEG down without changing aspect ratio or MIME", async () => {
  const { close, frames } = codec((width) => width * 100);
  const image = await fitPromptImage(
    new Blob([], { type: "image/jpeg" }),
    100_000,
  );
  expect(image.data.length).toBeLessThanOrEqual(100_000);
  expect(image.mimeType).toBe("image/jpeg");
  expect(frames[0]).toEqual({
    width: 1568,
    height: 1176,
    type: "image/jpeg",
    quality: 0.8,
  });
  expect(frames[1]).toEqual({
    width: 1176,
    height: 882,
    type: "image/jpeg",
    quality: 0.7,
  });
  expect(close).toHaveBeenCalledOnce();
});

it("fits eight images together with UTF-8 text under Session admission", async () => {
  codec((width) => width * 70);
  const text = "🍄".repeat(1000);
  const images = await fitPromptImages(
    text,
    [],
    Array.from(
      { length: 8 },
      () => new File([], "photo.jpg", { type: "image/jpeg" }),
    ),
  );
  expect(images).toHaveLength(8);
  expect(
    images.reduce(
      (sum, image) => sum + image.data.length,
      new TextEncoder().encode(text).length,
    ),
  ).toBeLessThanOrEqual(1024 * 1024);
});

it("preserves PNG transparency by selecting WebP", async () => {
  const { frames } = codec(() => 30);
  expect(
    (await fitPromptImage(new Blob([], { type: "image/png" }), 100)).mimeType,
  ).toBe("image/webp");
  expect(frames[0]?.type).toBe("image/webp");
});

it("rejects floor overflow and releases the decoded image", async () => {
  const { frames, close } = codec(() => 1000);
  await expect(fitPromptImage(new Blob(), 100)).rejects.toThrow(
    "still too large at 256 pixels",
  );
  expect(frames.at(-1)?.width).toBe(256);
  expect(close).toHaveBeenCalledOnce();
});

it("rejects decode failure, excess count and text without image room", async () => {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockRejectedValue(new Error("bad image")),
  );
  await expect(fitPromptImage(new Blob(), 100)).rejects.toThrow(
    "could not decode",
  );
  expect(() => promptImageBudget("", 9)).toThrow("at most 8");
  expect(() => promptImageBudget("x".repeat(1024 * 1024), 1)).toThrow(
    "no room",
  );
});

it("keeps already fitted bytes exact for a later send", async () => {
  const image = {
    type: "image" as const,
    mimeType: "image/jpeg",
    data: "AAAA",
  };
  expect(await fitPromptImages("hello", [image])).toEqual([image]);
});

it("refits existing attachments when added text reduces their budget", async () => {
  const { close } = codec(() => 30);
  const image = {
    type: "image" as const,
    mimeType: "image/jpeg",
    data: "AAAA".repeat(230_000),
  };
  const images = await fitPromptImages("x".repeat(256 * 1024), [image]);
  expect(images[0]?.data.length).toBeLessThanOrEqual(768 * 1024);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["image/gif", "image/webp"])(
  "keeps fitting animated %s bytes and MIME exact",
  async (mimeType) => {
    const bytes = await readFile(
      `test/fixtures/prompt-animated.${mimeType === "image/gif" ? "gif" : "webp"}`,
    );
    const source = new Blob([new Uint8Array(bytes)], { type: mimeType });
    codec(() => 3);
    const bitmap = vi.mocked(createImageBitmap);
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    vi.stubGlobal(
      "ImageDecoder",
      class {
        static isTypeSupported() {
          return Promise.resolve(true);
        }
        tracks = {
          ready: Promise.resolve(),
          selectedTrack: { animated: true },
        };
        close = close;
      },
    );
    expect(
      await fitPromptImage(source, 4 * Math.ceil(bytes.length / 3)),
    ).toEqual({
      type: "image",
      mimeType,
      data: bytes.toString("base64"),
    });
    expect(bitmap).not.toHaveBeenCalled();
    if (mimeType === "image/webp") expect(close).toHaveBeenCalledOnce();
  },
);

it.each([
  [
    "image/gif",
    "Animated GIFs can't be resized; remove it or attach a still image",
  ],
  [
    "image/webp",
    "Animated WebP images can't be resized; remove it or attach a still image",
  ],
])(
  "refuses oversized animated %s before flattening it",
  async (mimeType, message) => {
    const bytes = await readFile(
      `test/fixtures/prompt-animated.${mimeType === "image/gif" ? "gif" : "webp"}`,
    );
    const source = new Blob([new Uint8Array(bytes)], { type: mimeType });
    codec(() => 3);
    const bitmap = vi.mocked(createImageBitmap);
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    vi.stubGlobal(
      "ImageDecoder",
      class {
        static isTypeSupported() {
          return Promise.resolve(true);
        }
        tracks = {
          ready: Promise.resolve(),
          selectedTrack: { animated: true },
        };
        close = close;
      },
    );
    await expect(
      fitPromptImage(source, 4 * Math.ceil(bytes.length / 3) - 1),
    ).rejects.toThrow(message);
    expect(bitmap).not.toHaveBeenCalled();
    if (mimeType === "image/webp") expect(close).toHaveBeenCalledOnce();
  },
);

it.each([undefined, { isTypeSupported: () => Promise.resolve(false) }])(
  "preserves WebP when animation detection is unavailable and refuses unsafe resizing",
  async (decoder) => {
    vi.stubGlobal("ImageDecoder", decoder);
    if (decoder === undefined)
      Reflect.deleteProperty(globalThis, "ImageDecoder");
    const bytes = await readFile("test/fixtures/prompt-animated.webp");
    const source = new Blob([new Uint8Array(bytes)], {
      type: "image/webp",
    });
    const budget = 4 * Math.ceil(bytes.length / 3);
    expect((await fitPromptImage(source, budget)).data).toBe(
      bytes.toString("base64"),
    );
    await expect(fitPromptImage(source, budget - 1)).rejects.toThrow(
      "This browser cannot check WebP animation",
    );
  },
);

it("still resizes a WebP when the browser decoder confirms it is not animated", async () => {
  const { close: bitmapClose } = codec(() => 3);
  const close = vi.fn();
  vi.stubGlobal(
    "ImageDecoder",
    class {
      static isTypeSupported() {
        return Promise.resolve(true);
      }
      tracks = { ready: Promise.resolve(), selectedTrack: { animated: false } };
      close = close;
    },
  );
  const image = await fitPromptImage(
    new Blob([new Uint8Array(30)], { type: "image/webp" }),
    4,
  );
  expect(image.data).toBe("AAAA");
  expect(close).toHaveBeenCalledOnce();
  expect(bitmapClose).toHaveBeenCalledOnce();
});
