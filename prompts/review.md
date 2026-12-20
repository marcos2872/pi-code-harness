---
description: Review the current diff for bugs, security issues and missing tests
argument-hint: "[focus]"
---
Review the current git diff. Focus on ${1:-correctness, security, regressions, and missing tests}.

Read the changed files and surrounding callers; report only verified findings ranked by severity with `file_path:line_number`, why it matters, and a concrete fix. Do not modify files unless asked.
