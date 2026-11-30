# Git guide for the backend developer (clone, branch, pull, merge, push)

Spec rules to follow: use the **company's private repo** (no personal repos), `main` is protected (no direct pushes),
work on **feature branches**, every change goes through a **Pull Request with a reviewer who is not you**, write
meaningful commit messages, keep `README`, `.env.example` and `CHANGELOG` current, **never commit secrets**.

## 0. One-time setup (per computer)
```bash
git config --global user.name  "Sankeerth S"
git config --global user.email "your-github-email@example.com"
git config --global pull.rebase false        # `git pull` = fetch + merge (simplest to reason about)
git config --global init.defaultBranch main
# Authenticate to GitHub: either SSH (recommended)...
ssh-keygen -t ed25519 -C "your-github-email@example.com"     # press Enter through the prompts
cat ~/.ssh/id_ed25519.pub                                    # GitHub > Settings > SSH keys > New key > paste
ssh -T git@github.com                                        # should greet you by username
# ...or HTTPS with a Personal Access Token (use the token as the password when asked).
```

## 1. Clone (once)
```bash
git clone git@github.com:<company-org>/<repo-name>.git       # URL from the repo's green "Code" button
cd <repo-name>
git branch -a                                                # see main, develop, remote branches
git checkout develop                                         # integration branch (ask your lead if it is named differently)
ls                                                           # look at the layout BEFORE adding files
```
Put this project in the backend folder the team agreed on (usually `backend/`). Copy the contents of `vidhwan-backend/`
there. Do **not** copy `.env`, `.venv/` or `__pycache__/` (the included `.gitignore` already excludes them).

## 2. Create your branch (every task)
```bash
git checkout develop
git pull origin develop                                      # start from the latest team code
git checkout -b feature/backend-foundation                   # naming: feature/<area>-<short-name>, fix/<bug>
```
Suggested branch per module so reviews stay small: `feature/backend-core`, `feature/backend-auth`,
`feature/backend-tenancy`, `feature/backend-packs`, `feature/backend-assessments`, `feature/backend-ai-gateway`.

## 3. Work, then commit small and often
```bash
git status                                                   # what changed?
git diff                                                     # review your own change
git add app/core app/modules/auth tests/test_auth.py         # add specific paths (avoid blind `git add .`)
git commit -m "feat(auth): add login with rotating refresh tokens"
```
Message format `type(scope): what and why`. Types: `feat`, `fix`, `test`, `docs`, `refactor`, `chore`.
Good: `fix(plans): never exceed daily minutes when budget is below one activity`. Bad: `update`, `final`, `asdf`.

**Before every commit check no secret is staged:** `git diff --cached | grep -iE "secret|password|api_key|token"`
and confirm `git status` does not list `.env`.

## 4. Push your branch
```bash
git push -u origin feature/backend-foundation                # first push sets upstream
git push                                                     # later pushes
```
Then on GitHub: **Compare & pull request** -> base `develop` (not `main`) -> describe what/why/how tested ->
request a reviewer (not yourself) -> link the contract section you implemented.

## 5. Stay in sync with teammates (pull / merge)
Do this at least daily, and always before opening a PR:
```bash
git fetch origin                                             # download, change nothing
git checkout feature/backend-foundation
git merge origin/develop                                     # bring the team's latest into your branch
# (equivalent shortcut when you are on develop: git pull origin develop)
```
Run `pytest` after merging. If it passes, `git push`.

### If you get a merge conflict
Git stops and lists files. Open each one, find the markers, keep the right code, delete the markers:
```
  <<<<<<< HEAD            (your version)
  =======
  >>>>>>> origin/develop  (their version)
```
```bash
git status                                                   # shows "both modified" files
# edit files, remove <<<<<<< ======= >>>>>>> lines, then:
git add <fixed-file>
git commit                                                   # completes the merge (keep the default message)
# changed your mind?  git merge --abort   (returns to the state before the merge)
```
Conflicts in `*.sql` migrations: **never edit an applied migration**. Add a new numbered file (`002_...sql`).

## 6. After your PR is approved
Merge on GitHub (squash or merge as the team prefers), then locally:
```bash
git checkout develop
git pull origin develop
git branch -d feature/backend-foundation                     # delete the local branch
```

## 7. Fixing mistakes
| Situation | Command |
|---|---|
| Edited a file, want to throw the change away | `git restore <file>` |
| Staged a file by mistake | `git restore --staged <file>` |
| Wrong commit message on your LAST commit (not pushed) | `git commit --amend -m "better message"` |
| Committed to the wrong branch (not pushed) | `git branch feature/x` then `git reset --hard HEAD~1` on the wrong one, then `git checkout feature/x` |
| Need to switch branch with unfinished work | `git stash` ... `git checkout other` ... `git checkout back && git stash pop` |
| See history | `git log --oneline --graph --decorate -15` |
| Who changed this line? | `git blame <file>` |
| Undo a commit already pushed | `git revert <commit-sha>` (creates a new commit; never rewrite shared history) |

### If you accidentally committed a secret (.env, API key, password)
1. **Rotate the secret immediately** (generate a new key/password; assume the old one is public).
2. Tell your lead (the spec asks you to report accidental exposure immediately).
3. Remove it from the repo with the lead's help. Deleting the file in a new commit does **not** remove it from history.

## 8. Rules of thumb
- Never `git push --force` on `develop`/`main` or on a branch other people use.
- One PR = one topic. Under ~400 changed lines is easy to review.
- Do not commit generated folders (`.venv`, `__pycache__`, `.pytest_cache`).
- Pull before you start work, pull before you push, run tests before you PR.
- Check with your mentor that AI-assisted code is allowed to be pushed (the spec restricts approved tools).

## 9. Your first-day command sequence
```bash
git clone <repo-url> && cd <repo-name>
git checkout develop && git pull origin develop
git checkout -b feature/backend-foundation
mkdir -p backend && cp -r /path/to/vidhwan-backend/. backend/ && rm -rf backend/.venv backend/__pycache__
cd backend && pytest                                         # confirm it works in the repo
cd .. && git add backend && git status                       # confirm no .env is listed
git commit -m "feat(backend): add core, auth, tenancy, packs, learning and AI gateway modules"
git push -u origin feature/backend-foundation                # then open the PR into develop
```
