# Power Automate endpoints (182)

**Administrator > Power Automate** keeps the webhook addresses that the app sends to, one per purpose:

| Endpoint | Sends |
| --- | --- |
| Email notifications | Emails when a Packaging or Recipe Request needs someone to act, with a list of sent and failed emails (migration 184): see [email notifications](email-notifications.md) |
| Attachments | A copy of each new Packaging Request attachment, for SharePoint: see [attachments in SharePoint](attachments-sharepoint.md) |

Only an Administrator can open the page. Changes apply at once, without restarting the API. Each database has its own settings, so a production database can use other flows than the test database.

## Use

1. Create the flow with the trigger **When an HTTP request is received** and copy its HTTP URL.
2. Open the endpoint, paste the URL, fill in the other fields and **Save**.
3. **Send test** sends a sample to the saved URL, also while the endpoint is off. HTTP 202 means that Power Automate accepted it; check the email or the run history of the flow for the result.
4. Select **Turned on** and save.

## The URL is a secret

Anyone who has the URL can start the flow. The app never shows a saved URL again, in the page, the API or the log. Leaving the box empty keeps it; a new one replaces it. `dbo.WebhookEndpointAudit` records who changed what, and only that the URL changed. The URL itself is in `dbo.WebhookEndpoint` as plain text, so limit who can read the database and its backups. If it leaks, regenerate the key in Power Automate and save the new URL.

The app accepts only `https` addresses of Power Automate (`*.logic.azure.com`, `*.api.powerplatform.com`) and does not follow redirects.

## Add a purpose

Add it to `PURPOSES` in `core/webhook_endpoints.py` with a settings model, call `endpoint(cur, "<purpose>")` and `post()` where it is needed, and add its fields to `webapp/src/webhook-endpoints.tsx`. No migration is needed.

## Deployment

On the VM use the [combined file](vm-upgrade-179-to-183.md). Apply `sql/182_webhook_endpoints.sql` after 181, deploy the API and `webapp/dist` from the same commit, restart the API and hard-refresh. The server needs outbound HTTPS access to Power Automate. Without 182 the app works and sends nothing.

## Checks

```powershell
python tests/python/notifications_contract.py          # local stand-in; sends no email, settings roll back
npx.cmd playwright test tests/webhook-endpoints.spec.ts   # in webapp/
```
