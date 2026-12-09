# Brew Heaven POS

A simple point-of-sale and shop-management app for small coffee shops. It runs in a web browser and connects to Firebase for sign-in and shared shop data.

## What it can do

- Take orders and apply PWD, senior, or custom discounts.
- Track products, ingredients, recipes, and low stock.
- Manage customers, cashier shifts, and cash drawer movements.
- Review sales, reports, and recorded shop activity.
- See shared low-stock and out-of-stock notifications with per-user unread counts and seven-day retention.
- Use separate Manager and Cashier roles.
- Install the app on supported devices. The app shell can open offline, but Firebase data needs an internet connection.

## Open the website

This project uses plain HTML, CSS, and JavaScript modules. There is no build step.

To publish it with GitHub Pages:

1. Push the project files to your GitHub repository.
2. Open the repository on GitHub and go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**.
4. Select the branch containing the app files and choose **/(root)**, then save.
5. Wait for GitHub Pages to publish. The Pages settings will show the live website address.

To open the app on a phone, visit that published address. You can install it from your browser if the install option is available.

## Set up Firebase

The app uses Firebase Authentication and Realtime Database. The web app configuration is in `firebase.js`.

1. In Firebase Console, open **Authentication → Sign-in method** and enable **Email/Password**.
2. Under **Authentication → Settings → Authorized domains**, add the hostname where you publish the app. For local testing, add `localhost` or `127.0.0.1` as needed. Do not include `https://` or a port number.
3. Open **Realtime Database → Rules** and publish the rules from `database.rules.json`.
4. In **Authentication → Users**, create a Firebase Authentication account for each Manager and Cashier.
5. Copy each account's UID. In Realtime Database, create a matching profile:

   ```text
   Users
     <UID>
       email: "person@example.com"
       role: "manager"
   ```

   Use `"manager"` for a Manager and `"cashier"` for a Cashier. The role must be lowercase. Repeat with the cashier's UID and email.

The app checks both the Firebase sign-in and the matching `Users/<UID>` profile. A cashier name in the roster is not a login account; each person needs a Firebase Authentication account and role profile. The `Users` rules prevent the app from creating or changing these profiles, so set them up in Firebase Console.

## Run it locally

You can use the **Live Server** extension in VS Code:

1. Open this project folder in VS Code.
2. Start Live Server from `index.html`.
3. Open the local HTTP address it provides.
4. If Firebase says the website is unauthorized, add the local hostname (usually `localhost` or `127.0.0.1`) to **Authentication → Settings → Authorized domains**.

Do not open `index.html` directly as a `file:///` URL to test sign-in.

## Update the published site

After editing and saving files, open a PowerShell terminal in the project folder:

```powershell
git status
git add -A
git commit -m "Describe your update"
git push
```

`git add -A` stages all new, changed, and deleted files. Review `git status` first and do not stage passwords, service-account files, or other private credentials. GitHub Pages updates after the push finishes; it may take a few minutes to appear.

## Sign-in troubleshooting

- **Email or password error:** Confirm the account exists in Firebase Authentication and reset its password if needed.
- **Website not authorized:** Add the exact site hostname under Firebase Authentication's **Authorized domains**.
- **Permission denied after sign-in:** Confirm the signed-in account has a `Users/<UID>` profile with the correct lowercase role, and that the published Realtime Database rules match `database.rules.json`.
- **Cashier names missing:** Check the shared cashier roster in Realtime Database. Roster entries and Firebase login accounts are separate.

Never make the Realtime Database publicly readable or writable, and never put service-account credentials or passwords in this repository.

### Stock notifications

Stock notifications use the existing Realtime Database; no separate database is needed. Publish the updated `database.rules.json` before using the feature. The app stores shared events under `Notifications`, the signed-in user's read timestamp at `Users/<uid>/notificationsLastReadAt`, and a small threshold latch on each `Inventory/<ingredientId>` record so repeated sales do not duplicate alerts before stock rises above its reorder level. Expired notifications are removed when a Manager or Cashier opens the app or Notifications screen.
