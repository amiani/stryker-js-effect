---
title: An in-place run reported its instrumented code as the source, because the reporter reread the file mid-run
date: 2026-12-21
category: runtime-errors
module: stryker-js
problem_type: runtime_error
component: mutation-reporting
severity: medium
applies_when:
  - "Running with `inPlace: true`"
  - "Reading a project file as the original after the sandbox is prepared"
symptoms:
  - "The JSON or HTML report's `files[...].source` starts with `var stryNS_…`"
  - "Mutant locations in the report point at the wrong text"
root_cause: logic_error
resolution_type: code_fix
tags: [in-place, reporting, project-files]
---

# An in-place run reported its instrumented code as the source, because the reporter reread the file mid-run

## Problem

After [the backup fix](in-place-run-left-its-sources-instrumented.md), an in-place run restored every file, but its
report still showed the instrumented code as each mutated file's source. A copied run reported the original.

## Cause

`ProjectFiles.readAllOriginal` read each file from disk. The report is assembled before the restore finalizer runs,
and in place the file on disk is the instrumented code until then. A copied run only got the original because its
instrumented copy lives elsewhere.

## Fix

Instrumentation keeps the text it parsed as each mutated file's `originalContent`, and `readAllOriginal` returns
that text before falling back to the disk. Mutant locations index exactly that text, so the report and its locations
always agree, in place or not.

`tests/in-place-restore.integration.test.ts` reads the report of a real in-place run and expects the parsed source.

## Rule

A step that needs the original reads the text captured when the run parsed it, never the file on disk mid-run.
