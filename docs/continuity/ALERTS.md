# Booking alerts: how they run, limits and options

## Why they were unreliable

The server checks for due alerts every 5 minutes **only while it is awake**.
The free Render server sleeps after about 15 idle minutes. A GitHub Actions
schedule was meant to wake it every 10 minutes, but GitHub may delay or drop
scheduled runs. Measured 24 Nov to 25 Dec 2026: 71 runs, about 2 a day, against
90 configured. Each run also reported success when the server was unreachable.

## What the code does now (after it is merged and deployed)

- A check that fails answers 503, and the workflow run fails.
- Nothing is sent twice: each alert's key is saved in the database.
- An alert that could not be saved is tried again at the next check.
- A push that fails for a passing reason is tried 3 times. If all fail, the
  alert is still in the bell but **is not pushed again**.
- A booking whose reminder never ran is reported once ("Missed reminder") at
  the next check that day.
- A missed 08:30 booking list is sent at the next check that day.
- If `HEARTBEAT_URL` is set, it is called after each good check.
- Checks are at least 4 minutes apart.

Limits: a day with no check at all is noticed only by an outside monitor. The
08:30 money and stock message is not caught up after 12:00. Two copies of the
server overlapping during a deploy could, rarely, both send.

## Options (none has been switched on)

Prices and limits come from search summaries; confirm them before choosing.

| Option | Cost | Runs | Notes |
| --- | --- | --- | --- |
| GitHub schedule (now) | free | unreliable | Keep only as a spare |
| cron-job.org calls `/cron/tick` every 10 min, 07:00-22:00 | free | usually on time, no guarantee | Also keeps Render awake. Short request timeout: a sleeping server may need a retry |
| UptimeRobot, every 5 min | free | round the clock | Commercial-use terms have changed recently; read them |
| healthchecks.io as the monitor (`HEARTBEAT_URL`) | free tier | alarms when checks stop | Pair with any scheduler |
| Render Starter server (never sleeps) | about US$7/month | the internal 5-minute timer is enough | Simplest; add the free monitor |
| Render Cron Job | from US$1/month | scheduled by the host | Needs a command that calls the address |
| Cloudflare Workers cron | free tier | reliable in general | A second platform to maintain |

Recommended: Render Starter plus healthchecks.io. Free choice: cron-job.org
plus healthchecks.io.

## Check this first: Airtable call allowance

Each check reads the database. Frequent checks mean roughly 150-350 calls a
day, **5,000 to 10,000 a month**, before normal use of the app. A Free Airtable
plan is reported to allow 1,000 a month. Confirm your plan and this month's
usage before turning on any frequent scheduler.
