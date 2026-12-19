---
"@systemfsoftware/stryker-js-vitest-runner": patch
---

The runner's worker starts on a runtime whose `node:module` has no `registerHooks`, such as Bun, when the runner is installed in the project. It used to exit with "Export named 'registerHooks' not found in module 'node:module'" before it ran any test. On such a runtime the worker refuses to start when it would load another vitest than the project's, and names both.
