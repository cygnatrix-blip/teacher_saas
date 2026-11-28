# Google Drive for institutes: setup and running it

Institutes can keep a copy of their files (study material, documents) in their **own** Google Drive. By default, files stay on Classora's server.

The Google setup takes about 20–30 minutes, once. Deploy the code first (it adds the tables and the super admin pages).

---

## Part 1: Google Cloud setup (super admin, once)

Sign in at <https://console.cloud.google.com> with a Google account you control. A company account is better than a personal one.

**Step 1: Project.** Use the project picker → **New Project**, name it `Classora`, **Create**, then select it.

**Step 2: Drive API.** Go to **APIs & Services → Library**, search **Google Drive API**, then **Enable**.

**Step 3: Consent screen.** This is the page institutes see when they connect. Go to **APIs & Services → OAuth consent screen**; newer consoles call it **Google Auth Platform**.
1. **Branding:**
   - App name: `Classora`
   - Support email: yours
   - Logo: optional. Uploading one can trigger a brand check by Google, so you can skip it at first.
   - App home page: your Classora address (e.g. `https://classora.cygnatrix.com`)
   - Privacy policy and terms: your legal page links
   - Authorised domain: `cygnatrix.com`
   - Developer contact: your email
2. **Audience:** **External**.
3. **Data Access → Add or remove scopes:** tick **only** `https://www.googleapis.com/auth/drive.file`, then save. Any other Drive scope needs Google's paid security review.
4. **Audience → Publish app → Confirm**, so the status shows **In production**.

   While the app is in "Testing", Google cancels every connection after 7 days and institutes would have to reconnect each week.

**Step 4: Client ID and secret.**
1. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Type **Web application**, name `Classora web`.
3. **Authorised redirect URIs → Add URI**, exactly:
   ```
   https://classora.cygnatrix.com/api/v1/integrations/google-drive/callback
   ```
   (It is `<APP_URL>/api/v1/integrations/google-drive/callback`. The super admin Integrations page shows the exact value with a copy button.)
4. **Create**, then copy the **Client ID** and **Client secret**.

**Step 5: Put the keys into Classora.**
1. Go to **Super admin → Integrations → Google Drive**.
2. Paste the Client ID and Client secret, then click **Save**.

   The secret is stored encrypted and never shown again.

## Part 2: What an institute owner does

1. *(Recommended)* Create a separate Gmail account for the institute's files, e.g. `sharmaclasses.files@gmail.com`.
2. In Classora, go to **Settings → Storage → Connect Google Drive**.
3. Sign in with that Gmail account and click **Allow**.

   Google may first show an "unverified app" screen. If so, click **Advanced → Go to Classora**.
4. They return to Classora with "Google Drive connected". Files appear in a **Classora – (institute name)** folder in that Drive within about 5 minutes.
5. When a Drive gets full, they click **Connect another Google account**. New files go to the account with the most free space.

Classora can only see the files it creates in that folder, nothing else in the Drive.

## Part 3: Super admin routine

1. Open **Super admin → File storage**. For each institute you see its server usage, its Drive accounts and their space, how many files are copied, waiting or failed, and whether server copies are kept.
2. Ask the institute whether Classora should keep a server copy. Keeping one can be a paid extra.
3. If they agree to remove it, click **Remove server copies…** and write how they agreed, e.g. "Owner agreed by email on 10 Nov". This is required and kept in the audit log.
   - Files already in Drive are then removed from the server within about 5 minutes, and new files after they are copied.
   - Students still open them normally; they are served from Drive.
4. To undo it, click **Bring files back**. The files are downloaded to the server again.

## Common problems

| Problem | Cause and fix |
|---|---|
| `redirect_uri_mismatch` | The redirect URI in Step 4 isn't exactly the one shown in Integrations. Check https, no trailing slash, exact path. |
| Institutes must reconnect every week | The app is still in Testing. Publish it (Step 3, point 4). |
| "Google Drive isn't switched on for Classora yet" | The keys aren't saved under Super admin → Integrations. |
| An account shows "Connect again" | The institute changed its Google password or removed Classora's access. They click **Connect again**. |
| Files stay "waiting" | Drives are full, or the account needs reconnecting. **File storage** shows the error per file. |
| Can't disconnect an account | Some files exist only in that Drive. Click **Bring files back** first. |

## How it works (for developers)

- **Code:** `backend/src/services/drive.service.ts`. Google is called over plain HTTPS; there is no SDK.
- **Sync job:** `drive:sync` runs every 5 minutes, or run `npm run job -- drive`. Each run:
  1. uploads new files with a resumable upload into the account with the most free space;
  2. removes server copies where the super admin recorded consent;
  3. restores files where "Bring files back" was requested.
- **Tokens:** refresh tokens are encrypted (`ENCRYPTION_KEY`). An `invalid_grant` response marks the account `reconnect`.
- **Access:** downloads always go through the permission-checked file routes. Drive is only where the bytes live.
- **Deleting an institute** removes its rows and server files. Files in its own Drive are left there (that Drive belongs to the institute), and Classora's token for it is deleted.
