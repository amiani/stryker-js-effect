---
title: The vitest runner's worker could not start on Bun, because its entry imported a `node:module` export Bun lacks
date: 2026-12-17
category: runtime-errors
module: stryker-js-vitest-runner
problem_type: runtime_error
component: test-runner
severity: high
applies_when:
  - "Running the vitest runner on Bun, or on Node.js before 22.15"
  - "Importing a recent `node:` builtin export in a worker entry"
symptoms:
  - "`SyntaxError: Export named 'registerHooks' not found in module 'node:module'`"
  - "`worker exited before it accepted the RPC connection`"
root_cause: missing_runtime_api
resolution_type: code_fix
tags: [vitest-runner, bun, registerHooks, module-resolution]
---

# The vitest runner's worker could not start on Bun, because its entry imported a `node:module` export Bun lacks

## Problem

On Bun every vitest runner worker exited before it accepted the RPC connection.
Node.js before 22.15 failed the same way.

## Cause

`src/main.ts` had `import { registerHooks } from 'node:module'`. Bun has no
`module.registerHooks` ([oven-sh/bun#27369](https://github.com/oven-sh/bun/issues/27369)),
and a named import of a missing export is a link error: it fails before the
module's first statement, so no guard inside the module can catch it.

The hook itself is only needed by a runner installed outside the project
([the runner could not find vitest](vitest-runner-installed-outside-the-project-could-not-find-vitest.md)).
A runner in the project's `node_modules` normally resolves the project's vitest without it.

## Fix

The entry imports the `node:module` namespace, where a missing export is
`undefined`, and registers the hook only when it exists. Without the hook the worker
would silently run whichever vitest sits beside the runner, so it first compares that
with the vitest the sandbox resolves, and refuses to start when they differ.

`tests/runtime-without-module-hooks.integration.test.ts` starts the built worker
with a preload that serves ES imports a `node:module` without the export. Deleting
the property from the module object instead would leave the export name linkable, and
the test would pass with the named import that breaks Bun.

## Rule

A builtin export that a supported runtime may lack is read from the module's
namespace, never imported by name.
