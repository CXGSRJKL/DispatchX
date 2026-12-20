# ASR task 01 - Safety-report narrative validation

## Setup (do this first)

Several different models run this same task at the same time on the same repository, so never work in the main checkout.
Create your own throwaway worktree with a random name and work only inside it:

```
# bash
ID=bench-$RANDOM$RANDOM; git worktree add -b "$ID" "../dispatchx-$ID" HEAD; cd "../dispatchx-$ID"
# PowerShell
$id = "bench-$(Get-Random)"; git worktree add -b $id "../dispatchx-$id" HEAD; cd "../dispatchx-$id"
```

(Run it from the main checkout so `HEAD` is the branch the benchmark runner prepared.) Do not commit, push or touch any other
worktree or branch; the person running the benchmark deletes your worktree afterwards.

## Create
`engine/asr-narrative.js` (one new file)

## Spec (do not edit)
`docs/prompts/08-asr/specs/01-narrative.spec.mjs`; fixtures it uses: `docs/prompts/08-asr/specs/fixtures.mjs`. Run: `node --test docs/prompts/08-asr/specs/01-narrative.spec.mjs`

## What to build
A pilot who files a safety report writes a short narrative. Export `ASR_NARRATIVE_MIN` (20), `ASR_NARRATIVE_MAX` (600) and `validateNarrative(text)`, which cleans the text (control characters -> space, whitespace runs -> one space, trim) and returns `{ ok: true, text }` or `{ ok: false, reason }` with reason `NARRATIVE_TOO_SHORT` or `NARRATIVE_TOO_LONG`. About 15 lines.

## Rules

- DispatchX is plain Node.js ES modules, no build step, no dependencies, no TypeScript. 2-space indent, single quotes,
  semicolons. Read-only access to anything outside the one file you create.
- Create **only** the file named under "Create". Do not edit the spec, the fixtures, or any existing file.
- The spec is the contract. Read it in full, then write the smallest clear implementation. No extra exports, no
  console output, no network, no `Date.now()` or `Math.random()` (time comes in as an argument).
- The function must be pure: never modify its arguments (return new objects).
- Run the spec until every test passes: `node --test <spec path>`. Then run `npm test`; nothing that passed before may fail.
  (The spec files are outside `tests/`, so `npm test` does not run them.)
- If a spec test looks wrong or contradictory, still make the others pass and say which one and why in your final message.
  Do not edit it.
- **Last message** must contain exactly: your model name; the worktree path; the created file path; the spec result line
  (`pass N / fail N`); the `npm test` result line; and anything you could not satisfy.
