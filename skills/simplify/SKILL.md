---
name: simplify
description: Review changed code for reuse, simplification, efficiency and altitude cleanups without changing behavior. Use to simplify a diff or after implementing a feature.
---

# Simplify

Focus on the current diff.

1. Read the changed files and their surrounding code.
2. Look for duplicated logic that can reuse an existing helper, unnecessary abstractions or indirection, dead code, over-broad error handling, and avoidable work in loops or hot paths.
3. Prefer deleting code over adding layers. Keep behavior and public contracts unchanged unless the user asked otherwise.
4. Apply only well-understood, low-risk edits. Run tests/typecheck afterwards and report what changed.
5. List anything you noticed but intentionally did not change.

Do not rewrite unrelated code and do not add features.
