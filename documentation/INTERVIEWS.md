# Interviews and final selection

The interview is optional. Without it, awards come straight from the published written results.

## Steps (organisation administrator)

1. Publish the written results and **approve the shortlist** (Results → Shortlist). Only approved candidates
   are interviewed.
2. Add panel members: Users → add a user with the role "Examination committee / evaluator" for this
   examination. Organisation administrators may also sit on panels.
3. **Interviews → Setup and panels:** criteria with maximum marks (1 to 10 criteria), and the weights of the
   written test and the interview (they must add up to 100). Create one or more panels with a room or meeting
   link and their members.
4. **Schedule:** choose when the first interview starts and how many minutes each candidate gets. Candidates are
   spread across the panels in class and rank order, in consecutive slots. Print an evaluation sheet per panel if
   paper marking is wanted. Mark absentees.
5. Panel members open **Interviews → My candidates** and mark each candidate on every criterion, with a
   recommendation and remarks. Each member sees only their own marks and can correct them until the selection is
   approved.
6. **Combined result:** interview % = average of the members' totals ÷ maximum; combined = written % × written
   weight + interview % × interview weight; ranked per class (ties: higher written %, else shared). Candidates
   with missing marks are counted; absentees and withheld or cancelled results are not ranked.
7. **Final selection:** choose the source (interview or published written results), the level (whole
   organisation or each district, per class) and the awards by rank range: First, Second, Third, Merit, Special
   recognition. Students who share a rank share the award. Propose, check, then approve.

Students see their interview time and venue, and their approved awards, under My results. Certificates
(Phase 10) are issued from approved selections.

## After updating to v0.9.0

Run `upgradeAllFiles()` once: it adds the new sheets and columns and the new permissions (INTERVIEW.MANAGE,
INTERVIEW.EVALUATE, SELECTION.MANAGE). Existing permission rows are never changed.
