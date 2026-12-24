import { Blob as BufferBlob } from "node:buffer";
import { readFile } from "node:fs/promises";
import { maximumPromptBytes, promptBytes } from "@fungi.computer/session-wire";
import { PromptCommandSchema } from "@fungi.computer/session-wire/client-boundary";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fitPromptImage,
  fitPromptImages,
  promptImageBudget,
  promptImageNotice,
  PromptImageError,
} from "../src/core/prompt-image-fit.js";

const releaseSourceUrl = vi.fn();

beforeEach(() => {
  releaseSourceUrl.mockClear();
  vi.stubGlobal("Blob", BufferBlob);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn().mockReturnValue("blob:prompt-image"),
    revokeObjectURL: releaseSourceUrl,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function codec(size: (width: number) => number, width = 4000, height = 3000) {
  const release = releaseSourceUrl;
  const frames: {
    width: number;
    height: number;
    type: string;
    quality: number;
  }[] = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      naturalWidth = width;
      naturalHeight = height;
      decode = vi.fn().mockResolvedValue(undefined);
    },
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
  return { release, frames };
}

it("scales a phone JPEG down to WebP without changing its aspect ratio", async () => {
  const { release, frames } = codec((width) => width * 100);
  const image = await fitPromptImage(
    new Blob([], { type: "image/jpeg" }),
    100_000,
  );
  expect(image.data.length).toBeLessThanOrEqual(100_000);
  expect(image.mimeType).toBe("image/webp");
  expect(frames[0]).toEqual({
    width: 1568,
    height: 1176,
    type: "image/webp",
    quality: 0.8,
  });
  expect(frames[1]).toEqual({
    width: 1176,
    height: 882,
    type: "image/webp",
    quality: 0.7,
  });
  expect(release).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
});

it("fits a one-pixel PNG without losing its dimensions", async () => {
  const { frames, release } = codec(() => 30, 1, 1);
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1kAAAAASUVORK5CYII=",
    "base64",
  );
  const result = await fitPromptImage(
    new Blob([bytes], { type: "image/png" }),
    100,
  );
  expect(result).toMatchObject({ mimeType: "image/webp", type: "image" });
  expect(result.data.length).toBeLessThanOrEqual(100);
  expect(frames).toEqual([
    { width: 1, height: 1, type: "image/webp", quality: 0.8 },
  ]);
  expect(release).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
});

it("fits forty images together with UTF-8 text under Session admission", async () => {
  codec((width) => width * 40);
  const text = "🍄".repeat(1000);
  const images = await fitPromptImages(
    text,
    [],
    Array.from(
      { length: 40 },
      () => new File([], "photo.jpg", { type: "image/jpeg" }),
    ),
  );
  expect(images).toHaveLength(40);
  expect(promptBytes(text, images)).toBeLessThanOrEqual(maximumPromptBytes);
  expect(promptImageNotice(images)).toBe(
    "40 pictures were made smaller to fit. Send fewer at once for small text.",
  );
  // The notice stays while the same images wait, and goes with them.
  expect(promptImageNotice(await fitPromptImages("short", images))).toContain(
    "40 pictures",
  );
  expect(promptImageNotice([])).toBeUndefined();
});

it.each(["image/gif", "image/png"])(
  "sends one large %s only in a size the message accepts",
  async (mimeType) => {
    // Over one image's room, though the whole message has more.
    const large = new Uint8Array(1_000_000);
    codec((width) => width * 600, 1500, 1000);
    const images = await fitPromptImages(
      "Look",
      [],
      [new File([large], "large", { type: mimeType })],
    );
    const sent = Schema.decodeUnknownSync(PromptCommandSchema)({
      type: "prompt",
      requestId: "large",
      text: "Look",
      delivery: "followUp",
      images,
    });
    expect(sent.images).toEqual(images);
    expect(images[0]?.data.length).toBeGreaterThan(700_000);
  },
);

it("writes JPEG on white where the browser cannot write WebP", async () => {
  const drawn: string[] = [];
  codec(() => 3);
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      width = 1;
      height = 1;
      getContext() {
        return {
          fillStyle: "",
          fillRect: () => drawn.push("ground"),
          drawImage: () => drawn.push("image"),
        };
      }
      convertToBlob({ type }: { type: string }) {
        return Promise.resolve(
          new BufferBlob([new Uint8Array(3)], {
            type: type === "image/webp" ? "image/png" : type,
          }),
        );
      }
    },
  );
  const image = await fitPromptImage(new Blob([], { type: "image/png" }), 100);
  expect(image.mimeType).toBe("image/jpeg");
  expect(drawn).toEqual(["image", "ground", "image"]);
});

