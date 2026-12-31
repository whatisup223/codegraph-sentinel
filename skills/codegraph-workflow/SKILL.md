---
name: codegraph-workflow
description: Use CodeGraph Sentinel to navigate unfamiliar codebases, prevent duplicate logic or regression fixes, calculate impact radius, and save context tokens with progressive disclosure.
---

# CodeGraph Sentinel Workflow

Follow this exact 4-step protocol on every coding, refactoring, or bug-fix task:

## 1. Orient First (Zero Blind Grep)
- Call `cg_prepare_task` with the user's goal (and workspace path if not yet indexed).
- It returns a compact context card: target symbols, reusable helpers, impacted files, and linked tests.
- Open `cg_live_map` when the user wants to visually follow your work in real time.

## 2. Guard Against Duplication & Regressions
- Before writing a new function or helper, call `cg_find_similar` with its intended name, signature, or keywords. Reuse or extend existing logic when similarity is high.
- Before modifying existing logic, call `cg_recent_fixes` on the target file/symbol so you do not revert or repeat an existing fix.

## 3. Slice Precisely (Save Tokens)
- Use `cg_trace_symbol` for callers/callees and `cg_impact_radius` to check blast radius (`exact` vs `inferred` links).
- Use `cg_get_slice` to read only the specific function lines instead of loading entire large files.

## 4. Verify Coverage Before Finishing
- After editing, call `cg_checklist` to confirm no impacted caller, type consumer, or test was left unchecked.
- Re-run scoped tests/typechecks for affected files only before reporting completion.
