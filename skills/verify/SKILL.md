---
name: verify
description: Verify that a change actually works end-to-end by exercising the affected flow, not only by running tests or typecheck. Use before declaring nontrivial work complete.
---

# Verify

Verification is runtime observation, not assumption.

1. Identify the entry point and the user-visible behavior that changed.
2. Start the app/server if needed and drive the affected flow with real inputs (or the closest available harness: CLI run, test that exercises the path, simulated request).
3. Capture the observed output/status/code and compare it with the expected behavior.
4. Also run the relevant test suite/build/typecheck as supporting evidence, and say plainly if a step could not be exercised.
5. Report the exact command(s) run and what they showed. If verification fails, fix the cause or report the failure honestly.

Do not claim success from a test that does not exercise the changed path.
