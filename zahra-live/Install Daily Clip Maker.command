#!/bin/bash
# Double-click ONCE. Every day at 08:15 the Mac makes the Zahra clips that are still missing
# (the free voice quota resets about 08:00 London). Keep the Mac awake and plugged in, lid open.
PL=~/Library/LaunchAgents/com.gklegend.zahraclips.plist
mkdir -p ~/Library/LaunchAgents
cat > "$PL" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.gklegend.zahraclips</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>-lc</string>
<string>cd ~/gk-automation &amp;&amp; git pull -q; caffeinate -i node zahra-live/make-all.cjs</string></array>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>8</integer><key>Minute</key><integer>15</integer></dict>
<key>StandardOutPath</key><string>$HOME/gk-automation/zahra-live/make-all.log</string>
<key>StandardErrorPath</key><string>$HOME/gk-automation/zahra-live/make-all.log</string>
</dict></plist>
PLIST
launchctl unload "$PL" 2>/dev/null; launchctl load "$PL"
echo "Installed. Daily at 08:15. Log: ~/gk-automation/zahra-live/make-all.log"
echo "To switch it off when all clips are made: launchctl unload $PL"
read -n 1
