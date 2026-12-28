# Cost of medium (dashboard page 6a)

What one outreach, one click and one message cost on Email, WhatsApp, SMS and Meta.

| Medium | People reached, messages, clicks | Cost |
|---|---|---|
| Email | Brevo campaigns, automatic: emails delivered, emails sent, unique clicks (Brevo includes bots). Campaigns stopped partway count with what had gone out | saved price |
| WhatsApp | Pabbly Chatflow exports, chosen on the page: delivered, sent (Pabbly reports no clicks) | saved price |
| SMS | typed | saved price or typed |
| Meta | the stored ads data | the stored ads data |

* A typed number always replaces an automatic one. Empty the box to go back to the automatic number.
* **Prices** are entered once: a monthly plan and a price per delivered message, used from the chosen month until a later month has its own price.
* A figure that is not known is shown as "Not entered", "Not reported" or "Not available", never as 0.

## Connect Brevo
1. In Brevo: profile menu > **SMTP & API** > **API keys** > generate a key named `SEO dashboard`. It is shown once.
2. On the server: `sudo bash /opt/tritorc/deploy/aws-lightsail/set-brevo-key.sh`, then paste the key (it stays hidden).
   The script tries the key first and saves it as `BREVO_API_KEY` in `/etc/tritorc/api.env`. Never commit the key.

The page only reads. Numbers are kept for 15 minutes. Brevo's list has statistics for 6 months, so older campaigns are read one by one, once,
and kept in `medium_brevo`. Automatic one-to-one emails (transactional) are not campaigns and are not counted.

## WhatsApp from Pabbly
Pabbly's published API has no way to read campaign results, so the exports are used: Broadcast > View Stats > filter **All** > **Export**, one per campaign.
Choose all of the month's files together. The browser counts them by their status column and fills the boxes; names and phone numbers are not
uploaded. Click **Save** to keep the numbers.
