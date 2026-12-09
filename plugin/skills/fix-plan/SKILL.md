---
name: fix-plan
description: "Fix plan: both checks as ordered code changes for this project"
argument-hint: "[url]"
disable-model-invocation: true
---

Make a fix plan with the fastsite fix_plan tool for this site: $ARGUMENTS

If no address is given, use this project's live site; if the project does not show its public address, ask me for it in one line.

Detect the stack from this project first. Show me the plan and wait for my go-ahead before you change any file.
