#!/usr/bin/env bash
# Commits public/scorigami-data and pushes it to the current branch, or does
# nothing if the data is unchanged. Run by .github/workflows/dump-static-data.yml.
set -euo pipefail
cd "$(dirname "$0")/.."

export GIT_AUTHOR_NAME="github-actions[bot]"
export GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

git add public/scorigami-data
if git diff --staged --quiet; then
  echo "No changes to commit."
  exit 0
fi
git commit -m "chore: refresh scorigami static data [skip ci]"

branch=$(git symbolic-ref --short HEAD)
attempts=5
for ((i = 1; ; i++)); do
  if git push origin "HEAD:refs/heads/$branch"; then
    exit 0
  fi
  if ((i == attempts)); then
    echo "Push failed $attempts times." >&2
    exit 1
  fi
  echo "Push failed (attempt $i/$attempts). Rebasing onto the latest $branch and retrying…"
  sleep $((i * ${RETRY_DELAY:-3}))
  # During a rebase "theirs" is the commit being replayed, so this export wins
  # if someone else changed the same data file.
  if git fetch origin "$branch"; then
    git rebase -X theirs FETCH_HEAD
  fi
done
