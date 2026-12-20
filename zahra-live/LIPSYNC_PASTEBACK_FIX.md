# Lip-sync fix: doubled lips / duplicated teeth + flicker

For a Claude DESKTOP session on Joe's Mac (the code is `~/gk-lipsync`, which is not in this repo and is not reachable from the cloud session).

## What Joe sees
- Doubled lips and duplicated teeth: the original mouth still shows faintly under the new one.
- Flicker: the mouth patch moves slightly differently from frame to frame.

## Likely causes (both in the paste-back step of `~/gk-lipsync/lipsync.py`)
1. The pasted mouth patch (and its mask) is smaller than the original mouth, or its edge is hard, so the old lips and teeth show around or through it.
2. The face box, landmarks or paste position are recomputed on every frame, so the patch jitters by a pixel or two. The generated mouth also differs a little between frames.

## Changes to make
1. Cover the whole old mouth. Build the paste mask from the lip and jaw landmarks, dilate it about 15-25% so it reaches past the lip corners and the chin line, then feather the edge (Gaussian blur, 8-15 px at 512 px crop). Do not use a hard rectangle.
2. Blend in float, not 8-bit, and match the colour of the patch to the surrounding skin (mean/std transfer inside the mask ring) before blending.
3. Stop the jitter. Smooth the face box and landmarks over time (exponential moving average, alpha about 0.3-0.5, or a 5-9 frame median). Re-use one crop transform per shot when the head barely moves.
4. Smooth the generated mouth across frames: blend each pasted patch with the previous one by about 20-30% (`out = 0.7*cur + 0.3*prev` inside the mask only).
5. Check the frame alignment: the audio-driven mouth and the source frame must be the same index (an off-by-one pairs the wrong mouth with the wrong frame).

## How to test
1. Re-run the 6 s close-up test: `lipsync ~/Desktop/lip-test/clip.mp4 ~/Desktop/lip-test/song_part.wav`.
2. Step through frames at 0.25x. There should be one set of lips and one set of teeth, and the mouth edge should not shimmer.
3. Then run the check from the repo: `node zahra-live/lips-check.cjs <output.mp4>` (Gemini reports what is wrong at the lips).

Keep `lipsync "<video>" "<audio>"` working as it does now. Keep the original `_LIPSYNC.mp4` naming. Test ONE clip first.
