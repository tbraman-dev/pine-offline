# pine-offline

**Let Claude Code (or any MCP client) check, run and look at your Pine Script v6 on your own
computer, with no chart app and no account. Many agents can build and test separate scripts at the
same time.**

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![Node 24+](https://img.shields.io/badge/node-24%2B-blue.svg)](package.json)
[![MCP server](https://img.shields.io/badge/MCP-server-8A2BE2.svg)](https://modelcontextprotocol.io)

`pine-offline` is a compile checker, a test runner and a chart painter for Pine Script v6. It works
as a command line tool and as a [Model Context Protocol](https://modelcontextprotocol.io) server. An
AI coding assistant can write a script, find the line with the error, run the script on your bars,
read each plot and label as data, look at the chart picture, and fix what is wrong. You do not paste
errors and screenshots back and forth.

It is for **developing indicators and strategies**. It places no trades. It is a fast first test, not
the final one: do the last check on the real platform. Not affiliated with TradingView.

## Quick start

You need [Node](https://nodejs.org) 24 or newer. For pictures: Chrome, Edge or Chromium.

```
git clone https://github.com/tbraman-dev/pine-offline
cd pine-offline
npm ci --ignore-scripts
node pine.mjs run examples/day_levels.pine
```

Add it to Claude Code (use the full path of your folder):

```
claude mcp add --scope user pine -- node /full/path/pine-offline/pine.mjs mcp
```

The first run makes a symbol `DEMO` with made-up bars, so you can try all of it with no data.

![pine-offline demo](docs/demo.gif)

_The answers and charts in the demo are real output on the made-up `DEMO` bars, shortened to fit._

## Why we made it

We build Pine indicators with AI assistants. An assistant makes many small edits, and each edit needs
the same three things: does it compile, what did it calculate, what did it draw.

- **By hand**, you are the one who copies the code, reads the error and makes the screenshot.
- **Driving the desktop app through its debug port** means that a program clicks around in your live
  account for each small edit. There is one app, so assistants wait for each other. And
  [TradingView's terms](https://www.tradingview.com/policies/) (section 12) restrict automated access
  that is not through its official interfaces. Read them yourself before you use such a tool.
- **[TradingView's own MCP server](https://www.tradingview.com/mcp/docs)** is the official way and it
  uses the real compiler. It has a daily limit: 10 to 500 calls, by plan (December 2026). A busy
  assistant can use that up on one script.

So we moved the small edits off the platform. `pine-offline` does not open TradingView, does not
connect to it and does not use your account. Edit and test here as often as you want, with as many
assistants as your computer can carry. Then do one last check on the real platform.

## What can I ask it?

- _"Check this script and fix the errors."_
- _"Add a volume-weighted band to my indicator, run it on ES 5 minutes, and check that the last value
  is what the math says."_
- _"Run it on ES and NQ, 1, 5 and 15 minutes, and tell me which runs have warnings."_
- _"Show me the chart as it was on Tuesday at 10:55."_
- _"I changed the session logic. What is different from the run before?"_
- _"List the trades of this strategy and find the three worst."_
- _"Import this CSV as NQ and draw my levels on it."_

## Many agents at the same time

One agent can build an indicator while a second one tests a strategy and a third one fixes a bug.
They do not wait for one chart window, and they do not overwrite each other.

- **Own process, own folder.** Each run is its own process. Its results go to
  `runs/<agent name>/<script>`, and a folder is never used twice.
- **One queue for the whole computer.** Start as many runs as you want. Up to 8 work at the same time
  (fewer on a computer with fewer than 16 threads), and only when there is free memory. The others
  wait for their turn. `pine_ps` shows who is busy.
- **Many charts in one call.** `--sym ES,NQ --tf 1,5,15` makes six runs together.
- **Tested.** `npm test` starts 20 runs with pictures together. Each must get its own folder and the
  same numbers as a run alone. They took 12 to 20 seconds in all on our Windows PC (December 2026,
  a small script).

Give each agent its own name (`--as`, or `as` in `pine_run`) and its own script file.

## How it works

```text
+------------------------------------------------------+
|  AI assistant (any MCP client), or you in a terminal |
+------------------------------------------------------+
             |  MCP, or the command line
             v
+------------------------------------------------------+
|  pine-offline                                        |
|  compile check, run queue, chart painter             |
+------------------------------------------------------+
             |  one process for each run, no network
             v
+------------------------------------------------------+
|  PineTS (the Pine runtime)                           |
+------------------------------------------------------+
             |  reads
             v
+------------------------------------------------------+
|  Your bars, from a CSV file on your disk             |
+------------------------------------------------------+
```

The compile check, the queue, the bar store and the painter are ours. The Pine runtime is
[PineTS](https://github.com/LuxAlgo/PineTS) by LuxAlgo. Without it this project would not exist.

## What you get

- **A compile check in less than a second.** Names, arguments, types, scopes and indents, with line
  and column. It reads the script itself and asks no server.
- **The results as data.** The last value of each plot, and each label, line, box, polyline and table
  cell as text. Closed trades and alerts too. An assistant can compare a level with the math.
- **A chart picture.** Candles, plots, fills, drawings, tables, orders and panes, as a PNG and as a
  page that you can zoom and scroll.
- **Volume profile and TPO scripts.** `npm test` calculates each row, letter, POC and value area
  again from the 1-minute bars and compares them.
- **The past, with no look ahead.** `--end "2026-01-28 10:55"` stops the data at that bar.
- **A diff between two runs.** Which plots changed, on how many bars, from which bar, and which
  drawings are new or gone.
- **Warnings for things that work here but not there.** For example: an array that gets new values
  after it was put into an object. That runs here, but we saw a function on the real platform return
  the object without them.
- **Plain words when something is missing.** A request with no data, an empty table, a plot with no
  value: the result says so. It does not call itself good.

![Volume profile and TPO letters, drawn by a Pine script](docs/profiles.png)

_[tests/profile.pine](tests/profile.pine) on the made-up `DEMO` bars._

## Tools

| MCP tool       | Command                 | Gives                                                       |
| -------------- | ----------------------- | ----------------------------------------------------------- |
| `pine_check`   | `check <script>`        | Compile errors and warnings, with line and column           |
| `pine_run`     | `run <script>`          | Status, warnings, last plot values, tables, trades, folder  |
| `pine_show`    | `show <run> labels`     | Exact drawings, plots, trades or alerts of a run            |
| `pine_picture` | `chart.png` in the run  | The chart as a picture                                      |
| `pine_diff`    | `diff <run A> <run B>`  | What changed between two runs                               |
| `pine_symbols` | `symbols`               | Symbols with bars, first and last bar                       |
| `pine_import`  | `import <csv> --sym ES` | Adds your own bars                                          |
| `pine_ps`      | `ps`                    | Busy and waiting runs                                       |

`node pine.mjs` shows all options. `--json` gives one JSON object. Both ways run the same code, so the
answers are the same. The work loop for assistants is in [AGENTS.md](AGENTS.md).

### A typical session

| Step       | Tool                                         | What the assistant learns              |
| ---------- | -------------------------------------------- | -------------------------------------- |
| 1. Check   | `pine_check(file)`                           | Line 4: undeclared identifier `lenn`   |
| 2. Run     | `pine_run(file, sym="DEMO", tf="5")`         | It ran, 3 plots, last values, warnings |
| 3. Read    | `pine_show(folder, "labels")`                | The text and price of each label       |
| 4. Look    | `pine_picture(folder)`                       | The chart as you would see it          |
| 5. Compare | `pine_run(...)`, then `pine_diff(old, new)`  | What the last edit really changed      |

## Your own bars

There is no market data in this project. Bring a CSV file with the columns time, open, high, low,
close, volume:

```
node pine.mjs import es.csv --sym ES --ticker CME_MINI:ES1! \
  --tz America/Chicago --session 1700-1600 \
  --tick 0.25 --point 50 --type futures
```

One-minute bars are best: all higher timeframes are made from them. Check that you have the right to
use the data the way you want.

## How it compares

December 2026, from each project's own documentation. They move fast, so check them yourself.

|                       | pine-offline            | [TradingView MCP server](https://www.tradingview.com/mcp/docs) | [PineTS](https://github.com/LuxAlgo/PineTS) | [PyneCore](https://github.com/PyneSys/pynecore) | [PineForge backtest MCP](https://github.com/pineforge-4pass/pineforge-codegen-mcp) |
| --------------------- | ----------------------- | -------------------------------------- | -------------------------- | ------------------------------------ | -------------------------- |
| Where a script runs   | your computer           | TradingView's servers                  | your computer              | your computer                        | your computer, in Docker   |
| Account or key        | none                    | TradingView login                      | none                       | API key to convert `.pine` files     | none                       |
| Call limits           | none                    | 10 to 500 a day, by plan               | none stated                | daily limit for converting           | none for the local server  |
| Errors with the line  | yes, our own checker    | yes, **the real compiler**             | not stated                 | not stated                           | not stated                 |
| Plot values           | yes                     | yes, latest 1000 bars                  | yes                        | yes, as CSV                          | not stated                 |
| Drawings as data      | yes                     | "only data plots are returned"         | yes                        | not stated                           | not stated                 |
| Chart picture         | yes                     | "nothing is rendered"                  | with a separate library    | not stated                           | not stated                 |
| Strategy tests        | list of trades          | **full report**                        | strategy functions         | list of trades                       | **report and grid search** |
| Bars                  | your CSV file           | TradingView's data                     | yours, or data providers   | yours, or data providers             | your CSV file, or Binance  |
| MCP server            | yes                     | yes                                    | not stated                 | not stated                           | yes                        |
| License               | AGPL-3.0                | service                                | AGPL-3.0 or paid           | Apache-2.0                           | MIT, parts differ          |

In short: for the real compiler and real market data, use TradingView's server. For strategy
statistics, look at PineForge. Use this one for the many small edits before that, and when you need to
see drawings.

## Limits

| Item                          | Here                                                                        |
| ----------------------------- | --------------------------------------------------------------------------- |
| Compile check                 | Pine v6 only. It misses some faults, and it can refuse a good line          |
| Function arguments, no type   | Wrong types that go through them are not found. Write `f(float x) =>`       |
| Imported libraries            | Not available                                                               |
| Seconds bars and ticks        | Not available. One minute is the smallest                                   |
| `request.footprint`           | Gives `na`, with a note                                                     |
| `request.financial` and so on | Data that is not in your files gives `na`, with a warning                   |
| Heikin Ashi, Renko, Kagi ...  | Normal candles only                                                         |
| TradingView's size limits     | Not checked: script too long, too slow. Many plots or requests: a note only |
| Broker emulator               | Orders fill on the bars you have. No tick data, no bar magnifier            |
| History                       | At least 20,000 bars for each chart. Your plan can give you more or less    |
| Holidays                      | Known for CME, CBOT, COMEX and NYMEX futures only                           |
| Other bars, other numbers     | Your data source is not the platform's data source                          |
| Systems                       | Used each day on Windows 11. `npm test` also passes on macOS and Ubuntu       |

A clean result here is not a promise. If your script says one thing here and another thing on the
platform, the platform is right. Please open an issue with a small made-up script that shows it.

## Safety

- A run has no network. The script process can write only into its own run folder, and it cannot start
  other programs (Node's permission model). This is not a full sandbox: it can still read files. Run
  scripts that you trust.
- Nothing is sent anywhere: no telemetry, no update check.
- The install command uses `--ignore-scripts`, so no package runs code during the install. All
  versions are fixed in `package-lock.json`.
- The MCP server talks over stdin and stdout only. It opens no port. For a picture, a hidden Chrome
  starts with an empty profile and blocked network, and closes again.

## Tests

`npm test` runs all of them on made-up bars, in about half a minute on our PC. GitHub runs them on Windows,
macOS and Ubuntu after each push.

- 702 small scripts written for this project, good and bad, each with the lines that must give an
  error.
- Plots, requests, orders and drawings against values that the test calculates again from the bars.
- A volume profile and a TPO profile: each row, each letter, POC and value area.
- 20 runs with pictures at the same time, and a run that is stopped in the middle.
- The MCP server: both forms of the protocol (2026-07-28 and older), each tool, and wrong calls.

## License

[AGPL-3.0](LICENSE), because the Pine runtime has that license. You can use it at work, change it and
share it. If you share it, or let other people use a changed version over a network, you must offer
them your source code under the same license. Your own Pine scripts stay yours.

| Part                                                                                                      | License    |
| --------------------------------------------------------------------------------------------------------- | ---------- |
| [PineTS](https://github.com/LuxAlgo/PineTS) and `@luxalgo/vela-pinets` by LuxAlgo                         | AGPL-3.0   |
| [Vela](https://velacharts.dev) by LuxAlgo                                                                 | Apache-2.0 |
| [Lightweight Charts](https://github.com/tradingview/lightweight-charts) by TradingView (scales and panes) | Apache-2.0 |

See [NOTICE](NOTICE). TradingView and Pine Script are trademarks of TradingView, Inc. This project is
not made, checked or supported by TradingView or LuxAlgo.
