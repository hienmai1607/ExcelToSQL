# Email notifications (Power Automate)

When a new Packaging Request is created, the app sends one message to a Power Automate flow, and the flow sends the email. This is a first trial with one event. Requires migration 182; off until an Administrator turns it on.

The email goes to every active user with the Packaging Manager role, who assigns the PIC. It has the request, Opportunity and customer numbers and names, description, number of items, response due date, notes, and a link that opens the request.

## Create the flow

1. In Power Automate: **Create**, **Instant cloud flow**, trigger **When an HTTP request is received**. This trigger needs a Power Automate Premium licence. Set **Who can trigger the flow** to **Anyone**; the long address then acts as the password.
2. In **Request Body JSON Schema** paste:

   ```json
   {"type":"object","properties":{"event":{"type":"string"},"id":{"type":"string"},"to":{"type":"string"},"subject":{"type":"string"},"bodyHtml":{"type":"string"}}}
   ```

3. Add the action **Office 365 Outlook: Send an email (V2)**. To = `to`, Subject = `subject`, Body = `bodyHtml`. For Body, use the code view (`</>`) so that the HTML is kept.
4. Save. Copy the **HTTP URL** that appears in the trigger.

Anyone who has the URL can send email through the flow. Treat it as a password: do not put it in Git, chat or email. If it leaks, regenerate the trigger key.

## Settings

An Administrator saves them in **Administrator > Power Automate > Email notifications** ([how it works](webhook-endpoints.md)).

| Setting | Use |
| --- | --- |
| Turned on | Nothing is sent while this is off |
| Power Automate URL | The HTTP URL of the flow |
| Email domain | Added to the login name: `hien.mt` becomes `hien.mt@<domain>` |
| Send everything to (test mode) | Optional. All messages go only to this person, marked [TEST], and name the real recipients |
| App address for links | Optional, e.g. `http://VM-NAME:8000`. Blank uses the address the sender used, which on the server itself is `127.0.0.1` and does not open on other PCs |

## Behaviour

- The message is sent after the request is saved. A slow or failed flow never blocks or undoes the request.
- A failure is written to the API log (`notification_failed`), without the URL. There is **no automatic retry** in this trial: if the server cannot reach the flow, that email is lost.
- A repeated save of the same request does not send a second email.
- The server needs outbound HTTPS access to Power Automate.

## Checks

```powershell
python tests/python/notifications_contract.py    # uses a local stand-in; sends no email
npx.cmd playwright test tests/routes.spec.ts     # in webapp/
```
