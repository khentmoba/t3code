#!/usr/bin/env node

// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - One-shot rasterizer; sharp only resolves outside the Effect runtime.

// Renders the Weft mark into every icon file the desktop and web builds read.
// `icons:export` needs Icon Composer on macOS, so this rasterizes assets/weft/logo.svg
// with sharp. Do not run `icons:export` here: the brand paths point at assets/weft, so
// it would overwrite these files with T3 artwork. Run: node scripts/export-weft-icons.ts

import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const sourceSvg = NodePath.join(repoRoot, "assets/weft/logo.svg");
const assetsDir = NodePath.join(repoRoot, "assets/weft");
const publicDir = NodePath.join(repoRoot, "apps/web/public");

// sharp is declared by apps/marketing, not by the root workspace.
const requireFromMarketing = NodeModule.createRequire(
  NodePath.join(repoRoot, "apps/marketing/package.json"),
);
const sharp = requireFromMarketing("sharp") as SharpFactory;

interface SharpPipeline {
  resize(
    width: number,
    height: number,
    options: { fit: "contain"; background: { r: number; g: number; b: number; alpha: number } },
  ): SharpPipeline;
  png(): SharpPipeline;
  toBuffer(): Promise<Buffer>;
  toFile(file: string): Promise<unknown>;
}

type SharpFactory = (input: string | Buffer, options?: { density?: number }) => SharpPipeline;

const pngRenditions = [
  { file: "weft-ios-1024.png", size: 1024 },
  { file: "weft-macos-1024.png", size: 1024 },
  { file: "weft-universal-1024.png", size: 1024 },
  { file: "weft-web-apple-touch-180.png", size: 180 },
  { file: "weft-web-icon-192x192.png", size: 192 },
  { file: "weft-web-icon-512x512.png", size: 512 },
  { file: "weft-web-favicon-16x16.png", size: 16 },
  { file: "weft-web-favicon-32x32.png", size: 32 },
] as const;

// The browser reads these copies directly; the web build overrides dist/client from assets/weft.
const publicCopies = [
  { from: "weft-web-apple-touch-180.png", to: "apple-touch-icon.png" },
  { from: "weft-web-icon-192x192.png", to: "icon-192x192.png" },
  { from: "weft-web-icon-512x512.png", to: "icon-512x512.png" },
  { from: "weft-web-favicon-16x16.png", to: "favicon-16x16.png" },
  { from: "weft-web-favicon-32x32.png", to: "favicon-32x32.png" },
] as const;

const renderPng = (size: number) =>
  sharp(sourceSvg, { density: Math.max(72, Math.ceil((size / 128) * 72)) })
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

const main = async () => {
  const rendered = new Map<number, Buffer>();
  const renderOnce = async (size: number) => {
    const cached = rendered.get(size);
    if (cached) return cached;
    const buffer = await renderPng(size);
    rendered.set(size, buffer);
    return buffer;
  };

  for (const rendition of pngRenditions) {
    await sharp(await renderOnce(rendition.size)).toFile(NodePath.join(assetsDir, rendition.file));
  }

  for (const copy of publicCopies) {
    await sharp(NodePath.join(assetsDir, copy.from)).toFile(NodePath.join(publicDir, copy.to));
  }

  const windowsIco = encodePngIco(
    await Promise.all(
      WINDOWS_ICON_SIZES.map(async (size) => ({ size, contents: await renderOnce(size) })),
    ),
  );
  await NodeFSP.writeFile(NodePath.join(assetsDir, "weft-windows.ico"), windowsIco);

  const faviconIco = encodePngIco(
    await Promise.all(
      [16, 32, 48].map(async (size) => ({ size, contents: await renderOnce(size) })),
    ),
  );
  await NodeFSP.writeFile(NodePath.join(assetsDir, "weft-web-favicon.ico"), faviconIco);
  await NodeFSP.writeFile(NodePath.join(publicDir, "favicon.ico"), faviconIco);

  console.log(
    `Rendered Weft icons into ${NodePath.relative(repoRoot, assetsDir)} and apps/web/public.`,
  );
};

await main();
