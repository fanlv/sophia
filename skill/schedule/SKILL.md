---
name: sophia-schedule
description: Use when the user asks to schedule a Prompt or saved Graph Workflow in Sophia, manage an existing Sophia backend timer, or review its execution history.
metadata:
  requires:
    bins: ["sophia-cli"]
  cliHelp: "sophia-cli schedule --help"
---

# Sophia timers

Use `sophia-cli schedule` against the user's connected Sophia backend. Plans run on that backend when clients are closed. Inspect CLI help for flags and preserve the complete error if a command fails.

## Resolve the request

- Confirm an ambiguous time, time zone, Prompt, workflow, or Agent before creating or changing the plan. Interpret relative dates in the timer's time zone. Use `sophia-cli agent list` and `sophia-cli workflow list` to resolve names to IDs when needed.
- Use `--once YYYY-MM-DDTHH:MM` for a single execution and `--cron 'minute hour day month weekday'` for repetition. The backend provides its local time zone by default. Use `--timezone Area/City` when the user specifies a zone.
- A Prompt uses `--prompt` and `--agent`. Sophia resolves the environment, working directory, AI Provider, and model from the Agent when saving. `--workdir` selects a directory within that Agent's binding. Use `--ai-provider` or `--model` to override the provider or model. `--timeout` is optional and takes minutes. Use `schedule update <timer-id> --agent <agent-id>` to apply an Agent's defaults to an existing Prompt timer.
- A saved Graph Workflow uses `--workflow`. The first Prompt that opens a session supplies the workflow's Agent and environment. Sophia uses the workflow's working directory if configured, or that Agent's directory. Nodes that select an Agent must use the run's environment. Each run refreshes the default AI Provider, model, and reasoning level for those nodes. Workflows without a node Agent use their saved timer binding or the backend's main Agent.
- A repeating timer may use `--end-date YYYY-MM-DD` (inclusive in its time zone) or `--max-runs N`. If both are set, the first limit ends the plan. `--max-concurrent` sets the parallel run limit.
- Creation defaults to enabled when the account has execution permission. Use `--disabled` to save a paused timer.
- When the timer should send a notification, use **sophia-notify** to choose the send command for the Prompt or a workflow Shell node. Use APNs by default and WeChat when requested.

## Commands

```sh
sophia-cli schedule create --name 'Weekly changes' --once '<future-date>T09:00' --timezone Asia/Shanghai --agent '<agent-id>' --prompt 'Summarize this week’s changes'
sophia-cli schedule create --name 'Daily report' --cron '0 18 * * *' --timezone Asia/Shanghai --max-runs 7 --workflow '<workflow-id>'
sophia-cli schedule list --json
sophia-cli schedule get '<timer-id>'
sophia-cli schedule update '<timer-id>' --end-date '<future-date>'
sophia-cli schedule disable '<timer-id>'
sophia-cli schedule enable '<timer-id>' --expected-approval '<approvalPreview>'
sophia-cli schedule run '<timer-id>' --request-id '<unique-submission-id>'
sophia-cli schedule history --timer '<timer-id>'
sophia-cli schedule sessions --execution '<execution-id>'
sophia-cli schedule delete '<timer-id>'
```

To enable a stopped timer, use `schedule get` to review its effective configuration, workflow version and time plan, then pass the returned `approvalPreview` to `schedule enable`. An enabled timer continues to use the plan and workflow version last saved on that backend. When retrying an uncertain immediate run, reuse the same request ID. An accepted manual run consumes an execution opportunity. Poll `schedule history` for its Job and outcome. Pass the returned `nextCursor` as `--cursor` to read further records.

After creating or updating a timer, report its name, ID, state and next automatic trigger when available. Show the time in the timer's time zone. Stop and delete affect future automatic triggers. To stop an existing execution, use its Job from execution history.
