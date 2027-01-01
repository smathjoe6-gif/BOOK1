# Zahra live helper (step 2)

You paste a viewer's comment, Zahra's brain (Gemini) writes the answer, you press Enter to show it.
The answer goes into a text file that OBS shows on screen. Nothing is posted anywhere; there is no TikTok connection.

## One-time setup on the Mac
1. Open Google Drive, doc `GK_Zahra_Live_Agent_Brain_v5_COMPLETE_2026-12-14`, File > Download > Plain text (.txt).
   Save it as `zahra-brain.txt` in this folder (`zahra-live`).
2. The Gemini key is read from `~/gk-automation/.env` (`GEMINI_API_KEY`). It is never printed.
3. Needs Node 18 or newer (your gk-automation already uses it). No `npm install`.

## Run
    cd ~/BOOK1/zahra-live      (or wherever the repo is on the Mac)
    node zahra.cjs             safe mode: you press Enter before every answer is shown
    node zahra.cjs --speak     also reads the English part aloud with the Mac voice
    node zahra.cjs --auto      shows every answer at once (use only after you trust her)

Type a comment as `Amina: ideas for my living room?` (or just the comment). `/quit` stops.
At "Show it?": Enter = show, `n` = skip, or type your own words to show instead.

## What it protects
- Brain v5 is the system prompt, so all her rules apply (no prices, no brands, ideas only, ONE approved Somali line).
- Any answer with a web link, a copyright line or a price is cleaned or replaced before it can be shown.
- The Mac voice skips the approved Somali lines (it would mispronounce them). Say those yourself, or play your own clips.
- `zahra-answer.txt` is overwritten with each shown answer, starting with `@name`.

## OBS (not tested by Claude: menu names can differ by version)
1. Sources > + > Text (FreeType2) > tick "Read from file" > choose `zahra-answer.txt`. Style it (size, colour, a dark box).
2. Add her intro clip as a Media Source, and a still picture of Zahra for the rest of the live.
3. Label the scene "AI character" in the live title or on screen.
4. Start Virtual Camera in OBS. In TikTok LIVE Studio choose the OBS Virtual Camera as the camera.
5. Test with a private/closed live first. Check TikTok's current rules for going live from a computer and for AI characters.

## Not built yet
- Reading TikTok comments automatically (no official TikTok way found; unofficial tools risk the account).
- Letting her see the camera (the Gemini API can take pictures; later, and only after Joe decides).
- Paid voice or avatar services: none used. Joe confirms every price first.

## Voice test (free tier only)

`node zahra-live/voice-test.cjs` reads one sentence with Gemini text-to-speech, saves `zahra-voice-test.wav` and plays it.
`--voice Puck` picks another voice, `--list` shows names, `--text "..."` your own sentence.
If Google answers 429 (free quota) or asks for billing, it says so and stops: never turn billing on (Joe's rule).

## Voice in the live helper

`node zahra-live/zahra.cjs --voice` (or `--voice Puck`) reads every shown answer aloud with Gemini's voice.
Since 1 Jan 2027 the voice is played BY OBS: the helper creates an OBS sound source `Zahra voice` (Media Source, audio only,
monitor + output) and plays each answer's wav file in it over the WebSocket. The stream hears only her voice; Joe hears it
through OBS's monitoring device. OBS settings: Settings > Audio > Monitoring Device = Default (follows the JBL or the Mac
speakers) and Desktop Audio = Disabled (so music / YouTube on the Mac never reach the live). No BlackHole or Multi-Output
Device is needed any more. `ZAHRA_VOICE_VIA_OBS=false` goes back to `afplay` (the old Multi-Output way); if OBS cannot be
reached the helper also falls back to `afplay`. A 429 / billing answer switches the voice off and Zahra continues as text only.

## Answer clips with lip sync (`clip.cjs`)

`node zahra-live/clip.cjs --video "<her clip>.mp4" --text "I cannot talk about prices. Please leave a comment." --name prices`
makes Gemini's voice (free tier), loops her clip to fit, runs `lipsync` (MuseTalk, ~/gk-lipsync) and saves `zahra-live/clips/prices.mp4`.
`--wav-only` makes only the voice file. For the live chat only: never put these clips in GK_DROP / GK_TERMINAL / GK_JING.

## Lip check (`lips-check.cjs`)

`node zahra-live/lips-check.cjs zahra-live/clips/hello.mp4` sends one short video (up to 18 MB) to Gemini (free tier, key from `~/gk-automation/.env`),
asks exactly what is wrong at the lips, prints the report, saves `<name>_lips_report.txt` and copies it to the Mac clipboard.
A 429 or billing answer stops it: never turn billing on.

