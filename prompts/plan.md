---
description: Produce a concrete implementation plan without changing files
argument-hint: "[task or area]"
---
Create a step-by-step implementation plan for: ${1:-the current task}.

Stay read-only. Inspect the relevant files and callers, identify the exact files to change, note risks and verification commands, and present a numbered plan with the smallest changes that satisfy the request. Do not edit files until the user approves the plan.
