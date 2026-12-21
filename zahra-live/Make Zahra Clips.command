#!/bin/bash
# Double-click me. Makes every missing answer clip from the .mp4 files in zahra-live/sources/
cd ~/gk-automation && git pull -q
caffeinate -i node zahra-live/make-all.cjs
echo; echo "Done. You can close this window."; read -n 1
