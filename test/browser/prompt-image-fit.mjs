import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import process from "node:process";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  entryPoints: [
    new URL("../../src/core/prompt-image-fit.ts", import.meta.url).pathname,
  ],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "promptImages",
  platform: "browser",
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.route("https://prompt-image-fit.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("https://prompt-image-fit.test/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const malformed = await page.evaluate(async () => {
    // Exact composer-materials.mjs fixture: its IDAT checksum is bad, but <img>
    // displays it. The createImageBitmap path added in 80d24be02f rejects it.
    const bytes = Uint8Array.from(
      globalThis.atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1kAAAAASUVORK5CYII=",
      ),
      (char) => char.charCodeAt(0),
    );
    const source = new globalThis.Blob([bytes], { type: "image/png" });
    const url = globalThis.URL.createObjectURL(source);
    try {
      const displayed = new globalThis.Image();
      displayed.src = url;
      await displayed.decode();
      const fitted = await globalThis.promptImages.fitPromptImage(
        source,
        10000,
      );
      const bitmap = await globalThis.createImageBitmap(
        new globalThis.Blob(
          [
            Uint8Array.from(globalThis.atob(fitted.data), (char) =>
              char.charCodeAt(0),
            ),
          ],
          { type: fitted.mimeType },
        ),
      );
      try {
        return {
          displayed: [displayed.naturalWidth, displayed.naturalHeight],
          fitted: [bitmap.width, bitmap.height],
          mimeType: fitted.mimeType,
          withinBudget: fitted.data.length <= 10000,
        };
      } finally {
        bitmap.close();
      }
    } finally {
      globalThis.URL.revokeObjectURL(url);
    }
  });
  assert.deepEqual(malformed, {
    displayed: [1, 1],
    fitted: [1, 1],
    mimeType: "image/webp",
    withinBudget: true,
  });
  process.stdout.write(
    `PASS browser-displayable bad-IDAT PNG ${JSON.stringify(malformed)}\n`,
  );
  const rejected = await page.evaluate(async () => {
    try {
      await globalThis.promptImages.fitPromptImage(
        new globalThis.Blob([new Uint8Array([98, 97, 100])], {
          type: "image/png",
        }),
        10000,
      );
      return null;
    } catch (error) {
      return {
        name: error.name,
        code: error.code,
        message: error.message,
        nativeCause: error.cause instanceof globalThis.DOMException,
      };
    }
  });
  assert.deepEqual(rejected, {
    name: "PromptImageError",
    code: "decode",
    message: "The browser could not decode the attached image.",
    nativeCause: true,
  });
  process.stdout.write(
    `PASS native decode failure retains code and cause ${JSON.stringify(rejected)}\n`,
  );
  const result = await page.evaluate(async () => {
    const source = new globalThis.OffscreenCanvas(4000, 3000);
    const context = source.getContext("2d");
    const pixels = context.createImageData(4000, 3000);
    let seed = 42;
    for (let index = 0; index < pixels.data.length; index += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.data[index] = seed & 255;
      pixels.data[index + 1] = (seed >>> 8) & 255;
      pixels.data[index + 2] = (seed >>> 16) & 255;
      pixels.data[index + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    const jpeg = await source.convertToBlob({
      type: "image/jpeg",
      quality: 0.95,
    });
    const files = Array.from(
      { length: 8 },
      () => new globalThis.File([jpeg], "photo.jpg", { type: jpeg.type }),
    );
    const text = "🍄".repeat(1000);
    const images = await globalThis.promptImages.fitPromptImages(
      text,
      [],
      files,
    );
    const dimensions = [];
    for (const image of images) {
      const blob = new globalThis.Blob(
        [
          Uint8Array.from(globalThis.atob(image.data), (char) =>
            char.charCodeAt(0),
          ),
        ],
        { type: image.mimeType },
      );
      const bitmap = await globalThis.createImageBitmap(blob);
      dimensions.push([bitmap.width, bitmap.height]);
      bitmap.close();
    }
    const transparent = new globalThis.OffscreenCanvas(100, 100);
    const out = transparent.getContext("2d");
    const png = await transparent.convertToBlob({ type: "image/png" });
    const alpha = await globalThis.promptImages.fitPromptImage(png, 10000);
    const alphaBlob = new globalThis.Blob(
      [
        Uint8Array.from(globalThis.atob(alpha.data), (char) =>
          char.charCodeAt(0),
        ),
      ],
      { type: alpha.mimeType },
    );
    const bitmap = await globalThis.createImageBitmap(alphaBlob);
    out.drawImage(bitmap, 0, 0);
    bitmap.close();
    const smallDimensions = [];
    for (const [width, height] of [
      [1, 1],
      [3, 7],
      [1, 257],
      [257, 1],
    ]) {
      const small = new globalThis.OffscreenCanvas(width, height);
      small.getContext("2d").fillRect(0, 0, width, height);
      const blob = await small.convertToBlob({ type: "image/png" });
      const fitted = await globalThis.promptImages.fitPromptImage(blob, 10000);
      const decoded = await globalThis.createImageBitmap(
        new globalThis.Blob(
          [
            Uint8Array.from(globalThis.atob(fitted.data), (char) =>
              char.charCodeAt(0),
            ),
          ],
          { type: fitted.mimeType },
        ),
      );
      smallDimensions.push([decoded.width, decoded.height]);
      decoded.close();
    }
    return {
      smallDimensions,
      sourceBytes: jpeg.size,
      total: images.reduce(
        (sum, image) => sum + image.data.length,
        new globalThis.TextEncoder().encode(text).length,
      ),
      mimeTypes: images.map((image) => image.mimeType),
      dimensions,
      alphaMime: alpha.mimeType,
      alpha: out.getImageData(0, 0, 1, 1).data[3],
    };
  });
  assert.deepEqual(result.smallDimensions, [
    [1, 1],
    [3, 7],
    [1, 257],
    [257, 1],
  ]);
  assert.ok(result.sourceBytes > 1024 * 1024);
  assert.ok(result.total <= 1_700_000);
  assert.deepEqual(result.mimeTypes, Array(8).fill("image/webp"));
  for (const [width, height] of result.dimensions) {
    assert.ok(width <= 1568);
    assert.ok(Math.abs(width / height - 4 / 3) < 0.01);
  }
  assert.equal(result.alphaMime, "image/webp");
  assert.equal(result.alpha, 0);
  const fixtures = await Promise.all(
    ["gif", "webp"].map(async (extension) => ({
      mimeType: `image/${extension}`,
      bytes: Array.from(
        await readFile(
          new URL(`../fixtures/prompt-animated.${extension}`, import.meta.url),
        ),
      ),
    })),
  );
  const animations = await page.evaluate(async (inputs) => {
    const results = [];
    for (const input of inputs) {
      const bytes = new Uint8Array(input.bytes);
      const decoder = new globalThis.ImageDecoder({
        type: input.mimeType,
        data: bytes,
      });
      let frames;
      try {
        await decoder.tracks.ready;
        frames = decoder.tracks.selectedTrack.frameCount;
      } finally {
        decoder.close();
      }
      const blob = new globalThis.Blob([bytes], { type: input.mimeType });
      const original = globalThis.btoa(String.fromCharCode(...bytes));
      const image = await globalThis.promptImages.fitPromptImage(
        blob,
        original.length,
      );
      const still = await globalThis.promptImages.fitPromptImage(
        // Decoders ignore what follows the image, so this one is only heavier.
        new globalThis.Blob([bytes, new Uint8Array(20_000)], {
          type: input.mimeType,
        }),
        10_000,
      );
      results.push({
        mimeType: image.mimeType,
        exact: image.data === original,
        frames,
        still: still.mimeType,
        notice: globalThis.promptImages.promptImageNotice([still]),
      });
    }
    return results;
  }, fixtures);
  assert.deepEqual(animations, [
    {
      mimeType: "image/gif",
      exact: true,
      frames: 2,
      still: "image/webp",
      notice: "An animation was too large, so only its first frame is sent.",
    },
    {
      mimeType: "image/webp",
      exact: true,
      frames: 2,
      still: "image/webp",
      notice: "An animation was too large, so only its first frame is sent.",
    },
  ]);
  process.stdout.write(
    `PASS animation preservation ${JSON.stringify(animations)}\n`,
  );
  process.stdout.write(
    `PASS real browser image fitting ${JSON.stringify(result)}\n`,
  );
} finally {
  await browser.close();
}
