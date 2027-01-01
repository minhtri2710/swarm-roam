# Changelog

## [Unreleased]

- Fixed: a check or a stage with a whole test suite or build was refused where the Heavy lane plugin holds those back from
  `bash`, and recorded nothing. It goes through the lane now. Other commands run with `bash`, as before.
- Fixed: a stage's commands in the lane got its `LANE_WORKERS` alone. Vitest, Cargo and Go get their own variables too,
  unless the command changes folders itself.
- Fixed: a stage that was stopped while it waited in the lane could be noted as not begun and then begin.
- Fixed: a plan's card showed the goal and the members' names also to people who could no longer open the session, as after
  it was made Private. The card takes them from the swarm now, for who may read that; the Inbox's list and what is made
  from it say only that a swarm was planned. Cards from before hide them too, while this version runs.
- Fixed: a plan's card showed a long goal whole, which on a phone put **Approve and start** far down. It shows four lines
  now, and **Show all** opens the rest.
- New: a change that waits for your approval or, after two failed commits, for your word, and a proposed workflow also come
  as a card in the conversation and the Inbox, in English and Vietnamese. It says only what kind of thing waits, and
  **Open the board** leads to the tab **Changes**. It decides nothing, and closes once that is decided or replaced, or the
  swarm is finished or removed; that of a change also once the swarm is stopped.
- What you changed in **Edit plan** stays when the plugin is updated or you leave the board, until you save or cancel it. A
  reload of the page still drops it.
- A tap for **Approve and start** that comes late, after an answer moved the plan's card up, no longer closes the card
  through **Not now**. For a second after another button was at that place **Not now** takes no press there. In a card that an
  answer keeps moving for more than 2 seconds that is 0.4 seconds, as before, so **Not now** may need another tap then.
- A press on the plan's card about a second after it shows works also when another request, such as the card before it in
  the Inbox, was just closed. The card's short pause began again each time.
- In the tab **Changes**, a double press on **Drop** or **Accept** at the end of the page no longer decides the next one too.
  For 0.8 seconds after a row there goes away or loses its buttons, no button in the tab takes a press of the pointer.
- New: changes that go through a workflow. An agent proposes the stages, a person who may edit Swarm's settings accepts
  them, and each change then goes from a commit to its last stage in that order: checklists, commands in a clean checkout,
  a judge who submitted none of it, and your approval of the exact commit where a stage asks for one. A new commit begins
  again. Agents have three more tools for it: `workflow`, `change` and `stage`.
- The board has a tab **Changes** once there are any. It shows what waits for you first, and beside each button exactly
  what it is about: commit, repository, push addresses, commands, and each run that began and gave no result. A press
  that began within 0.8 seconds after that changed or moved does nothing, and the board says so. A proposed workflow
  shows every line it adds or takes away.
- The board, its card and its settings also speak Vietnamese.
- Commands marked heavy run one at a time on this Pi: through the Lane plugin where the agent has its tool, otherwise by
  Swarm itself.
- A swarm with open changes can't be finished.
- Changes and workflows are stored beside the swarm, whose own stored state stays as it was: a version without them still
  opens it, and they are there again after you come back.
- A plan that waits for you also comes as a card in the conversation and the Inbox, with **Approve and start**, **Not
  now** and **Open the board**. It approves only the plan it shows, and closes once that is approved or replaced.
- After the plan's card moved sideways, as by dragging the divider beside the chat, its buttons take no press for 0.8
  seconds: one meant for **Open the board** approved the plan.
- The board shows the tasks that are not done without a press: blocked, then in progress, then open. The done ones are
  folded below them. The newest post comes first.
- Once a plan is approved, the board's head is lower: two lines of the goal, then who works now ("3 of 8 working") with
  **Stop members** and **Edit plan**, in one row where the board is wide enough. Only the chosen tab has a line under it.
- **Stop members** is also there while a changed plan waits for approval and members still work.
- **Edit plan** has fields as wide as the page, and says above **Save plan** why a save was refused.
- The keyboard goes on where it was: into the plan's form, back to **Edit plan**, and to the state after an approval.
- A double press on **Approve and start** no longer stops the swarm, nor one on **Stop members** approves it: each button
  has a place of its own, and for 0.8 seconds after the buttons changed they take no press. **Stop members** works
  however often the agent changes the plan. In **Edit plan**, a double press on **Remove** no longer removes the next
  member too, or changes a checkbox that slid under it.
