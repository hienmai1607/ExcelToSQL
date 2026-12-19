# Email notifications (Power Automate)

When a Packaging or Recipe Request needs someone to act, the app sends a message to a Power Automate flow, and the flow sends the email. Requires migrations 182 and 184; off until an Administrator turns it on.

| Email | Who gets it | Link opens |
| --- | --- | --- |
| New Packaging Request | Packaging Managers | Packaging Request |
| Packaging PIC assigned or changed | The new PIC | Packaging Request |
| Packaging response submitted | Packaging Managers | Packaging Request |
| Packaging response returned by the manager | PIC | Packaging Request |
| Packaging response approved by the manager | Sales person who made the request | Opportunity |
| Packaging response returned by Sales | PIC and Packaging Managers | Packaging Request |
| New Recipe Request | NPD Managers | Recipe Request |
| Recipe PIC assigned or changed | The new PIC | Recipe Request |
| Recipe Sheet submitted | NPD Managers | Recipe Sheet |
| Recipe Sheet returned by the manager | PIC | Recipe Sheet |
| Recipe Sheet approved by the manager | Sales person who made the request | Opportunity |
| Recipe Sheet returned by Sales | PIC and NPD Managers | Recipe Sheet |
| Recipe Code submitted | NPD Managers | Recipe Code |
| Recipe Code approved or returned | The person who submitted it | Recipe Code |
| Request on hold, because Sales put the Opportunity item on hold | PIC and the managers of that team | Packaging or Recipe Request |
| Request resumed by Sales | PIC and the managers of that team | Packaging or Recipe Request |
| Request canceled, because Sales canceled or abandoned the item | PIC and the managers of that team | Packaging or Recipe Request |

- Nobody gets an email about their own action. If that leaves nobody, there is no email.
- A new request is one email, also with several items. After that there is one email for each product; a Mix product and its children count as one. Recipe Codes submitted or approved together are one email.
- Return emails contain the reason.
- There is no email when Sales accepts, or for drafts, cancellations, TCB, masters and samples.
- Only active users get email. A manager is someone who can approve: direct Packaging Manager access; NPD Manager access, or a role that can edit Recipe Requests.

## Create the flow

1. In Power Automate: **Create**, **Instant cloud flow**, trigger **When an HTTP request is received**. This trigger needs a Power Automate Premium licence. Set **Who can trigger the flow** to **Anyone**; the long address then acts as the password.
2. In **Request Body JSON Schema** paste:

   ```json
   {"type":"object","properties":{"event":{"type":"string"},"id":{"type":"string"},"to":{"type":"string"},"bcc":{"type":"string"},"subject":{"type":"string"},"bodyHtml":{"type":"string"}}}
   ```

3. Add the action **Office 365 Outlook: Send an email (V2)**. To = `to`, Bcc (under advanced parameters) = `bcc`, Subject = `subject`, Body = `bodyHtml`. For Body, use the code view (`</>`) so that the HTML is kept.
4. Save. Copy the **HTTP URL** that appears in the trigger.

Anyone who has the URL can send email through the flow. Treat it as a password: do not put it in Git, chat or email. If it leaks, regenerate the trigger key.

**A flow made before BCC was added** needs two changes, or the blind copy is silently left out: add `bcc` to the schema (step 2) and set Bcc in the Outlook action (step 3).

## Settings

For a UAT system with real recipients: leave test mode blank, fill in **BCC every email to** and set **Text before the subject** to `[TEST]`. Login names must match real mail addresses: Power Automate accepts a wrong address, so the app shows "Sent" while the email bounces.

An Administrator saves them in **Administrator > Power Automate > Email notifications** ([how it works](webhook-endpoints.md)).

| Setting | Use |
| --- | --- |
| Turned on | Nothing is sent while this is off |
| Power Automate URL | The HTTP URL of the flow |
| Email domain | Added to the login name: `hien.mt` becomes `hien.mt@<domain>` |
| Send everything to (test mode) | Optional. All messages go only to this person, marked [TEST], and name the real recipients |
| Emails to send | Switches each kind of email on or off |
| BCC every email to | Optional. Gets a blind copy of every email, for monitoring. Separate several addresses with `;`. Not used in test mode, and not repeated for someone who already gets the email |
| Text before the subject | Optional, e.g. `[TEST]` on a UAT system. Test mode always uses `[TEST]` |
| App address for links | Optional, e.g. `http://VM-NAME:8000`. Blank uses the address the sender used, which on the server itself is `127.0.0.1` and does not open on other PCs |

## Sending and retries

- The save finishes first. Then the email is written to `dbo.EmailQueue` and sent, normally within a second. A slow or failed flow never blocks or undoes the save.
- If sending fails, the app tries again after 1, 5, 15 and 60 minutes, then 3, 6 and 12 hours. After that the email is **Failed**. An email that could not be sent within 48 hours is also Failed.
- **Administrator > Power Automate > Emails** lists the emails with status and reason. **Send again** puts a failed email back in the queue.
- "Sent" means that Power Automate accepted the message. If the flow itself fails later, see its run history.
- The email domain, test mode, BCC, subject text and URL are read when the email is sent, so a correction also applies to waiting emails. While email notifications are off, or one kind is switched off, no new emails are written.
- Rarely an email can arrive twice: when the flow accepted it but the answer was lost. Both have the same `id`.
- Each API process has a sender; a row is taken by one of them only. The API log has `notification_sent`, `notification_failed` and `notification_not_queued`, never the URL.
- Only web requests send email. Scripts and tests that call the save functions directly do not.

To add an email: add it to `core/notification_events.py` and `BUILD` in `core/notifications.py`, and call `notify()` after the save was committed.

## Deployment

On the VM use the [combined file](vm-upgrade-184-to-185.md). Apply `sql/184_email_queue.sql` after 183, deploy the API and `webapp/dist` from the same commit, restart the API and hard-refresh. Without 184 the app works but sends no email, and the Power Automate page says so. The server needs outbound HTTPS access to Power Automate.

## Checks

```powershell
python tests/python/notifications_contract.py    # real records, rolled back; sends no email
npx.cmd playwright test tests/webhook-endpoints.spec.ts tests/routes.spec.ts     # in webapp/
```
