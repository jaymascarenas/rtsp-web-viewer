#!/usr/bin/env bash
# Stops go2rtc + the login gateway and removes the login agents.
for LABEL in com.tapo-viewer.go2rtc com.tapo-viewer.gateway; do
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "Stopped $LABEL." || echo "$LABEL not running."
  rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
done