- What the keyboard moves to on the board is no longer hidden under its fixed head.
- On a touch screen the board's buttons are at least 44 pixels high.
- New: a member of a plan can have a level (easy, medium, hard) instead of a model. Its model comes from the Utils
  plugin's levels when it starts; without one it runs on the session's model, as before.
- Going back to an older version: once that meets one swarm saved by this one, it refuses all swarms, new ones too.
  Nothing is lost: install this version again and they work.
- A start is refused when the plan changed after it was read, also when you approved the new plan meanwhile. It had run
  the old briefs under the new approval.
- The server itself checks **Start swarms without approval**, and that no other swarm waits, before a plan is approved
  without a person. It had relied on the session's worker for that.
- **Stop members** stops the swarm's members and nobody else, whatever the caller names, also when the page is closed
  meanwhile or the coordinator can't be told. A finished swarm can't be stopped.
- A check of an older commit no longer proves a task with parts when a newer one was merged while it ran.
- Closing the page while an approval is on its way no longer decides anything: it is taken back, and the button stays,
  only when the coordinator could not be told.
- Approving or saving a plan that changed meanwhile says so in full: "The plan changed since you opened it."
- A finished swarm stays as it is: a late check, task, merge or start no longer changes it.
- Cleanup of a finished swarm also removes the worktree of a start that was cut off right after making it. Git had kept
  it locked. A worktree the swarm did not make itself stays.
- The coordinator hears again of a task's second failed commit after its parts were taken from it.
- A check whose command you refuse after a long wait is no longer recorded as a failed commit.
- **Edit plan** keeps what you typed when the agent changes the plan meanwhile; saving then tells you so.
- The graph's arrows point the right way with more than ten members too.
- An approval given again after it was taken back reaches the coordinator.
- An approval that a restart of Pi cut off before the coordinator was told reaches it once Pi runs again,
  and only once: pressing **Approve** again tells it nothing new.
- A stop that a restart of Pi cut off is carried out once Pi runs again: the members stop and the coordinator is told,
  once. They had worked on.
- An approval stays once members started on it, so that **Stop members** is there for them.
- A check of one task at the merged commit no longer passes the whole: only a check without a task does, and the board says
  so. A task that fails there still fails it. A commit that had passed before this version stays passed.
- Approving needs the right to write to the session's agent, and a swarm can only be approved or stopped in the session it
  lives in.
- **Stop members** also holds back members that a start still under way had not spawned yet: they wait until you approve
  again. Telling the agent to go on is not enough for those.
- A start that can't make one member's worktree removes those it had made for the others.
- Cleanup keeps the worktree of a member that still works, and names it.
- Cleanup works where git is set to show signatures in its log.
- Cleanup keeps a worktree with untracked files also where git is set not to show them. It had deleted them.
- Cleanup keeps a worktree with changes git was told not to look at (assume-unchanged, skip-worktree).
- A worktree git refuses to remove, as one with a submodule, is named with git's reason, and a later cleanup still finds it.
- A stop that a restart of Pi cut off is carried out also when the plan was changed since; only a later approval ends it.
- After you approve a plan, the chat says what was approved, as "Approved: Check the docs (2 members).", not the orders for
  the agent.

## [0.3.0]

- New setting, off at first: **Start swarms without approval**. An agent's plan is then approved as it is made, and the
  board says so. Only a person can change the setting, and a swarm a person stopped still waits for one.
- A check's command may be 2,000 characters long, up from 500.

## [0.2.0]

- The board has pi-swarm's bees: one per member, coloured by what it does now, and a crowned coordinator.
- Three tabs: Board (tasks, merged result and posts), Members, and Graph (who posted to whom).
- Notes are now posts, with a number and the members they name with @. Starts, checks, merges and the finish are posted
  by themselves.
- Clicking a bee or its name opens the member's conversation; this replaces the Open button.
- Swarms stored by 0.1.0 load as before: their notes get numbers and recipients.

## [0.1.0]

- First version: a plan people approve or edit, a git worktree and branch per member, tasks with checks, and a board.
- Checks run their commands with the calling agent's own `bash` tool, so its switches and gates hold for them.
