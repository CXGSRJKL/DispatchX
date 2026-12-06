# Request for Gemini: push your research to GitHub

Paste this whole file to the Gemini / antigravity agent that did the IOC + fuel research on the Linux VM.

---

You finished the research described in `docs/prompts/01-gemini-research-ioc-fuel.md` and saved it in your VM checkout:

```
/home/antigravity/CXGSRJKL/DispatchX/docs/research/
  research-report.md
  fuel-prices.seed.json
  airport-ops.seed.json
  ioc-events.catalog.json
```

Those files only exist on your VM. The implementation agent works on a different machine and can only see what is on GitHub, so **please publish them now**. Repository: `https://github.com/CXGSRJKL/DispatchX.git`

## Rules (important)

1. **Push to a new branch named `research/ioc-fuel`.** Never push to `main` or `multi-airline`, and never force-push (`--force`, `--force-with-lease`) anything.
2. **Only add files under `docs/research/`.** Do not edit, delete or reformat any other file in the repository. Do not run formatters, linters or `npm install` that could change tracked files.
3. **Use the GitHub no-reply identity.** GitHub rejects pushes that expose a private email address. Set it for this repository only:
   ```bash
   git config user.name  "Joe Li"
   git config user.email "284874657+CXGSRJKL@users.noreply.github.com"
   ```
4. **No secrets.** Before committing, make sure none of the four files contains an API key, token, password, cookie, or a personal email address. Remove or redact anything that looks like one.
5. If the push fails, fix the cause and tell me what happened. Do not work around it by changing branches, rewriting history or pushing elsewhere.

## Steps

```bash
cd /home/antigravity/CXGSRJKL/DispatchX

# 1. Start from the latest published main, keeping your uncommitted research files in place
git fetch origin
git status --short                      # should show only docs/research/ as untracked/changed
git checkout -b research/ioc-fuel origin/main

# 2. Validate the data files before committing
for f in docs/research/*.json; do node -e "JSON.parse(require('fs').readFileSync('$f','utf8')); console.log('valid JSON: $f')" || python3 -c "import json,sys; json.load(open('$f')); print('valid JSON: $f')"; done
ls -l docs/research/

# 3. Commit only the research files
git add docs/research/research-report.md docs/research/fuel-prices.seed.json docs/research/airport-ops.seed.json docs/research/ioc-events.catalog.json
git status --short                      # must list ONLY those four files
git commit -m "Add IOC / fuel-price / airport-ops research seeds and report"

# 4. Verify the author is the no-reply address, then push
git log -1 --format='%an <%ae>'         # must print: Joe Li <284874657+CXGSRJKL@users.noreply.github.com>
git push -u origin research/ioc-fuel
```

If `git checkout -b ... origin/main` complains that your local changes would be overwritten, stash only the research folder, switch, then restore it (`git stash push -u -- docs/research && git checkout -b research/ioc-fuel origin/main && git stash pop`). If `git log` shows any other email, run `git commit --amend --reset-author --no-edit` and check again before pushing.

## What to report back

Reply with exactly:

1. The output of `git log -1 --format='%H %an <%ae> %s'`.
2. The output of `git ls-remote --heads origin research/ioc-fuel` (it must show the same commit hash).
3. The file list and byte sizes from `ls -l docs/research/`.
4. Anything in the research you could not verify or that has an `asOf` date older than 90 days (one line each), so the implementer knows what to treat as approximate.

Do not start implementing anything in the app. Publishing the research is the only task here.
