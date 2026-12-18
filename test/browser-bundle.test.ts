// @vitest-environment node
import { build } from "esbuild";
import { expect, it } from "vitest";

it("bundles Parakeet for browsers without the Pi provider runtime or Node imports", async () => {
  const { metafile } = await build({
    entryPoints: ["dist/index.js"],
    platform: "browser",
    format: "esm",
    bundle: true,
    metafile: true,
    write: false,
  });

  const providerRuntime =
    /pi-ai\/dist\/(compat|index|cache-warming|env-api-keys|utils\/provider-env)\.js$/u;
  expect(
    Object.keys(metafile.inputs).filter((path) => providerRuntime.test(path)),
  ).toEqual([]);
  const imports = Object.values(metafile.inputs).flatMap(
    (input) => input.imports,
  );
  expect(imports.filter(({ path }) => path.startsWith("node:"))).toEqual([]);
});
