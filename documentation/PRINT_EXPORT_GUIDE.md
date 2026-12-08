# Print and export (Phase 13)

Every report can be printed or downloaded as PDF, Excel (.xlsx) or CSV. The same report and filters give the
same rows in every format. You see only the records of your own area (district, mandal or school).

## Where

- **Reports** screen: every report you may run, with examination, class, search and date filters, and a preview.
- The same Print / PDF / Excel / CSV buttons appear on the Students list (tick students to export only those),
  Certificates → Find and download, and Communication → Overview (email log, failed emails).
- Results, merit lists, interview sheets and activity reports keep their own print and CSV buttons.

## Reports

| Report | Who | Needs an examination |
|---|---|---|
| Students (parents' contacts only with permission to export contacts) | staff who can see students | no |
| Teachers | staff who can see students | no |
| Question papers | organisation administrator | no |
| Attendance (present, submitted, absent) | staff who can see results | yes |
| Results and merit list (withheld results show only "Result withheld") | staff who can see results | yes, published |
| Final selection and awards | staff who can see results | yes |
| Integrity indicators | reviewers | yes |
| Interview schedule | interview managers | yes |
| Certificate register | staff who can download certificates | yes |
| Public certificate checks | organisation administrator | yes |
| Email log, failed emails | communication viewers | optional |
| Summary by district | staff who can see students | optional |
| Audit trail (others see only their own actions) | audit viewers | no, date range |

## Formats

- **Print**: opens the browser's print window. Choose "Save as PDF" there for the best Telugu text.
- **PDF**: made on the server from the same page. Telugu may show in a fallback font; use Print → Save as PDF if
  it does not look right.
- **Excel**: a real .xlsx workbook with a bold, frozen header row; marks and ranks stay numbers.
- **CSV**: UTF-8 with the marker Excel needs to show Telugu correctly.

Text beginning with `=`, `+`, `-` or `@` is prefixed with `'` in CSV so a spreadsheet never runs it as a formula.
Every export is written to the audit trail with the report, format and number of rows. At most 20,000 rows per
export: choose a district or class for larger lists.