it("preserves PNG transparency by selecting WebP", async () => {
  const { frames } = codec(() => 30);
  expect(
    (await fitPromptImage(new Blob([], { type: "image/png" }), 100)).mimeType,
  ).toBe("image/webp");
  expect(frames[0]?.type).toBe("image/webp");
});

it("rejects floor overflow and releases the decoded image", async () => {
  const { frames, release } = codec(() => 1000);
  await expect(fitPromptImage(new Blob(), 100)).rejects.toThrow(
    "still too large at 256 pixels",
  );
  expect(frames.at(-1)?.width).toBe(256);
  expect(release).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
});

it("rejects decode failure and text without image room", async () => {
  const decodeCause = new Error("bad image");
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = vi.fn().mockRejectedValue(decodeCause);
    },
  );
  const fitting = fitPromptImage(new Blob(), 100);
  await expect(fitting).rejects.toBeInstanceOf(PromptImageError);
  await expect(fitting).rejects.toMatchObject({
    code: "decode",
    message: "The browser could not decode the attached image.",
    cause: decodeCause,
  });
  expect(releaseSourceUrl).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
  expect(() => promptImageBudget("x".repeat(maximumPromptBytes), 1)).toThrow(
    "no room",
  );
});

it("retains the file-read cause when preparing an animated attachment", async () => {
  const cause = new Error("file is no longer readable");
  const source = new Blob([new Uint8Array(3)], { type: "image/gif" });
  vi.spyOn(source, "arrayBuffer").mockRejectedValue(cause);
  await expect(fitPromptImage(source, 100)).rejects.toMatchObject({
    code: "read",
    cause,
  });
});

it("retains the encoder cause and releases its source URL", async () => {
  const { release } = codec(() => 30);
  const cause = new Error("encoder unavailable");
  vi.spyOn(OffscreenCanvas.prototype, "convertToBlob").mockRejectedValue(cause);
  await expect(
    fitPromptImage(new Blob([], { type: "image/png" }), 100),
  ).rejects.toMatchObject({
    code: "encode",
    cause,
  });
  expect(release).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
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
  const { release } = codec(() => 30);
  const image = {
    type: "image" as const,
    mimeType: "image/jpeg",
    data: "AAAA".repeat(400_000),
  };
  const images = await fitPromptImages("x".repeat(256 * 1024), [image]);
  expect(images[0]?.data.length).toBeLessThan(maximumPromptBytes - 256 * 1024);
  expect(release).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
});

it.each(["image/gif", "image/webp"])(
  "keeps fitting animated %s bytes and MIME exact",
  async (mimeType) => {
    const bytes = await readFile(
      `test/fixtures/prompt-animated.${mimeType === "image/gif" ? "gif" : "webp"}`,
    );
    const source = new Blob([new Uint8Array(bytes)], { type: mimeType });
    codec(() => 3);
    const decode = vi.fn();
    const close = vi.fn();
    vi.stubGlobal("Image", decode);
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
    expect(decode).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  },
);

it.each(["image/gif", "image/webp"])(
  "sends the first frame of an animated %s that is too large, and says so",
  async (mimeType) => {
    const bytes = await readFile(
      `test/fixtures/prompt-animated.${mimeType === "image/gif" ? "gif" : "webp"}`,
    );
    const source = new Blob([new Uint8Array(bytes)], { type: mimeType });
    codec(() => 3);
    const close = vi.fn();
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
    const still = await fitPromptImage(
      source,
      4 * Math.ceil(bytes.length / 3) - 1,
    );
    expect(still).toMatchObject({ mimeType: "image/webp", data: "AAAA" });
    expect(promptImageNotice([still])).toBe(
      "An animation was too large, so only its first frame is sent.",
    );
    expect(close).toHaveBeenCalledOnce();
  },
);

it.each([undefined, { isTypeSupported: () => Promise.resolve(false) }])(
  "keeps a WebP that fits when animation detection is unavailable, and resizes a larger one",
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
    codec(() => 3);
    expect((await fitPromptImage(source, budget - 1)).data).toBe("AAAA");
  },
);

it("still resizes a WebP when the browser decoder confirms it is not animated", async () => {
  const { release } = codec(() => 3);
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
  expect(release).toHaveBeenCalledExactlyOnceWith("blob:prompt-image");
});
