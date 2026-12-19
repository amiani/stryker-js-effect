---
title: An in-place run left the mutated sources instrumented, because the backup was written from the instrumented content
date: 2026-12-17
category: runtime-errors
module: stryker-js
problem_type: runtime_error
component: sandbox
severity: high
applies_when:
  - "Running with `inPlace: true`"
  - "Writing a `ProjectFile` somewhere a later step reads as the original"
symptoms:
  - "After `Resetting your original files from .stryker-tmp/backup-…`, the mutated sources still hold `stryMutAct_…` switches"
  - "A second in-place run instruments the instrumented code, and tests fail with `Maximum call stack size exceeded`"
root_cause: logic_error
resolution_type: code_fix
tags: [in-place, sandbox, backup, project-files]
---

# An in-place run left the mutated sources instrumented, because the backup was written from the instrumented content

## Problem

With `inPlace: true`, Stryker overwrites the project's own files, then restores
them from a backup when the run ends. The restore ran and logged success, but
every mutated file still held the instrumented code afterwards.

## Cause

The backup and the sandbox copy shared one writer, which took its text from
`ProjectFiles.read`. That prefers `file.content`, and by the time the sandbox is
prepared `content` is the instrumented code. This is right for a sandbox copy and
wrong for a backup: the backup held the same instrumented code that was about to
overwrite the file, so restoring it changed nothing.

## Fix

The writer takes how to fill the target as an argument. A sandbox copy writes the
current content. A backup copies the file on disk before the overwrite. It copies
the file rather than reading and writing its text, because `readFileString` drops
a UTF-8 byte order mark and a written file loses its mode.

Every backup is taken before any file is overwritten. A project can reach one file
through two paths, for example through a linked directory, and backing up the second
path after the first was overwritten would store instrumented code again.

`tests/in-place-restore.integration.test.ts` runs the built CLI in place. One of
the project's own tests copies the tree during the run, so the test sees the
instrumented file, its backup and the restored file.

## Rule

A backup is a copy of the bytes on disk, never a write of the in-memory project, and
all of it is taken before the first overwrite.
`content` is whatever the run last decided the file should say.
