#!/bin/bash
# Double-click me. Starts Zahra for the live chat: her clips in OBS, reads the YouTube live chat
# every few seconds, answers by itself (--auto) and writes her answer into the chat.
cd ~/gk-automation && git pull -q
node zahra-live/zahra.cjs --clips --chat --auto
