# Putting Groundwork online for your team

About 20 minutes, no coding. You'll set up two free accounts:

- **Supabase** holds the shared database, the logins and the file attachments.
- **Netlify** hosts the website and gives you the address your team opens.

Once it's live, every change to the code in GitHub redeploys the site automatically.

---

## Part 1: Supabase (database and logins), about 10 minutes

1. Go to **supabase.com** and sign up (signing in with GitHub is easiest).
2. Click **New project**.
   - **Name**: `groundwork`
   - **Database password**: click *Generate*, and save it in your password manager. The app doesn't need it.
   - **Region**: the one closest to your team (for Chicago, *East US (Ohio)*).
   - Click **Create new project** and wait a minute or two for it to finish.
3. Create the tables:
   - In the left menu, open **SQL Editor**, then **New query**.
   - Open [`supabase/schema.sql`](supabase/schema.sql) from this repo, and copy all of it into the editor.
   - **Scroll to the bottom and replace `you@yourcompany.com` with the email you'll sign in with.** That makes you the first admin.
   - Click **Run**. You should see *Success. No rows returned.*
4. Let teammates create their own accounts:
   - Go to **Authentication** → **Sign In / Providers** → **Email**.
   - Turn **off** *Confirm email*, then **Save**.

   Supabase's built-in email only delivers to people on your Supabase account, so confirmation emails would never reach your team. Turning it off is safe: only emails you add on the app's Team page can see anything.
5. Copy two values for Part 2. Click **Connect** at the top of the project (or go to **Project Settings** → **API Keys**):
   - the **Project URL**, which looks like `https://abcdefghijkl.supabase.co`
   - the **anon** key, or the **publishable** key, which is a long string

   These are meant to be public, so it's fine that they end up in the website. Never use the **service_role** or **secret** key.

## Part 2: Netlify (the website), about 5 minutes

1. Go to **netlify.com** and sign up with GitHub.
2. Click **Add new project** (or **Add new site**), then **Import an existing project**, then **GitHub**.
   - If asked, allow Netlify to access the **Friscia** repository.
3. Pick **Friscia**. Netlify reads the build settings from `netlify.toml`, so leave them as they are.
4. Before deploying, open **Add environment variables** and add these two:

   | Key | Value |
   | --- | --- |
   | `VITE_SUPABASE_URL` | the Project URL from Part 1 |
   | `VITE_SUPABASE_ANON_KEY` | the anon / publishable key from Part 1 |

5. Click **Deploy**. After a minute or two you'll get an address like `https://something-random.netlify.app`.
   - To get a friendlier address, go to **Project configuration** (or **Site configuration**) → **Change name**, for example `yourcompany-pm.netlify.app`.
   - Your own domain (such as `pm.yourcompany.com`) can be added under **Domain management**.

If you add or change the environment variables after the first deploy, go to **Deploys** → **Trigger deploy** → **Deploy site** so the site picks them up.

**Published by drag and drop instead?** A site created by dropping a built zip on **app.netlify.com/drop** works the same, but it doesn't update itself when the code changes. To update it, drop a new build on the site's **Deploys** page. To switch to automatic updates later, use **Project configuration** → **Build & deploy** → **Link repository**, and add the two environment variables above.

## Part 3: First sign-in, about 3 minutes

1. Open your new site and click **Create an account**. Use the same email you put in `schema.sql`.
2. You'll see a yellow bar asking you to **link yourself**. Do that in **Settings**: it adds you to the directory so RFIs and submittals can be assigned to you.
3. Choose how to start:
   - **Start fresh**: click **New project**.
   - **Practice first**: **Settings** → **Load demo projects**. Remove them later with **Remove demo projects**.
   - **Bring in work from the single-user version**: in that version, go to **Settings** → **Export backup**. Then on the team site go to **Settings** → **Import from a backup file**.

## Part 4: Adding your team

1. Go to **Team**, enter their email, and click **Add to team**. Pick **Admin** only for people who should manage access.
2. Send them the site address. They click **Create an account** and use that same email.
3. They link themselves in **Settings** the same way you did, or you can add them in the directory with their email first, and the link happens automatically.

To **remove someone**, click **Remove** next to their email on the Team page. They lose access right away. You can also delete their login in Supabase under **Authentication** → **Users**.

If someone **forgets their password**, go to Supabase → **Authentication** → **Users**, find them, open the **⋯** menu and delete the user. Then have them click **Create an account** again with the same email. Their RFIs, logs and comments stay, because the work isn't tied to the login itself. Signed-in users can change their own password in **Settings**.

---

## What it costs

Both free plans cover a small team:

- **Supabase Free**: 500 MB of data (a very large number of RFIs and logs) and 1 GB of attachments. A free project **pauses after about a week with no activity**. You'll get an email, and one click in Supabase restores it. If you outgrow it or don't want pauses, **Pro is $25/month**.
- **Netlify Free**: plenty for an internal tool, and commercial use is allowed.

## Good to know

- **Backups**: Supabase's free plan doesn't include backups you can restore yourself. Download a copy now and then from **Settings** → **Export backup** (Pro includes daily backups).
- **Who can see what**: everyone on the Team list sees every project. Per-project permissions and outside access for subs and architects are on the roadmap.
- **Live updates**: when a teammate changes something, it shows up on your screen within a second or two, with no refresh needed.
- **Running the team version on your own computer** (developers): copy `.env.example` to `.env.local`, fill in the two values, then run `npm run dev`.
