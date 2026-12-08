# Deploying to Google Apps Script

These steps use the personal Gmail account chosen in decision D1. Do them once for a
**development** project and once for a **production** project. Test everything in development first.

## 1. One-time tools

1. Install Node.js (version 18 or newer) from nodejs.org.
2. In a terminal, in this folder: `npm install` and then `npm install -g @google/clasp`.
3. `clasp login` and sign in with the deployment Gmail account.
4. Turn on the Apps Script API for that account: https://script.google.com/home/usersettings

## 2. Create the two Apps Script projects

1. `clasp create --type webapp --title "Talent Test (development)" --rootDir src`
2. Copy the `scriptId` it prints into `deployment/.clasp.dev.json`. Delete the `.clasp.json` it created.
3. Repeat with `--title "Talent Test (production)"` and put that ID in `deployment/.clasp.prod.json`.

The script IDs are not secrets, but keep the repository private.

## 3. Push the code

- Development: `npm run push:dev`
- Production: `npm run push:prod`

Each push rebuilds the schema files first. `npm test` must pass before any push.

## 4. First-time setup inside Apps Script

1. Open the project: `clasp open` (or script.google.com).
2. Optional: in **Project Settings → Script properties**, add `SETUP_ADMIN_EMAIL` and `SETUP_ADMIN_NAME`.
   Without them, the deploying account becomes the first platform administrator.
3. In the editor, choose the function `setupPlatform` and press **Run**. Accept the permission prompts.
4. Open **Executions** and copy the temporary password from the log. Sign in and change it at once.
5. After deploying the web app (section 5), load districts, mandals and schools: sign in as platform administrator, open **Geography**, and import a CSV (template: `database/samples/geography-template.csv`).
6. Development only: run `devSeedSampleData` to create two invented sample organisations (SAMPA, SAMPB)
   with one administrator and one student each; their logins are in the execution log.
7. For production, set the script property `ENVIRONMENT` to `production` **before** running setup.

## 5. Deploy the web app

1. **Deploy → New deployment → Web app**.
2. Execute as: **Me**. Who has access: **Anyone**.
3. Copy the web app URL. Organisation links are `<URL>?org=<CODE>`; the registration form is `<URL>?register=1`.
   Add it as the script property `WEB_APP_URL`, so activation links in emails point to it.
4. For later releases, use **Manage deployments → Edit → New version** on the same deployment so the URL never changes.
   From the terminal: `clasp version "v0.2.0"` then `clasp deploy --deploymentId <ID> --description "v0.2.0"`.

## 6. Advanced Drive service

`appsscript.json` enables the Drive API (v3) advanced service, used to convert Word papers to PDF. It works on
personal Gmail accounts. On the first run after this update, Apps Script asks for permission again; accept it.

## 6a. Slides advanced service (v0.10.0)

`appsscript.json` also enables the Google Slides API (v1), used to create A4 certificate designs. Accept the
new permission when Apps Script asks.

## 7. Before the first live exam

Read `deployment/LOAD.md` and hold a rehearsal mock test with real devices. After updating to v0.6.0 run
`upgradeAllFiles()` once so existing files get the new sheets and columns.

## 8. After every code update

Run `upgradeAllFiles` once in the editor. It adds any new sheets or columns to every organisation's files.
It never deletes or reorders anything.

## Rollback

See ROLLBACK.md.
