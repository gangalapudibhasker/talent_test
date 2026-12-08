# Student communication (Phase 12)

The **Communication** screen sends emails to families one at a time and prepares common messages for
WhatsApp groups. Each family receives only its own information.

## Where emails go

- The student's own email if it is valid, otherwise the parent's or guardian's email from the student record.
- Students with no email, or an email that is not valid, are listed when you prepare a batch so the school can
  correct the record.
- A family can be marked "does not agree to receive emails" (Communication → Students). They are skipped.

## Sending emails

1. **Send emails**: choose a template, the examination and who should receive it. Optionally choose a class or
   type registration numbers to send to particular students only.
2. **Prepare**: you see how many emails are ready, who will not receive one and why, a preview of the first
   few messages, and how many days the batch will take at today's Gmail limit. Nothing is sent yet.
3. **Confirm and queue**: the first emails go at once (up to the batch size); the rest go each hour or when you
   press **Send next** under Batches.

| Kind | Who can receive it |
|---|---|
| Registration | all students, verified students, or students not yet verified |
| Examination | everyone registered, those who submitted, those who have not submitted |
| Result | all participants, winners only, shortlisted only (after results are published) |
| Certificate | all issued certificates, participation only, award only (link or PDF attached) |
| General / your own kinds | all students, or those registered for the chosen examination |

Safety rules built in:
- **Never twice**: each email has a key (result of this student in this results run, this certificate, this
  template version for this student). Preparing again shows "already sent" and sends nothing.
- **Checked just before sending**: a result withheld after preparing, a certificate revoked or results
  recomputed stops that email ("Not sent", with the reason).
- **Interrupted sending**: an email whose sending was interrupted is marked *Unknown – may have gone* and is
  never sent again by itself. Use **Resend** if you are sure.
- **Failures**: **Retry failed** puts failed emails back (up to 3 tries; invalid addresses are not retried).
- **Pause / Resume / Cancel** a batch at any time.

## Gmail limits

A personal Gmail account can email about 100 recipients a day. The platform:
- never sends more than today's remaining limit minus a reserve (10 by default) kept for sign-in codes and
  activation links;
- sends at most the batch size (20 by default, 1–50) per press or per hour;
- shows how many days a batch will take. A statewide batch of a few thousand emails takes weeks on a personal
  account; send results by district, or use the group message plus "log in to see your result".

"Sent" means Gmail accepted the email. Delivery and reading are not tracked and are never claimed.

## Templates

Templates are in English and Telugu and use placeholders such as `{{StudentName}}`. The editor shows only the
placeholders allowed for that kind, with a live preview. Saving raises the version number; each email log keeps
the version and the exact text that was sent.

| Placeholders | Allowed in |
|---|---|
| OrganizationName, ExaminationName, ExaminationLevel, LoginLink, VerificationPage, GroupLink, DistrictName | every template, including group messages |
| StudentName, RegistrationNumber, Class, SchoolName, MandalName | emails only |
| Marks, MaxMarks, Percentage, Rank, DistrictRank, ResultStatus | result emails |
| CertificateID, CertificateLink, VerificationLink, AwardCategory, CertificateType | certificate emails |

The general announcement template starts switched off: write the announcement, then switch it on.
Emails never contain the PIN. Links point to the platform's login page and the public verification page.

## WhatsApp groups – assisted sharing

Decision for this deployment: no WhatsApp or Whatslink sending API is used. A group invitation link is not an
address the platform can send to, and unofficial automation risks the administrator's account and student data.

1. **Groups → Add a group**: name, link (https://…), level, examination, district, purpose. A district
   administrator's groups stay in their district.
2. **Prepare message**: choose a group-message template. The text is ready with **Copy message**,
   **Open group** and **Share via WhatsApp**.
3. After pasting it in the group, press **I have shared it**. The record says "shared by hand" – never
   "delivered".

Group templates cannot contain names, marks, ranks or certificate details. Use them for common announcements,
and send personal results by email.

If an official API is adopted later, only `src/backend/WhatslinkAdapter.gs` changes.

## Who can do what

| Action | Roles |
|---|---|
| See the communication screen, batches, groups, a student's history | organisation, district, mandal and school coordinators (own area) |
| Prepare, confirm, send, retry, resend; groups; email preference | organisation and district administrators (own area) |
| Templates and settings | organisation administrator |
