#!/usr/bin/env node
// Resize the generated seasonal artwork for the shell and derive macOS template alpha.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const TILE_BG = "#111416";
const TILE_SIZE = 512;
const TILE_MARK_SCALE = 0.78;
const ICONSET_SIZES = [16, 32, 64, 128, 256, 512, 1024];

const themes = ["christmas", "velvet-warren", "clover-room", "love-letters", "midnight-toast"];
for (const theme of themes) {
  const source = fileURLToPath(new URL(`../../ui/public/seasonal/${theme}/mark.png`, import.meta.url));
  const destination = new URL(`../src-tauri/icons/seasonal/${theme}/`, import.meta.url);
  await mkdir(destination, { recursive: true });
  const mark = await sharp(source).trim().toBuffer();
  await sharp(mark).resize(384, 384, { fit: "contain", kernel: "nearest", background: "#00000000" })
    .extend({ top: 64, bottom: 64, left: 64, right: 64, background: "#00000000" })
    .png().toFile(fileURLToPath(new URL("icon.png", destination)));

  const { data, info } = await sharp(mark).resize(36, 36, { fit: "contain", background: "#00000000" })
    .extend({ top: 4, bottom: 4, left: 4, right: 4, background: "#00000000" })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // Keep internal detail in the alpha channel; a solid silhouette loses the envelope and clock.
  for (let i = 0; i < data.length; i += 4) {
    const luminance = (.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]) / 255;
    data[i + 3] = Math.round(data[i + 3] * (1 - luminance * .85));
    data[i] = data[i + 1] = data[i + 2] = 0;
  }
  const tray = await sharp(data, { raw: info }).png().toBuffer();
  await writeFile(new URL("trayTemplate@2x.png", destination), tray);

  if (theme === "christmas") {
    await renderChristmasDockIcons(mark, destination);
  }
  console.log(`Rendered ${theme} Dock and tray icons`);
}

/** Full-bleed charcoal tile plus a macOS-drawn Dock PNG, matching Hollow. */
async function renderChristmasDockIcons(mark, destination) {
  const markSize = Math.round(TILE_SIZE * TILE_MARK_SCALE);
  const placed = await sharp(mark)
    .resize(markSize, markSize, { fit: "contain", kernel: "nearest", background: "#00000000" })
    .png()
    .toBuffer();
  const tile = await sharp({
    create: { width: TILE_SIZE, height: TILE_SIZE, channels: 4, background: TILE_BG },
  }).composite([{ input: placed, gravity: "center" }]).png().toBuffer();
  await writeFile(new URL("icon.png", destination), tile);

  if (process.platform !== "darwin") {
    console.log("Not macOS: kept Christmas icon.png without regenerating dock.png");
    return;
  }

  const iconset = await mkdtemp(join(tmpdir(), "devhub-christmas-iconset-"));
  const setDir = join(iconset, "icon.iconset");
  const icns = join(iconset, "icon.icns");
  try {
    await mkdir(setDir);
    for (const size of ICONSET_SIZES) {
      const frame = await sharp(tile).resize(size, size, { kernel: "nearest" }).png().toBuffer();
      const names = iconsetNames(size);
      for (const name of names) await writeFile(join(setDir, name), frame);
    }
    const built = spawnSync("iconutil", ["-c", "icns", "-o", icns, setDir], { stdio: "inherit" });
    if (built.error) throw built.error;
    if (built.status !== 0) throw new Error("iconutil failed for the Christmas tile");
    await writeFile(new URL("icon.icns", destination), await readFile(icns));

    const helper = fileURLToPath(new URL("../../ui/scripts/render-dock-icon.swift", import.meta.url));
    const dock = fileURLToPath(new URL("dock.png", destination));
    const rendered = spawnSync("swift", [helper, icns, dock], { stdio: "inherit" });
    if (rendered.error) throw rendered.error;
    if (rendered.status !== 0) throw new Error("render-dock-icon.swift failed for Christmas");
  } finally {
    await rm(iconset, { recursive: true, force: true });
  }
}

function iconsetNames(size) {
  // iconutil expects both the 1x and @2x names for each point size.
  const points = {
    16: ["icon_16x16.png"],
    32: ["icon_16x16@2x.png", "icon_32x32.png"],
    64: ["icon_32x32@2x.png"],
    128: ["icon_128x128.png"],
    256: ["icon_128x128@2x.png", "icon_256x256.png"],
    512: ["icon_256x256@2x.png", "icon_512x512.png"],
    1024: ["icon_512x512@2x.png"],
  };
  return points[size] ?? [];
}
