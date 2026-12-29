#!/bin/bash
# Double-click me. Starts Zahra for the live chat with her clips in OBS.
cd ~/gk-automation && git pull -q
node zahra-live/zahra.cjs --clips --chat --auto
