---
"@genmotion/desktop": patch
---

Uses far less memory with several videos open. Each video you opened could leave a background copy of Claude Code running, about 180 MB each, until you quit the app. Now there is at most one, it closes with its video, and none is started for a video whose chat you are continuing or when Codex is your agent. The start screen also holds less graphics memory.
