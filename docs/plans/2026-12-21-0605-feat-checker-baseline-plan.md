# Compare semantic diagnostics before mutation testing

Keep strict checking by default. In comparison mode, retain per-project diagnostics from the clean source snapshot, isolate each edit and report newly introduced errors including those in importers. Exercise the real checker with pre-existing errors, shifted locations and a failing importer. Cover the solution-to-package-to-solution traversal in the sandbox integration test. Use only public, synthetic fixtures (pack: public-repository, SF-SEC-1).
