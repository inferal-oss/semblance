# Job runner console

The console of a machine that runs builds and tests for a team and their agents. An operator keeps it
open all day.

- CPU and memory now, against what the machine has, and how CPU went over the last hour.
- Is the machine's data live, and how many jobs are waiting.
- The jobs: name, owner, state, started, duration, CPU, memory. There can be hundreds: they can be
  put in order, narrowed by state and by owner, and one can be chosen.
- The chosen job beside the list, without leaving it: its details as names and values, its command,
  its output, and its result as JSON.
- When the jobs ran relative to one another over the last hour.
- Stopping a job asks first. Afterwards one is told, and the job shows as stopped.
- Starting a job: its command, how many CPUs (1 to 16), a memory limit from a few choices, whether to
  wait for capacity. It cannot be started while the command is empty.
- When a filter leaves nothing, the page says so and how to get out of it.
- Light or dark, as the operator likes.
