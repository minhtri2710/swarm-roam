# Swarm

A Pi Roam plugin: a team of subagents works on one goal. You approve the plan first, each member that edits files gets
its own git worktree and branch, and a verifier checks the work. A board beside the conversation shows it all.

It is a port of the Pi CLI extension [pi-swarm](https://github.com/minhtri2710/pi-swarm). The members are Pi Roam's own
subagents.

## Use it

1. Ask the session's agent for a swarm: "Plan a swarm that ports the parser and its docs."
2. It makes the plan and opens the board. Read it, press **Edit plan** to change the goal, briefs or members, then
   **Approve and start**. No member starts before that.
3. Watch the board: members, tasks with their last check, the merged result, notes. **Open** shows a member's own
   conversation. **Stop members** stops them and takes the approval back.
4. At the end the agent names the branch with the result, `swarm/<id>/integration`. Merging it into yours is up to you.

## The rules

- A plan needs a verifier. Changing the plan asks for your approval again.
- A check runs its commands itself, in a clean checkout of the commit. A pass needs commands that exit 0.
- After two failed commits on a task, the agent is told to change course.
- A task split into parts is done only when the parts are done and a check of the merged whole passed. If the whole
  fails, the faulty parts go back once; the next failure goes to you.
- The swarm is finished only when every task is done and the merged commit passed.
- Branches are merged in a worktree of their own, all or none. Your checkout and branches are never touched.
- Cleanup keeps every worktree with uncommitted or ignored files (besides `node_modules`) and every unmerged branch, and
  says why.

## Limits

- Worktrees start from the last commit: uncommitted changes are not in them. They live in `.pi/worktrees/` of the main
  checkout, which git ignores.
- A check runs its commands with the checking agent's own `bash` tool, ten minutes each. Without `bash` (switched off, or
  not among a subagent's tools), or when a plugin blocks the command, the check is refused and nothing is recorded.
- A plugin that judges `bash` commands sees `cd '<checkout>' || exit` on the line before the check's command.
- "The verifier edits nothing" and "only the verifier judges" are instructions, not locks.
- At most 16 members and 200 tasks. The board keeps the last 200 notes.
- On the board you can change or remove members; to add one or choose a model, ask the agent.

## Different from pi-swarm

- No terminal panes, bee sprites, mention diagram or worker processes of its own: Pi Roam has subagents, their
  conversations and their models.
- Messages between members go through the subagent tools; the board only holds notes.
- No forced cleanup and no `review` status: a task waits for its check instead.

## Develop

```sh
npm install --ignore-scripts
ln -sfn "$(npm root -g)/@earendil-works/pi-roam" node_modules/@earendil-works/pi-roam
npm run check
npm test
```
