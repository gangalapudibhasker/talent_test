# Examination activity tracking and integrity review

## What the exam page records

Only what a web page can observe about itself:

| Event | Meaning |
|---|---|
| Opened the test / page reloaded | a session began or the page was opened again |
| Opened question, left question | which question was on screen, from when to when |
| Moved | from one question to another, by Next, Previous or the question list |
| Answered, cleared answer, review mark | every choice, change and clear, in order |
| Page hidden / visible again | the student switched to another app or tab, or the screen turned off |
| Window lost focus / focused | another window took the keyboard |
| Left full screen | the student left full-screen mode |
| Window made narrow | possible split screen |
| Copy/paste blocked, right-click blocked | the attempt was blocked and recorded |
| Went offline / back online | the device lost and regained the internet |
| Saw the pause screen, pressed Submit, time up | |

**What it cannot see:** other apps, the rest of the screen, other people in the room, a second device, or
anything outside the browser. "Page hidden" says the exam page was not visible, not what the student did.

## Where it is kept

The Activity file of each examination (separate from the answers): raw batches in `ACTIVITY_EVENTS`, then after
processing `QUESTION_TIMING_LOGS`, `ANSWER_CHANGE_LOGS`, `NAVIGATION_LOGS`, `BROWSER_ACTIVITY_LOGS`,
`NETWORK_ACTIVITY_LOGS`, `QUESTION_ATTEMPT_METRICS` (one row per student per question), `ACTIVITY_SUMMARY`
(one row per attempt), `INTEGRITY_FLAGS` and `INTEGRITY_REVIEWS`.

## Processing

Activity & integrity → choose the sitting → **Process activity**. It works in batches of 25 submitted attempts
and can be pressed again at any time; attempts already processed are skipped. Screen time per question leaves
out time when the page was hidden. A save that reached the server twice is counted once. Times are corrected for
a wrong clock on the student's device.

## Indicators (rule set R1)

Indicators are for the committee to look into. **None of them is a finding of malpractice, and none changes a
result.** Thresholds are in `Config.gs` → `INTEGRITY_RULES`.

| Indicator | Raised when | Level |
|---|---|---|
| Page left often | hidden 5 or more times (15 or more: high) | medium / high |
| Page hidden long | 3 minutes or more in total (10 or more: high) | medium / high |
| Full screen left | 3 or more times | low |
| Copy / right-click | 1 or more blocked attempts | low |
| Possible split screen | window made narrow | low |
| Long inactivity | 10 minutes with no activity while the page was visible | low |
| Fast correct answers | 3 or more correct answers (and at least 20% of the paper) in under 25% of the expected time | medium |
| Several devices | the test opened on 2 or more different browsers/devices | low |
| No activity received | answers submitted but no page activity arrived | medium |
| Same wrong answers | two students of the same school, same paper, with identical wrong answers on 5 or more questions and 25% of the paper (50%: high) | medium / high |
| Answered together | the same final answers given within 20 seconds of each other on 5 or more questions and 40% of the answered ones | medium |

## The individual activity report

Open it from the integrity list, from "Find a student", or from Live control → Students → Activity. It shows:
student details; summary; indicators; time on each question against the expected time; answer changes per
question; how the time was spent; a question-by-question table (first answer, change path, final answer, key,
result, visits, time, expected time, pace); the committee entries; and the full timeline.
Print / save as PDF, or download the question table and the event log as CSV. (Excel downloads come with the
global export module, Phase 13.)

## Committee review

Reviewers (examination committee, district and organisation administrators) add entries: what they observed,
a recommendation (clear, verify further, withhold the result) and, optionally, a PDF or image. Deciders
(district and organisation administrators) may also record a decision (cleared, verify further, result to be
withheld). Entries are never edited; the list is the history. A decision to withhold is carried out by the
results module (Phase 8); one authorised administrator's approval is enough.

## Expected time against actual time

Activity & integrity → Time analysis: per question, the expected time, the median screen time, the median time
of students who answered correctly, actual ÷ expected, % correct and average answer changes. When at least five
students answered correctly, a suggested expected time is shown; tick suggestions and copy them into the question
bank. Mock tests are the best source. Papers already prepared for a sitting keep their frozen times.
