# Email reports through Outlook (SMTP)

Sends the SEO report from your own Outlook mailbox (the address in `SMTP_USER`) through Outlook / Microsoft 365 with normal SMTP.

- **Email report** button (top bar): sends the report now to up to 10 addresses.
- **Email reports** page: the saved list (up to 20 addresses). Everyone ticked gets the report automatically. Under **When it goes out** an administrator or editor chooses how often (every day, week or month, or once on a date), the day and time (India time) and which dates the report covers. Until someone changes it: last month's report, on the 1st at 10 am. If the server was off, a missed report still goes out within 12 hours (daily), 2 days (weekly) or 3 days (monthly, once). A failed send is tried again every hour, up to 6 times.

Only administrators and editors can see the list, change it or send.

## 1. Allow SMTP for the mailbox (Microsoft 365 administrator)

1. Open admin.microsoft.com > Users > Active users > the sending mailbox > Mail > Manage email apps.
2. Tick **Authenticated SMTP** and save. It can take up to an hour to apply.

If sign-in is still refused:

- Security defaults, or a Conditional Access rule that blocks legacy authentication, also block SMTP sign-in with a password.
- If the account uses multi-factor sign-in, use an **app password** instead of the normal password (if your organisation allows them).
- **Microsoft is retiring this sign-in method.** It announced that SMTP with a username and password is switched off by default for existing organisations at the end of December 2026. An administrator can switch it back on for now. Microsoft plans to announce the final removal date in the second half of 2027. Before then, `src/mailer.js` must move to Microsoft's OAuth sign-in or another mail service.

## 2. Add the settings on the server

Add these to the API's settings file (`/etc/tritorc/api.env` on the Lightsail server, `backend/.env` on a PC). Never commit the password.

```
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_USER=the mailbox address
SMTP_PASS=the mailbox password or app password
DASHBOARD_URL=https://seodashboard.tritorc.com
```

Then restart the API: `sudo systemctl restart tritorc-api`.

## 3. Let the API know who is signed in

This is the same one-time step as Ask Claude. If Ask Claude already recognises administrators on the server, it is done. Otherwise run:

```
sudo bash /opt/tritorc/deploy/aws-lightsail/enable-ask-claude.sh
```

The report's addresses start with `/api/ask-report`, so the nginx block for `/api/ask` covers them too. Without this step the button stays hidden and nobody can send. The Vercel copy of the dashboard has no personal sign-in, so the feature is not available there.

## 4. Test

Open **Email reports**, add your own address, press **Preview the email**, then **Send a test now**.

## Where things are kept

MongoDB collections `report_recipients` (the list) and `report_sends` (history, and the record that stops the same report going out twice) and `report_settings` (the schedule). Tests: `npm test` in `backend/`; they use a local fake mail server and never send real email.
