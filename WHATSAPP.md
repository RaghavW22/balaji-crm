# WhatsApp setup for Balaji CRM (Gupshup WhatsApp API)

The email engine handles one inbox and one shared company catalog. WhatsApp uses one Gupshup sender for the same workspace. It starts disabled. Email and WhatsApp have separate controls.

## One-time deployment

1. Deploy the updated Node backend with its dependencies and the updated Vite build. Use Node 22 or newer. The WhatsApp client uses the build-time `VITE_BACKEND_API_URL` or the existing Balaji Render URL. The editable email backend field cannot redirect WhatsApp credentials.
2. Configure Firebase Admin on the backend for the same Firebase project as the dashboard. Set `FIREBASE_SERVICE_ACCOUNT_JSON` to the service account JSON as a secret, or configure Application Default Credentials. The service account needs Firestore read/write access and Firebase Auth user lookup. Keep the repository's Firestore rules in effect. Browser clients must have no access to `privateWhatsApp`.
3. Set `WHATSAPP_ADMIN_UIDS` to a comma-separated list of Firebase Authentication user UIDs allowed to manage the connection. All signed-in workspace users can view recent message statuses.
4. Set `WHATSAPP_VERIFY_TOKEN` to a long random value you choose. Keep this and the Firebase credentials server-side, outside source control and out of all `VITE_` variables. Restart the backend.
5. In your Gupshup WhatsApp App dashboard (`apps.gupshup.io`), set the Callback URL / Webhook URL to:
   `https://balaji-email-engine.onrender.com/api/whatsapp/webhook?token=YOUR_WHATSAPP_VERIFY_TOKEN`
   (replace the host for another deployment). Enable **Message Events** (`sent`, `delivered`, `read`, `failed`) and **User Messages** so delivery tracking and `STOP` opt-outs work.

## Template and activation

Create an approved Gupshup media template (`IMAGE` header) with three numbered body parameters. The default name is `buyer_inquiry_reply` and the default language is `en_US`. A sample body follows:

> Thank you for your enquiry about {{1}}. Our price is {{2}}. Product specifications are {{3}}. Reply STOP to opt out.

In **API Settings**, enter:
- **Gupshup API Key**
- **Gupshup App ID** (and optional **App Name**)
- **Approved Gupshup Template ID / Name** and **Language**
- **Source WhatsApp Phone Number** (e.g. `919876543210`)

**Test WhatsApp Connection** checks your App ID and approved template via `GET https://api.gupshup.io/wa/app/{appId}/template` without sending anything.

Select **Save & Start WhatsApp**. A new IndiaMART enquiry must arrive from an `@indiamart.com` address via the backend inbox. The matched product needs a price and a public HTTPS image. Only one image goes into the WhatsApp template. Email keeps its existing multi-image behavior.

## Checking results

The dashboard refreshes the latest 100 dispatch records every minute. Accepted means Gupshup returned `status: "submitted"` with a `messageId`. Sent, delivered, read, and failed come from Gupshup `message-event` webhooks matched via `gsId`.

Run `node --test test/whatsapp.test.js` for offline tests and `npm run build` for the frontend build.
