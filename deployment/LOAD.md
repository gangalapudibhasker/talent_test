# Live exam capacity: about 500 students at once

This note explains how the exam engine is sized for **about 500 students writing at the same time** on one
personal Google account, what limits that number, and how to check it before a real exam.

## The limits that matter

| Limit | Value | Where it bites |
|---|---|---|
| Simultaneous executions per Google account | 30 | Every `google.script.run` call from every student counts, because the web app runs as the deploying account |
| Script lock | one holder at a time, across the whole app | Anything that waits for the lock queues behind everyone else |
| CacheService value size | 100 KB | Paper packages are split into pieces |
| CacheService lifetime | 6 hours | Packages are re-cached when entry is switched ON; answers fall back to the sheets |
| Sheet cell size | 50,000 characters | Activity batches are split at 40,000 characters |

The 30-execution limit is the one that decides the student count. It is a Google quota for consumer and
Workspace accounts alike (Google Apps Script quotas page, "Simultaneous executions per user").

## How the engine stays under it

**Saves are batched.** The exam page keeps every answer in the browser at once (`localStorage`) and sends all
answers plus recent activity events to the server every 30 seconds (`EXAM_SAVE_INTERVAL_SEC`), and on submit.
Moving between questions does not call the server. Each student's first save is delayed by a random 0–30 s, so
saves are spread evenly rather than arriving together.

- 500 students ÷ 30 s ≈ **17 saves per second**.
- One save does: session and rate-limit check (cache), attempt and control state (cache), answer state (cache),
  one `appendRow` to the answer history only if an answer changed, one `appendRow` to the activity file. No lock,
  no whole-sheet read.
- Expected time per save ≈ 0.4–0.8 s, so ≈ **7–14 executions running at any moment**, about half of the limit.

**Nothing on the live path waits for the script lock.** Each student's attempt row and answer rows are created
in advance ("Prepare"), so writes go straight to rows nobody else uses. History and activity use `appendRow`,
which is atomic. Student sign-in records its success directly on the student's own row, and audit entries are
appended the same way, so the 500 sign-ins when entry opens do not queue either. The lock is used only by
administrator actions.

**Start is spread over the entry window.** Starting costs two calls (start, then the paper). If 500 students
begin over about five minutes, that is ≈ 3–4 calls per second at the start, on top of the saves.

**Submission at the end.** If everyone's time ends together, 500 submissions arrive in roughly one minute
(≈ 8 per second, each about 0.5–1 s). The page retries a failed submit up to five times with random waits; any
attempt still open afterwards is submitted by an administrator with "Submit attempts whose time is over".

**When the limit is hit anyway**, Google refuses the extra call. The exam page treats that like a lost
connection: answers stay in the browser, the status line says "Not saved yet — will try again", and the next
save sends everything. No answer that reached the browser is lost.

## Spreadsheet load

The Exam file receives about one history row per changed answer (roughly 5–10 rows a second for 500 students)
plus the final 500 blocks at submission. The Activity file is a separate spreadsheet and takes about 17 rows a
second. Keeping them apart keeps each file's write rate moderate.

## If you need more than about 500

Use more than one sitting, each with its own entry time (for example by district), so that no more than
about 500 students are writing in the same 30 minutes. A sitting's paper, registrations and controls are
independent, and results across sittings are combined later.

## Checking before a real exam

The numbers above are estimates from the design, not measurements. Before the first real exam:

1. **Rehearsal with real devices.** Run a mock test with as many real phones and computers as can be gathered
   (aim for 50 or more) for ten minutes. Watch Apps Script → Executions for failures and durations.
2. **Read the timings.** If the average save takes longer than about 1 second, raise
   `EXAM_SAVE_INTERVAL_SEC` (for example to 45) before the real exam: fewer saves per second, same safety,
   because the browser keeps every answer.
3. **Phase 14** adds a load-test tool that drives many simulated students against a test deployment and reports
   execution counts and failures.
