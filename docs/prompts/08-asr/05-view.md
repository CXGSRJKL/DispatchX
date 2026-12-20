# ASR task 05 - Render the safety-report panel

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
`ui/asr-view.js` (one new file)

## Spec (do not edit)
`docs/prompts/08-asr/specs/05-view.spec.mjs`; fixtures it uses: `docs/prompts/08-asr/specs/fixtures.mjs`. Run: `node --test docs/prompts/08-asr/specs/05-view.spec.mjs`

## What to build
Export `renderAsrPanel(entry)` returning an HTML string: for each VALID WARNING event, either a form (textarea `data-asr-narrative`, button `data-asr-file="legId|eventId"`, a note that filing earns 1 point) or, once filed, a line marked `data-asr-filed` with `FILED`, `-N PT` and the narrative. Empty string when there are no such events. **Escape every dynamic string**; copy the `esc` helper from `ui/fdm-view.js`. About 30 lines.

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
