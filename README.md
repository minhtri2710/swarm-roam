# Swarm

A Pi Roam plugin: a team of subagents works on one goal. You approve the plan first, each member that edits files gets
its own git worktree and branch, and a verifier checks the work. A board beside the conversation shows it all.

It is a port of the Pi CLI extension [pi-swarm](https://github.com/minhtri2710/pi-swarm). The members are Pi Roam's own
subagents.

## Use it

1. Ask the session's agent for a swarm: "Plan a swarm that ports the parser and its docs."
2. It makes the plan and opens the board. Read it, press **Edit plan** to change the goal, briefs or members, then
   **Approve and start**. No member starts before that. The plan also comes as a card in the conversation and in your
   Inbox, with the same button. The card approves only the plan it shows: once that changed or was stopped, it says so
   and leaves **Open the board**. **Not now** closes the card only; the plan keeps waiting on the board. **Decline** in
   the Inbox's own menu does the same. While an answer is being written, the card moves and **Not now** may need another
   tap: right after a move it takes none that may have been meant for **Approve and start**.
3. Watch the board. Each member is a bee, coloured by what it does now: gold works, brown dozes, orange waits for your
   approval, red failed, gray is stopped. The coordinator wears a crown. Click a bee or its name to open its conversation.
   - **Board**: the tasks with their last check, blocked ones first and the done ones folded, the merged result, and the
     posts, newest first.
   - **Members**: who they are, and their briefs.
   - **Graph**: who posted to whom.
   - **Changes**, once there are any: what waits for you first, with its count on the tab, then the others in their order.
     A change opens to its stages, answers and failed output. See [Changes and their workflow](#changes-and-their-workflow).
     A change that waits for your approval, one that waits for your word after two failed commits, and a proposed workflow
     each come as a card in the conversation and in your Inbox too. It says only which of these it is, and **Open the
     board** leads to this tab. Nothing on the card decides.

   **Stop members** stops them and takes the approval back. Members not started yet wait until you approve again. A stop
   that a restart of Pi cut off is carried out once Pi runs again. Whoever may decide on the board may stop a swarm, also
   without the right to write to the session's agent: stopping is a right of its own.
4. At the end the agent names the branch with the result, `swarm/<id>/integration`. Merging it into yours is up to you.

## Let swarms start by themselves

Each plan waits for you at first. To change that, turn on **Start swarms without approval** in Pi's Settings, under
Swarm. Members then start as soon as an agent has planned them, which uses your models without asking.

- Only a person can change the setting.
- After **Stop members**, or once you edited a plan, that swarm waits for your approval again. While one of a session's
  swarms waits for you, its new ones wait too.
- Turning it on also covers a plan that already waits, once the agent plans that swarm again, unless that plan was
  changed or stopped before.
- Merging into your branch stays up to you, and tool calls that need your approval still ask.

## Models by level

A plan can give a member a level, `easy`, `medium` or `hard`, instead of a model: "put the writers on easy and the
verifier on hard". The levels are those of Beowulf's Utils plugin. The model is looked up when the member starts, so a
level you change later counts for members that start after that; those that run keep theirs. A model named in the plan
goes before the level. Without Utils, when it doesn't answer, or when the level has no model the session may use, the
member runs on the session's model, and the agent is told so.

## Changes and their workflow

For work that is pushed or released step by step, ask the agent to propose a workflow: named stages, each either a
checklist or commands that must exit 0. Nothing goes through it before a person accepts it, who needs the right to edit
Swarm's settings: a workflow holds for the whole Pi. A change keeps the version it began with.

- A swarm has at most five open changes. Each goes on by itself, so one that is stuck holds up only those that wait for
  it. Its folder can be another repository than the session's.
- The stages go in their order, each for the newest commit. A new commit begins at the first again, and an approval
  counts only for the commit, the repository, the push address and the commands it showed.
- A stage is for the maker, a judge, the coordinator or anyone. The judge is a verifier of the plan who submitted no
  commit of the change, nor the same commit in another one. Agents can neither approve a stage nor accept a workflow.
- After two failed commits in a row a person has to say go on, or drop the change; then two more are allowed. They count
  for the whole swarm, in whatever change they were, also a dropped one, until a commit passed every stage that asks for
  a new commit after a fail. Another change may still try a commit of its own meanwhile, once. Until the person's word
  no agent can drop the change, and no other change takes a commit built on the failed one. No other change takes a
  failed commit itself without that word. A rewritten commit is another one to git, so
  that way round stays open.
- Commands run in a repository made for that one stage, each with the stage's time limit. It lies outside yours, in
  `swarm-stages-<user id>` under the temporary folder of the machine: Node and npm look for packages in every folder
  above. No stage runs unless that folder is a real one that only you can use. macOS clears old files out of the
  temporary folder now and then. Should it take some from a stage that runs, the stage fails or misses packages: run it
  again, after your approval where it needs one. It has the commit with its
  history, a copy of the `node_modules` in the change's folder, and as `origin` the address a push goes to. The hooks, settings, other branches and
  replaced objects of your repository are not in it.
- Installed packages belong to no commit. If commands ran on the same commit with other packages than before, the change
  says so, also when you approve a later stage. A stage that needs your approval gets no `node_modules`: its commands
  install what they need themselves, from the lockfile. If there is a `node_modules` in any folder above, such a stage
  doesn't run and names it; another stage runs, and its result says that packages from there may have been used. Packages behind a link that leads out of `node_modules` are not
  compared.
- Of your own git settings a stage gets a copy, taken before the push address is compared with the one you approved, and
  only of those for signing in, reaching the remote and your name (`credential`, `url`, `http`, `ssh`, `user` and the
  like). Changing yours while a command runs changes nothing. If they
  changed since your approval, nothing runs: the change names the settings by their keys, and you approve again. Beside an approval the board names those that can redirect git or run a program, and counts the others. The copy
  lies in the stage's repository, readable only by you, and goes with it. Of a killed worker or server Swarm clears it
  within seconds, or once it starts again; a folder it can't prove to be its own, or can't
  delete at a second try, stays. The **Changes** tab then shows its path and why: it may hold a password, so delete it once nothing uses it. **Hide**, for one on a machine that can't be reached, only takes that line off the board; it comes back if the folder stays for another reason. For a stage on another machine than this Pi's that is not
  tested: its folder may stay there, and what runs in it may go on. A sign-in that only the repository's own settings name is not in it: a push that fails
  then says so. Set it in your global settings.
- Files are there exactly as the commit holds them, so line endings set by `eol=crlf` are not applied. A commit with files
  that need a git filter, as Git LFS does, runs no commands and says so. Folders of submodules are empty, which the result
  says.
- Names of workflows, stages and changes are one line without invisible characters, such as a zero-width space or
  the variation selector in some emoji, and with single, usual spaces only between words. Two names can still look the
  same: letters that look alike, or one letter written in two ways, are not told apart.
- On the board an agent's commands and items have a line down their left side, however they wrap; Swarm's own rules have
  none. A tab or more than three spaces in a command are shown as a mark, such as *[160 spaces]*. What runs is unchanged.
- An address that can't be shown as what it is, for example with a `?` before the `@` or with a line break, is refused.
  The same address with another sign-in needs a new commit and a new approval.
- This is no sandbox. An agent runs as you and can write any file, the stage's copy too, and another plugin's code in the
  session can report a result or a checklist under a member's name, or alter what Swarm stored on a stage's folder, so
  that it is deleted while the stage runs. Neither can approve a stage.
- Programs are found through your `PATH`, packages also through `NODE_PATH`, `~/.node_modules` and the global ones, and
  `ssh` reads your `~/.ssh/config`. Whoever can write there as you, an agent's `bash` included, or puts a `node_modules`
  above a stage's folder after Swarm looked for one, can change what an approved stage runs or send its push elsewhere,
  and the question whether it arrived is fooled the same way.
- An approval compares your git settings, not the content of files they name: a script behind `core.sshCommand`, a
  credential helper, the file of `http.sslCAInfo`. Who changes such a file can send an approved push elsewhere too.
- What a command leaves running in the background ends with it. Only a process that left the command's group on purpose
  (`setsid`, or a job under `set -m`) can live on, and may lose the stage's folder while it runs.
- When the agent's worker is killed, its command ends too. A stage whose commands began and gave no result says that it
  may have run, and only your approval lets it run again: Swarm never repeats a push by itself. That holds in another change too,
  whatever its folder, sign-in, workflow or stage's name: for a push of the same commit to the same address, and for the
  same commands or stage in the same repository. Commands that don't say `push`, as a release script, may have pushed
  too, so they hold each later push of that commit from the same repository. An address counts as the same with or without
  `.git` or a slash at its end and in its `ssh` or `https` form. The question names each such run: its change, stage, commands and
  time. Your answer is on those runs, and later plain pushes of the commit don't ask about them again; the change whose own
  run was lost still does, and so does a stage whose commands do more than push, unless your answer was on the same commands.
  That a push arrived settles only commands that are nothing but that push. Only a person drops such a change.
- What is kept of a command and its output, in stages and in checks, has secrets of well-known shapes blanked (tokens,
  keys, passwords in addresses). Others get through, and everyone who may read the swarm sees them. The agent's own
  conversation shows the output as its `bash` tool gives it.
- A stage can name the branch it pushes to. Once its commands exit 0, Swarm asks every push address of `origin` for that
  branch, and the stage passes only if each has the commit, at the tip or below it. Otherwise it says that it may have run,
  and where the commit is, is not, or couldn't be asked: an address has 20 seconds to answer. Once all have it, you can let the stage pass without running it
  again. For a stage without a branch, as one that publishes a package, Swarm doesn't check that anything arrived.
- Git runs no hooks in a stage. What a hook checked before a push has to be a stage of its own.
- Heavy ones run one at a time on this Pi: through the Heavy lane plugin where the agent has its tool, otherwise by Swarm,
  which knows only its own heavy commands. A command in the lane also gets the number of workers that the lane says fits
  the machine, in the variables of Vitest, Cargo and Go too, unless it changes folders itself (`cd sub && npm test`): the
  lane then sets only `LANE_WORKERS`. A stage not marked heavy goes there too when the lane holds its command back from `bash`; only what a
  repository's `.pi/lane.json` names isn't found there, so mark such a stage heavy.
- What you approved is what Swarm runs. But a checklist is the agent's word, and an agent with `bash` can push without the plugin: only credentials it doesn't
  have, or a rule of the git host, stop that.
- **Stop members** also takes back your approvals of stages that have not run, and so does the approval of a changed
  plan. Passed checks of the same commit stay.
- No stage goes on while the plan isn't approved, and the swarm isn't finished while a change is open.

## The rules

- A plan needs a verifier. Changing the plan asks for your approval again, unless swarms may start by themselves.
- A check runs its commands itself, in a clean checkout of the commit. A pass needs commands that exit 0.
- After two failed commits on a task, the agent is told to change course.
- A task split into parts is done only when the parts are done and a check of the merged whole passed. If the whole
  fails, the faulty parts go back once; the next failure goes to you.
- The swarm is finished only when every task is done and the merged commit passed a check of its own: a task that passes
  there does not pass the whole.
- Branches are merged in a worktree of their own, all or none. Your checkout and branches are never touched.
- Cleanup keeps the worktree of a member that still works, every worktree with uncommitted or ignored files (besides
  `node_modules`), with changes git was told not to look at, and every unmerged branch, and says why.

## Limits

- Worktrees start from the last commit: uncommitted changes are not in them. They live in `.pi/worktrees/` of the main
  checkout, which git ignores.
- A check runs its commands with the checking agent's own `bash` tool, ten minutes each. Without `bash` (switched off, or
  not among a subagent's tools), or when a plugin blocks the command, the check is refused and nothing is recorded. A stage of a change can set another limit.
- Where the Heavy lane plugin holds a command of a check back from `bash`, as a whole test suite, the check runs it in the
  lane. It waits for its turn there, which doesn't count towards the ten minutes. Swarm keeps no list of such commands: it
  tries `bash` and goes by the lane's refusal, so the agent's conversation shows that refused call first. What a
  repository's `.pi/lane.json` names isn't found in a command that changes folders itself. An agent without
  the lane's tool can't run them, and then nothing is recorded. Without that plugin, with an older version of it, or
  where a person turned the command off in the project, `bash` runs it as before.
- A plugin that judges `bash` commands sees `cd '<checkout>' || exit` on the line before the check's command.
- "The verifier edits nothing" and "only the verifier judges" are instructions, not locks. So is that an agent doesn't
  finish a swarm you stopped to start another by itself.
- At most 16 members and 200 tasks. The board keeps the last 200 posts, and the graph counts those.
- A post wakes nobody. Starts, checks, merges and the finish are posted by the plugin itself; members add notes, for
  those they name with @.
- A member that waits for you to allow a tool call shows as working: Pi Roam does not tell the board about it.
- On the board you can change or remove members; to add one or choose a model, ask the agent.
- Pi shows a request also to people who were asked and can't open the session any more. So a plan's card holds only which
  plan it is; the goal and the members on it come from the swarm, for who may read that. Cards from before hide
  them from others only while this version runs: they stay in Pi's data until the session is removed, and with the plugin
  off or an older version back Pi sends them again to everyone who was asked. Cards raised by this version stay clean.
- After going back to a version whose card still kept the goal in Pi's request, open cards can't be answered there and no
  new one comes: the plan is approved on the board. Back in this version the cards work again.
- The card of a change or a workflow closes once that is decided or replaced, or the swarm is finished or removed; that
  of a change also once the swarm is stopped. The session's worker closes it, so a card can stay until the session runs again, or while its agents can't
  read the swarm. **Decline** in the Inbox's own menu closes the card only, and no other comes for the same wait. One
  that no person closed, as when its 30 days ended, the session was archived or an agent took it back, comes again once the
  session starts or ends a run, at most once each time.
- After going back to a version without these cards, an open one stays in the Inbox, where it can't be answered or
  declined; you decide on the board. Back in this version the card works again.

## Different from pi-swarm

- No terminal panes or worker processes of its own: Pi Roam has subagents, their conversations and their models.
- Messages between members go through the subagent tools; a post on the board is only a record.
- No blue bee for a paused quota, and no search or filter of the posts.
- No forced cleanup and no `review` status: a task waits for its check instead.

## Develop

```sh
npm install --ignore-scripts
mkdir -p node_modules/@earendil-works
ln -sfn "$(npm root -g)/@earendil-works/pi-roam" node_modules/@earendil-works/pi-roam
npm run check
npm test
```

`LANE_ROAM=<checkout of lane-roam> npm test` runs `test/lane.test.ts` beside that plugin; unset, it runs where there is none.
