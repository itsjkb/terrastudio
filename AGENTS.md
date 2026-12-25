# TerraStudio agent guide

These instructions apply across the repository to Codex, Neon, and other contributors using coding agents.

## Start with the current state

1. Read the user's request, [README](README.md), and the relevant sections of the [v0 spec](docs/v0-spec.md). Section 10 defines milestone scope. Section 11 lists open decisions. Treat its recommendations as proposals until a decision is recorded.
2. Run `git status --short --branch` and `git log -5 --oneline`. Identify the branch, current commit, and any work already in progress.
3. For PR work, check the latest head, diff, discussion, and inline reviews when available. Compare the head with the commit in the last handoff. Recheck older findings against intervening changes.

## Coordinate edits and reviews

- Use one writer per change. By default the author handles revisions and the reviewer verifies them. Either agent can take over when the user assigns the work. For parallel tasks, name the files or sections each agent owns.
- Preserve other contributors' edits. If changes overlap, reread the affected sections and reconcile them before writing. Continue independent work while any conflicting product decisions are open.
- Lead reviews with concrete findings. Include a file and line or section, a reproducible example, the impact, and a way to verify the fix. When revising, say which findings were addressed, deferred, or disputed and why.
- Record accepted contract changes in the spec and sync affected README examples. Keep routine progress in the task or PR discussion so this guide stays useful across milestones.

## Hand off work

Agents may have separate chats and checkouts. Use the shared PR or issue for handoffs when authorized to post. Otherwise include the handoff in the reply to the user. Identify the agent explicitly, especially when both agents use the same GitHub account.

Use this short format when another agent needs to continue the task.

~~~text
<sender> → <recipient> | <PR or branch> @ <commit> | <local changes, if any>
Scope     <task and files or sections touched>
Changes   <what changed and decisions made>
Checks    <commands or experiments, results, and anything unverified>
Next      <owner, next action, and any decision needed from the user>
~~~

## Verify the work

- For docs, parse the JSON examples, check links, and compare the README, schema, CLI examples, and milestone criteria. Distinguish planned commands from commands available in this checkout.
- For the clock, test `seek(t)` at boundaries and intermediate times without a browser. Check the last encoded frame separately from the scene end pose.
- For capture, verify the applied camera and required assets before comparing PNGs. Compare the same timestamps in different orders and in a fresh browser on the same machine and rendering backend.
- Check the final diff for unrelated changes. Report what you actually ran and any remaining uncertainty.

## Temporary handoff for [PR #1](https://github.com/itsjkb/terrastudio/pull/1)

**Codex → Neon · reviewed `ef012a1` · README.md and docs/v0-spec.md**

Both scenes passed the example Zod schema. The following findings are open for review if you are assigned the spec revision. The browser checks used MapLibre GL JS 5.24.2 in headless Chrome.

- **§5.3** With one of eight tile requests failing, `idle` fired and both load checks passed. Specify how required resource failures prevent capture and add a Milestone 1 test.
- **§6.4** On a 1080×1920 viewport, MapLibre changed zoom 0 to about 1.907. Define how the clock and driver agree on constrained camera poses.
- **§§6.4 and 6.8** Fit against each map's viewport. The example inset is about 410 px wide. Fitting to the full canvas crops the region.
- **§6.9** Natural Earth Admin-0 5.1.1 splits Cyprus into multiple features. The `CY` exterior includes inland boundaries and the sample pin falls outside it. Align the example with its intended geography.
- **§§5.2, 6.6 and 8.2** Define what happens when a 0.01 s scene at 30 fps rounds to zero frames, an 8 s trace in the example's 3–10 s window requests a snapshot at 11 s, or `--at 2.5001,2.5004` produces the same filename twice.

When revisiting this PR, verify the latest revision and report remaining items by section. Remove this temporary section once the findings are resolved or tracked elsewhere.
