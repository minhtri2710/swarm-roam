# Changelog

## [Unreleased]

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
