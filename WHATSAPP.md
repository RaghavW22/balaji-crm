# WhatsApp setup for Balaji CRM

The email engine handles one inbox and one shared company catalog. WhatsApp uses one sender for the same workspace. It starts disabled. Email and WhatsApp have separate controls.

## One-time deployment

1. Deploy the updated Node backend with its dependencies and the updated Vite build. Use Node 22 or newer. The WhatsApp client uses the build-time `VITE_BACKEND_API_URL` or the existing Balaji Render URL. The editable email backend field cannot redirect WhatsApp credentials.
2. Configure Firebase Admin on the backend for the same Firebase project as the dashboard. Set `FIREBASE_SERVICE_ACCOUNT_JSON` to the service account JSON as a secret, or configure Application Default Credentials. The service account needs Firestore read/write access and Firebase Auth user lookup. Keep the repository's Firestore rules in effect. Browser clients must have no access to `privateWhatsApp`.
3. Set `WHATSAPP_ADMIN_UIDS` to a comma-separated list of Firebase Authentication user UIDs allowed to manage the connection. All signed-in workspace users can view recent message statuses.
4. Set `WHATSAPP_APP_SECRET` to the Meta app secret and `WHATSAPP_VERIFY_TOKEN` to a long random value you choose. Keep these and the Firebase credentials server-side, outside source control and out of all `VITE_` variables. Restart the backend. The optional `WHATSAPP_GRAPH_VERSION` defaults to `v25.0`.
5. In Meta's WhatsApp configuration, use `https://balaji-email-engine.onrender.com/api/whatsapp/webhook` (replace the host for another deployment) and the same verification token. Subscribe to the `messages` field and [subscribe the app to the WhatsApp Business Account](https://www.postman.com/meta/whatsapp-business-platform/request/c1ai24q/subscribe-to-your-waba). Check that a test webhook reaches the backend. Signed webhooks are needed for delivery tracking and STOP requests.
6. Register the sending number in Meta. Grant the system user access to the account and number, with `whatsapp_business_management` and `whatsapp_business_messaging` permissions. Rotate any access token previously stored in the browser or shared settings.

## Template and activation

Create an [approved media template](https://www.postman.com/meta/whatsapp-business-platform/request/2qbotrb/send-message-template-media) with one image header and three numbered body parameters. The default name is `buyer_inquiry_reply` and the default language is `en_US`. Use the exact approved language. A sample body follows.

> Thank you for your enquiry about {{1}}. Our price is {{2}}. Product specifications are {{3}}. Reply STOP to opt out.

In **API Settings**, enter the access token, phone number ID, business account ID, template name and language. The display phone number is optional. **Test WhatsApp Connection** reads the sender and template from Meta without sending anything. It cannot confirm messaging permission, webhook delivery or billing.

The CRM reads the buyer number from each new matched enquiry. Ten-digit Indian mobile numbers default to +91. Before enabling automatic replies, make sure your enquiry process collects permission for WhatsApp messaging. Keep the evidence separately and honor any previous opt-outs. The CRM does not verify consent. Signed STOP, UNSUBSCRIBE, OPT OUT, CANCEL, END and QUIT replies block future sends to that number in this workspace. See the [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy).

Select **Save & Start WhatsApp**. A new IndiaMART enquiry must arrive from an @indiamart.com address via the backend inbox. Manual imports and the local test sender do not trigger WhatsApp. The backend uses the shared Firestore catalog. The matched product needs a price and a public HTTPS image that Meta can load. Only one image goes into the WhatsApp template. Email keeps its existing multi-image behavior.

## Checking results

The dashboard refreshes the latest 100 dispatch records every minute. Accepted means Meta returned a message ID. Sent, delivered and read come from webhook events. If a message stays accepted, check the app subscription, webhook URL and signing secret. If a request times out, verify its status with Meta before contacting the buyer again. The backend reserves the inbox UID before sending and does not automatically retry it.

**Stop WhatsApp** pauses new sends while keeping credentials. **Clear WhatsApp Keys** removes the connection settings. Saved STOP requests remain in effect. Both actions leave email enabled or disabled as previously configured. Historical dispatch records stay in Firestore for duplicate prevention.

Run `node --test test/whatsapp.test.js` for offline tests and `npm run build` for the frontend build.
