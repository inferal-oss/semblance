"""What a run took: turns, minutes, dollars (Claude) or tokens (Codex), and how much of it was reading.

  python3 bench/agents/cost.py <run directory> ...
"""
import json, os, sys

for d in sys.argv[1:]:
    tools, reads, out = 0, 0, ""
    for line in open(os.path.join(d, "run.jsonl"), errors="ignore"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get("type") == "assistant":
            for b in e["message"]["content"]:
                if b["type"] == "tool_use":
                    tools += 1
                    reads += b["name"] in ("Read", "Grep", "Glob") or (b["name"] == "Bash" and "npm run" not in b["input"].get("command", "") and "semblance" in b["input"].get("command", ""))
        elif e.get("type") == "result":
            out = f"{e.get('subtype')}, {e.get('num_turns')} turns, {e.get('duration_ms', 0) / 60000:.0f} min, ${e.get('total_cost_usd', 0):.2f}"
        elif e.get("type") == "item.completed" and e["item"]["type"] == "command_execution":
            tools += 1
            reads += "node_modules/@semblance-dev" in e["item"]["command"]
        elif e.get("type") == "turn.completed":
            u = e["usage"]
            out = f"{u['input_tokens'] // 1000}k tokens in ({u['cached_input_tokens'] // 1000}k cached), {u['output_tokens'] / 1000:.1f}k out"
    print(f"{os.path.basename(d.rstrip('/'))}: {out or 'not finished'}; {tools} tool calls, {reads} of them reading the package")
