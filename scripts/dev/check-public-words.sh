#!/usr/bin/env bash
# Public-words check in verifying mode, run on this checkout's root.
#
#   scripts/dev/check-public-words.sh [TOOL]
#
# TOOL: the public_words_baseline.py path (default: the pipeline tools folder under $HOME).
# The word list and skip list come from the git-ignored workspace config file. A job worktree
# has none, so its hit set differed from the main checkout's. When this checkout has no config
# file, the script copies the one from the main checkout and removes the copy on exit. An
# existing file here is never touched. No config anywhere: exit 2, never a vacuous pass.
# Exit: 0 no new hit, 1 a new hit (the checker names it), 2 no config file.
set -euo pipefail

tool="${1:-$HOME/.claude/tools/public_words_baseline.py}"
root="$(git rev-parse --show-toplevel)"
main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
tools_dir="$(dirname "$tool")"
# The config file name is the pipeline's own constant, not a literal here.
config="$(python3 -I -c 'import sys; sys.path.insert(0, sys.argv[1]); from pipeline.configuration.flags import PROJECT_FILE; print(PROJECT_FILE)' "$tools_dir")"

# An environment override would replace the config's word list: drop it.
unset PIPELINE_PUBLIC_FORBIDDEN_WORDS

if [ ! -f "$root/$config" ]; then
  if [ ! -f "$main/$config" ]; then
    echo "check-public-words: no $config in $root or in the main checkout $main; the word list is missing" >&2
    exit 2
  fi
  cp "$main/$config" "$root/$config"
  trap 'rm -f "$root/$config"' EXIT
fi

python3 -I "$tool" --check --dir "$root"
