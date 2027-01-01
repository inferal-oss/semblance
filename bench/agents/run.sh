#!/bin/sh
# One run: a fresh agent, in a directory of its own, given one brief and nothing else.
#
#   bench/agents/run.sh <claude|codex> <brief> <directory to make> <directory of tarballs> [model]
#
# The project it starts in is template/ with the packages of the tarballs installed. It sees no
# instructions but the project's own: not this repository's AGENTS.md, and not the operator's.
set -eu
{ # read whole before it runs: a run takes minutes, and an edit meanwhile would break it
here=$(cd "$(dirname "$0")" && pwd)
agent=$1 brief=$2 dir=$3 tars=$4 model=${5:-}
mkdir -p "$dir"; cp "$here"/template/* "$dir"/; [ -d "$here/seeds/$brief" ] && cp "$here/seeds/$brief"/* "$dir"/; cp "$here/data/$brief.ttl" "$dir/data.ttl"
# Each agent reads the project's instructions under a name of its own.
if [ -f "$tars/AGENTS.md" ]; then
  if [ "$agent" = claude ]; then cp "$tars/AGENTS.md" "$dir/CLAUDE.md"; else cp "$tars/AGENTS.md" "$dir/AGENTS.md"; fi
fi
cd "$dir"
npm install --no-audit --no-fund --prefer-offline --silent "$tars"/*.tgz
npm install --no-audit --no-fund --prefer-offline --silent --save-dev vite typescript
git init -q; printf 'node_modules\ndist\n' > .gitignore; git add -A; git -c user.name=bench -c user.email=bench@example.org commit -qm start
prompt="$(cat "$here/briefs/_task.md" "$here/briefs/$brief.md")"
if [ "$agent" = claude ]; then
  claude -p "$prompt" ${model:+--model "$model"} --setting-sources project --strict-mcp-config --no-session-persistence \
    --tools Bash,Read,Write,Edit,Glob,Grep --permission-mode acceptEdits \
    --allowedTools 'Read,Write,Edit,Glob,Grep,Bash(npm run build:*),Bash(npm run build),Bash(npx semblance:*),Bash(npx tsc:*),Bash(ls:*),Bash(cat:*),Bash(grep:*),Bash(rg:*),Bash(sed -n:*),Bash(head:*),Bash(tail:*),Bash(wc:*),Bash(find:*),Bash(sort:*),Bash(uniq:*),Bash(cut:*),Bash(awk:*),Bash(git diff:*),Bash(git status:*),Bash(mkdir:*)' \
    --max-budget-usd "${BENCH_BUDGET:-8}" --output-format stream-json --verbose > run.jsonl 2> run.err || echo "agent exited $?" >> run.err
else
  codex exec ${model:+-m "$model"} --sandbox workspace-write --skip-git-repo-check --ephemeral --ignore-user-config --json "$prompt" > run.jsonl 2> run.err < /dev/null || echo "agent exited $?" >> run.err
fi
npm run build > build.log 2>&1 || echo "build failed" >> build.log
exit
}
