#!/bin/bash
# Double-click me: ONE control for the whole Zahra live.
# Opens OBS if needed, updates the code, offers to press Start Streaming, then starts Zahra
# (her clips, the YouTube chat, automatic answers). Control + C stops her and asks about the stream.
cd ~/gk-automation || { echo "Folder ~/gk-automation not found"; read -r; exit 1; }
git pull -q
pgrep -x OBS >/dev/null || open -a OBS
# caffeinate keeps the Mac awake while she runs (a live left on overnight must not sleep)
caffeinate -dims node zahra-live/start.cjs
echo; echo "Finished. You can close this window."; read -r -t 5
