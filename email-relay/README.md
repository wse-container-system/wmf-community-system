# Email relay (no domain or IT needed)

Sends all system emails from a Gmail account through a small Google script.
1. Use a Gmail account for the system (ideally a new one such as wse.container.system@gmail.com).
2. script.google.com > New project > paste Code.gs, set SECRET, save.
3. Run `authorize` once and allow access.
4. Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone > Deploy. Copy the Web app URL.
5. In Render set EMAIL_WEBHOOK_URL (that URL), EMAIL_WEBHOOK_SECRET (same SECRET) and, optionally, EMAIL_REPLY_TO (your company address). Redeploy.
Gmail limit: about 100 emails a day (consumer Gmail).
