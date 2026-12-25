# Automation: keep awake, conditions, chained steps

**Why:** the owner should not have to watch the server.

## Keep awake
- Setting `keep_awake`: `off` (default) / `players` / `running`. Holds the PC's idle sleep, never the display.
- `players` lets go 10 minutes after the last player leaves. When the player count can't be read, it stays awake.
- Only servers that run on this PC count. Windows only; elsewhere the setting does nothing.

## Conditional tasks
- New schedule `when` with `when_kind`: `empty`, `lag`, `log`, `crash`.
- `empty` / `lag` must hold for `when_minutes`. They fire once, then wait until the condition has cleared.
- `when_gap_minutes` is the shortest time between two runs, for every kind (default 30).
- Unknown readings (no ping, no add-on) never count as "met".
- Local servers only.

## Chained steps
- `Task.then` is a list of up to 8 further steps on the same server. Existing tasks have none and behave as before.
- A step that fails ends the chain and raises an alert that names the step.
- After a stop step the chain waits until the process is gone; after a start or restart, until the server is ready (5 minutes at most).

## Approaches considered
- A separate "workflow" type next to tasks: a second list, a second editor, a migration. Rejected.
- Extending `Task` (chosen): old files load unchanged and every caller keeps working.
