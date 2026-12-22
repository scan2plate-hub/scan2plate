# Deploying the safety fixes and the new website

The order matters. The website and backend must be live **before** the
database rules, because the old website cannot work with the new rules.

## Before you start

1. GitHub > Settings > Pages > **Source: GitHub Actions**. Without this, GitHub
   keeps publishing the whole repository as well.
2. On every Windows and Android billing device, open the app online and wait
   until no offline bills are pending.
3. In Firebase console > Firestore > Rules, copy the current rules into a file.
   That is your way back.

## Deploy, at a quiet hour

1. Merge the branch into `main`. The tests run, then the website publishes.
2. Check that Render has deployed the new backend. If it does not deploy by
   itself, choose **Manual Deploy**.
3. Test on a phone with a real printed table QR code:
   - the menu opens, and an order reaches the kitchen
   - "Add More Items" with the same phone number adds to the same bill
   - `scan2plate.com/products` and `/pricing` open, and "Get started" on the
     homepage opens the payment form
   - the enquiry form on `/contact` opens WhatsApp with the message filled in
4. Run the read-only check. It lists logins the new rules would lock out:

   ```bash
   cd backend && npm ci
   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
   node ../scripts/check-rules-readiness.mjs
   ```

   Fix anything it lists before continuing. Never commit the key file.
5. GitHub > Actions > **Deploy Firestore rules** > Run workflow. It tests the
   rules on an emulator first and stops if any test fails.
6. Straight away, sign in as the owner, a cashier and the kitchen. Each must see
   its orders. Then place one more QR order.

## Going back

- **Orders missing after step 5:** paste the saved rules into the Firebase
  console and publish.
- **Website problem:** revert the merge on GitHub. If the new rules are already
  live, restore the old rules first.

No customer data is changed or moved by any of these steps.