## Make all standard answers (from the brain)

`node zahra-live/make-all.cjs --video "<her clip>.mp4"` makes every answer in `answers.json` (welcome, who are you, prices, not sure, ideas...) one after another into `zahra-live/clips/`. Existing clips are skipped; `--only prices,welcome`, `--limit 3`, `--redo` are available. Each clip takes a few minutes on the Mac (about 1.7 frames/s); use `caffeinate -i` so it does not sleep. For the live chat only, never GK_DROP / GK_TERMINAL / GK_JING.

## Live with the made clips in OBS (`--clips`)
1. OBS: Tools > WebSocket Server Settings > Enable, port 4455, set a password. Put `OBS_WEBSOCKET_PASSWORD=...` in `~/gk-automation/.env` (replace the line, never paste it in chat).
2. OBS scene `Zahra's voice`: add Media Source named `Zahra clip` (no file yet, untick Loop, tick "Close file when inactive"), above her still picture. Names can be changed with `ZAHRA_OBS_SCENE` / `ZAHRA_OBS_SOURCE`.
3. `node zahra-live/zahra.cjs --clips` (no `--voice`: the clip has her voice). Each shown answer picks the best clip from `zahra-live/clips/*.mp4` (matched to `answers.json`), plays it, hides it again.
Needs Node 22+. Not tested against a live OBS.

## No typing: double-click launchers
Copy her source clips (.mp4) into `~/gk-automation/zahra-live/sources/` once. Then double-click `Make Zahra Clips.command` (makes the answer clips) and `Zahra Live.command` (live helper + OBS). First time only: right-click > Open, then Open.

## Daily clip maker + fallback
`Install Daily Clip Maker.command` (double-click once) makes the missing clips every day at 08:15 until all 15 exist. In live mode `--clips`, when no clip fits, `not_sure.mp4` plays (text only if it is missing).

## YouTube live chat (`--chat`)

`node zahra-live/zahra.cjs --clips --chat` (the `Zahra Live.command` launcher does this) also reads the chat of the broadcast that is live NOW on the main YouTube login (`token.json`, same login as the Mac script). Each new viewer message shows as `[YouTube chat] name: text`, Zahra answers it, you press Enter (empty) at "Show it?", and the clip plays. Add `--auto` to show every answer without asking.
- Read only: nothing is ever written into the chat. Messages older than the helper start, links and 1-letter messages are ignored. If many messages wait, only the newest 5 are answered.
- Start OBS streaming first, or start the helper first: it checks every 30 s until a live exists.
- Costs YouTube quota (5 units a poll, every 10 s = about 1,800 units an hour; the day allows 10,000 shared with uploads). `Zahra Live.command` polls every 5 s (about 3,600 units an hour); `ZAHRA_CHAT_POLL_SECONDS=10` or 20 spends less. If quota runs out the reader stops and typing by hand still works.
- The chat only exists when the live is Unlisted or Public (Private hides it). Viewers see her answer about 1 minute late (YouTube delay).
- **Her answer is also written into the chat** (`Zahra (AI): @name ...`, max 200 characters, posted by the channel account; 50 quota units each). `--no-chat-reply` turns it off. Her own lines are never answered again. If YouTube refuses (quota/permission) the answer stays on screen only.
- `Zahra Live.command` now starts with `--auto`: no Enter needed, every answer is shown at once. Remove `--auto` from that file to approve each answer by hand again.

## One click: `Start Zahra.command`

Double-click `zahra-live/Start Zahra.command` (in Finder). It updates the code, opens OBS if it is closed, connects to OBS, asks **"Go live now? y"** (and presses Start Streaming for you; if OBS shows a YouTube window click it once), then starts Zahra with her clips, the YouTube chat and automatic answers. **Control + C** stops Zahra and asks **"Stop streaming? y"**. It never changes Private / Unlisted / Public: that stays in YouTube Studio. If OBS has no scene "Zahra's voice" it warns you.
Chat speed: a look every 8 s when quiet, every 2.5 s for a minute after any message (`ZAHRA_CHAT_POLL_SECONDS`, `ZAHRA_CHAT_FAST_SECONDS`); YouTube's own minimum wait still applies.

## Streaming chat (optional, faster answers)

Set `ZAHRA_CHAT_STREAM=true` before starting (needs `npm install @grpc/grpc-js @grpc/proto-loader` once). YouTube then pushes each chat message to the helper instead of the helper asking every few seconds. It costs about the same quota as a look every 10 seconds (about 1,800 units an hour of the 10,000 a day), so keep lives short. If the packages are missing or streaming fails it falls back to the normal look by itself.
