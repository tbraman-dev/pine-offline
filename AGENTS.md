# Guide for AI agents

This tool checks and runs Pine Script v6 on this computer. No TradingView, no browser tab, no lock, no network.
Any number of agents can use it at the same time.

## Two ways in, the same answers

- MCP tools: `pine_check`, `pine_run`, `pine_show`, `pine_picture`, `pine_diff`, `pine_symbols`, `pine_import`, `pine_ps`. The server is `node pine.mjs mcp`.
- Commands in a terminal, as in the loop below. `--json` gives the same object as the MCP tool.

## The loop

1. Write your script in your own file.
2. `node pine.mjs check my.pine --json`: compile errors with line and column. Takes less than a second.
3. `node pine.mjs run my.pine --as <your name> --json`: runs it and draws the chart.
4. Read `status`, `errors`, `warnings`, then `plots_last_bar`, `drawn` and `tables`.
5. Look at the picture in `files.picture`. Read exact drawings with `node pine.mjs show <files.dir> labels --json`.
6. After an edit, run again and compare: `node pine.mjs diff <old folder> <new folder> --json`.

| Exit code | Meaning                                               | Do this                                |
| --------- | ----------------------------------------------------- | -------------------------------------- |
| 0         | It ran                                                | Read the warnings                      |
| 1         | The script has an error, or `diff` found a difference | Fix the line in `errors`               |
| 2         | The command is wrong                                  | Read `errors`, correct the option      |
| 3         | The run was stopped                                   | Use a later `--start`, or run it again |

| `status`        | Meaning                                                              |
| --------------- | -------------------------------------------------------------------- |
| `ok`            | No fault seen                                                        |
| `warnings`      | It ran, but a part got no data or could not be drawn. Read each line |
| `compile_error` | It did not run                                                       |
| `runtime_error` | It stopped on a bar                                                  |
| `not_supported` | It needs something that is not here                                  |

## Work at the same time as others

- Use `--as <your name>` each time. Each run gets a new folder `runs/<name>/<script>`, so nobody overwrites you.
- Start as many runs as you want. A queue starts them when there is memory. `node pine.mjs ps` shows it.
- One command can do many runs: `--sym ES,NQ --tf 1,5,15`.
- Do not edit `lib/` while others work. Delete only your own run folders.

## Make it fast

- `--no-shot` when you need only numbers.
- `--start "2026-01-20"` when the script needs little history.
- `--end "2026-01-28 10:55"` shows the chart at a past time. Nothing after that bar is known to the script.

## Be honest about the result

- Read `notes`. "changed for this runtime" tells what was changed in the copy that ran. Your file stays as it is.
- A chart loads at least 20,000 bars, as on TradingView. A request on a lower timeframe goes back less far than the chart; a note shows the first bar. `--start` with a late date makes a run faster.
- Three errors stop the script here and on TradingView: `str.substring` with a start after the end of the text, a lower timeframe request above the chart timeframe, and an array call on `na`.
- US futures: a holiday session (Labor Day, Thanksgiving and so on) and the next day are one trade day.
- `--bars` and `--right` change what the script sees in `chart.left_visible_bar_time`. A profile that fits its width to the window needs the same window as your real chart.
- The oldest drawings are deleted above `max_labels_count` and so on (50 if not set), as on TradingView. A TPO chart with letters needs 500.
- The bars are the ones in `node pine.mjs symbols`. Another data source gives other numbers.
- A warning "gets new values after it was put into" is about code that runs here but can lose data on TradingView. Fix it, also when the result here looks right.
- A clean check is not a promise. The last test on the real platform is still needed before a release.
