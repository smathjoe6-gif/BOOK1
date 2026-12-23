import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { run } from './aspectRatio.js';
import { config } from './config.js';
import { expandHome, isLocalDropName } from './localDrop.js';

// Joe 23 Dec: every video the pipe posts gets a short GK Legend Studio card at the
// START and at the END (recognition), added by the pipe itself, so Joe and GK Bot
// never have to edit videos by hand. Intro = GK logo (plus the sting sound if
// BRAND_STING_FILE is set), outro = logo + "Follow for more" + copyright line.
// Off until BRAND_CARDS=true. A file name containing BRAND_SKIP_WORD (default NOBRAND)
// is left alone, and any failure just posts the video unchanged.

const W = 1080;
const H = 1920;
const LOGO = path.join(process.cwd(), 'assets', 'gk-logo.png');
const MAX_BRANDED_SECONDS = 180;
const FIX = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';

function esc(s) {
  return String(s).replace(/[<>&"']/g, '');
}

async function cardPng(outPath, { footer, line }) {
  const logo = await sharp(LOGO).resize({ width: 760 }).png().toBuffer();
  const meta = await sharp(logo).metadata();
  const logoTop = Math.round(H / 2 - meta.height / 2 - (line ? 60 : 0));
  const texts =
    (line
      ? `<text x="540" y="${logoTop + meta.height + 120}" text-anchor="middle" style="font-family:Arial,Helvetica,sans-serif;font-weight:bold;font-size:64px;fill:#d4af37">${esc(line)}</text>`
      : '') +
    (footer
      ? `<text x="540" y="${H - 330}" text-anchor="middle" style="font-family:Arial,Helvetica,sans-serif;font-size:32px;fill:#bbbbbb">${esc(footer)}</text>`
      : '');
  const svg = Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${texts}</svg>`);
  await sharp({ create: { width: W, height: H, channels: 3, background: '#0b0b0b' } })
    .composite([
      { input: logo, left: Math.round((W - meta.width) / 2), top: logoTop },
      { input: svg, left: 0, top: 0 },
    ])
    .png()
    .toFile(outPath);
}

async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file]);
  const j = JSON.parse(out);
  return {
    duration: Number(j.format?.duration) || 0,
    hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'),
  };
}

// Returns the path of the branded copy, or inputPath when branding is off/skipped/failed.
export async function addBrandCards(inputPath, name = '') {
  if (!config.brandCards) return inputPath;
  const skip = config.brandSkipWord;
  if (skip && name.toLowerCase().includes(skip.toLowerCase())) return inputPath;
  if (isLocalDropName(name)) {
    console.log(`Brand cards: "${name}" came from GK Bot's drop folder (it adds its own cards) -- left unchanged.`);
    return inputPath;
  }
  if (!fs.existsSync(LOGO)) {
    console.error('Brand cards: assets/gk-logo.png is missing -- posting the video unchanged.');
    return inputPath;
  }
  const { duration, hasAudio } = await probe(inputPath);
  if (!duration || duration > MAX_BRANDED_SECONDS) {
    console.log(`Brand cards: "${name}" is ${Math.round(duration)} s -- left unchanged (only videos up to ${MAX_BRANDED_SECONDS} s get cards).`);
    return inputPath;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-brand-'));
  const introPng = path.join(tmp, 'intro.png');
  const outroPng = path.join(tmp, 'outro.png');
  const outPath = path.join(os.tmpdir(), `gk-branded-${Date.now()}.mp4`);
  try {
    const d1 = config.brandIntroSeconds;
    const d2 = config.brandOutroSeconds;
    await cardPng(introPng, {});
    await cardPng(outroPng, { line: config.brandOutroText, footer: '© 2026 GK Legend Studio. All rights reserved.' });

    const sting = expandHome(config.brandStingFile);
    const useSting = sting && fs.existsSync(sting);
    const args = ['-y', '-loop', '1', '-t', String(d1), '-i', introPng, '-i', inputPath, '-loop', '1', '-t', String(d2), '-i', outroPng];
    let next = 3;
    let stingIdx = -1;
    if (useSting) {
      args.push('-i', sting);
      stingIdx = next++;
    }
    const vf = (i, o) => `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,format=yuv420p[${o}]`;
    const sil = (d) => `anullsrc=r=44100:cl=stereo,atrim=0:${d},asetpts=PTS-STARTPTS`;
    const parts = [vf(0, 'v0'), vf(1, 'v1'), vf(2, 'v2')];
    parts.push(
      useSting
        ? `[${stingIdx}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${d1},asetpts=PTS-STARTPTS,afade=t=out:st=${Math.max(0, d1 - 0.4)}:d=0.4,apad=whole_dur=${d1}[a0]`
        : `${sil(d1)}[a0]`
    );
    parts.push(
      hasAudio
        ? `[1:a]aresample=44100,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a1]`
        : `${sil(duration)}[a1]`
    );
    parts.push(`${sil(d2)}[a2]`);
    for (let i = 3; i < parts.length; i++) parts[i] = parts[i].replace(/\[(a\d)\]$/, `,${FIX}[$1]`);
    parts.push('[v0][a0][v1][a1][v2][a2]concat=n=3:v=1:a=1[v][a]');

    await run('ffmpeg', [
      ...args,
      '-filter_complex', parts.join(';'),
      '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
      outPath,
    ]);
    console.log(`Brand cards: added ${d1}s intro + ${d2}s end card to "${name}".`);
    return outPath;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
