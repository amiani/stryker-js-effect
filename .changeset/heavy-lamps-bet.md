---
"@systemfsoftware/stryker-js": patch
---

An `inPlace` run puts your original files back. The backup was written from the instrumented code, so every in-place run left its mutated sources instrumented and the next run instrumented them again. The backup is now a copy of the file on disk, so the restored file is the original byte for byte.
