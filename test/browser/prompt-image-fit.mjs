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
    return {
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
  assert.ok(result.sourceBytes > 1024 * 1024);
  assert.ok(result.total <= 1024 * 1024);
  assert.deepEqual(result.mimeTypes, Array(8).fill("image/jpeg"));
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
      const refusal = await globalThis.promptImages
        .fitPromptImage(blob, original.length - 1)
        .then(
          () => null,
          (cause) => cause.message,
        );
      results.push({
        mimeType: image.mimeType,
        exact: image.data === original,
        frames,
        refusal,
      });
    }
    return results;
  }, fixtures);
  assert.deepEqual(animations, [
    {
      mimeType: "image/gif",
      exact: true,
      frames: 2,
      refusal:
        "Animated GIFs can't be resized; remove it or attach a still image",
    },
    {
      mimeType: "image/webp",
      exact: true,
      frames: 2,
      refusal:
        "Animated WebP images can't be resized; remove it or attach a still image",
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
