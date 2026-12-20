---
name: code-review
description: Review a diff or set of changed files for correctness, security, regressions and missing tests. Use when the user asks for a code review or before committing nontrivial changes.
---

# Code review

Review the changed code, not the author's summary.

1. Start from the actual diff: `git status --short`, `git diff`, and `git diff --cached`.
2. Read the surrounding code for each changed file using `read`. Check callers with `grep`/`find`.
3. Look for, in this order:
   - correctness bugs and unhandled edge cases;
   - security issues (injection, secrets, path traversal, unsafe permissions);
   - regressions in existing callers or contracts;
   - missing or wrong tests.
4. Do not report style nits unless the user asked for them; do not invent issues you did not verify in the code.
5. If the user asked you to fix, apply focused `edit` changes and run the relevant tests. Otherwise report findings ranked most severe first with `file_path:line_number`, why it matters, and a concrete suggestion.

End with a short summary: what you checked and what still needs verification.
