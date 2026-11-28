import { build } from "esbuild";
await build({
  entryPoints: ["src/offline/cli.ts"], outfile: "dist/offline/cli.mjs",
  bundle: true, platform: "node", format: "esm", target: "node24",
  packages: "external",
});
