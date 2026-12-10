# ManifestMate go-live checklist

Items here are things that must be done by a person at launch. Add to it; don't delete a line until it is done.

## Exception report letters (feature: "Send exception report")

The feature ships in TEST MODE. While test mode is on, every exception letter goes only to the test address
(Admin page > "Exception report delivery"), with the signed-in user CC'd and the manifest PDF attached. The real
agency, facility and transporter addresses are listed in a banner at the top of the test email. The agency is the
default recipient; the facility and the transporter are copied only when the sender ticks the checkbox. While test
mode is on, a test send marks the manifest "Exception report sent" (so the button goes away). When test mode is
switched off, those test sends stop counting automatically (they stay in the table, flagged test_mode), so a real
letter can still be sent for the same manifests.

Before launch:

- [ ] Admin > Exception report agencies: replace the Virginia test address with the real Virginia DEQ address
      (and add any other state you ship from).
- [ ] Admin > Default facility and transporter emails: add the real default email for each designated facility and
      transporter you use (by EPA site ID). The review screen prefills these ahead of the email on file in RCRAInfo.
- [ ] Send one real-looking test with test mode still on and check the banner lists the right intended recipients.
- [ ] Admin > Exception report delivery: switch test mode OFF (type SEND TO REAL RECIPIENTS). From then on letters go
      to the real addresses. Switch it back ON any time to stop real mail.
- [ ] Confirm production has RESEND_API_KEY and RESEND_EMAIL_DOMAIN set and the sending domain verified in Resend.
- [ ] Remember the letter does not file the Exception Report itself; that is done in RCRAInfo (EPA offers no API).

## Exception follow-ups (day 35 / 45 emails, day 60 memo)

- [ ] Apply `supabase/migrations/2026120401_exception_followups.sql` BEFORE deploying the code.
- [ ] Set `EXCEPTION_JOB_SECRET` (24+ characters) and `SUPABASE_SERVICE_ROLE_KEY` in Vercel Production, then redeploy.
- [ ] Schedule a daily `POST /api/jobs/exception-followups` with the header `x-job-secret`.
- [ ] Add default facility and transporter emails on the Admin page.
- [ ] Admin > "Automatic facility emails (day 35 and day 45)": leave OFF until the test steps pass.
- [ ] "Send state agency letter" is OFF per state. Virginia stays off; turn a state on only if it requires its own letter.

