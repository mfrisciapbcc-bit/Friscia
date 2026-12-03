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
   - **Scroll to the bottom and, on the line that starts `v_email`, replace `you@yourcompany.com` with the email you'll sign in with.** That makes you the first admin. (If you forget, the script stops and tells you; nothing is half-done.)
   - Click **Run**. You should see *Success. No rows returned.*
   - Then do Part 3 step 1 (create your account) soon. Until you do, the admin spot belongs to whoever signs up with that email first.
4. Let teammates create their own accounts:
   - Go to **Authentication** → **Sign In / Providers** → **Email**.
   - Turn **off** *Confirm email*, then **Save**.

   Supabase's built-in email only delivers to people on your Supabase account, so confirmation emails would never reach your team. With it off, the app takes people's word for their email, so what keeps strangers out is your Team list: only people you add there, or people you give your invite link to (Part 4), can see anything.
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
2. If you see a yellow bar asking you to **link yourself**, do that in **Settings**: it adds you to the directory so RFIs and submittals can be assigned to you. Also put your company's name in **Settings → Company**, spelled the same as in the directory: that is the company new people get filed under when they join.
3. Choose how to start:
   - **Start fresh**: click **New project**.
   - **Practice first**: **Settings** → **Load demo projects**. Remove them later with **Remove demo projects**.
   - **Bring in work from the single-user version**: in that version, go to **Settings** → **Export backup**. Then on the team site go to **Settings** → **Import from a backup file**.

## Part 4: Adding your team

**The easy way: one invite link.**

1. Go to **Team** and click **Turn on invite link**, then **Copy link**.
2. Send the link to your people (email, Teams, text).
3. Each person opens it, types their name, any email they like and a password, and they're in. Nothing for you to approve. They're added to your company in the directory and to every current project, so work can be assigned to them straight away. (For projects you create later, add them from that project's Directory.)

Treat the link like a key: **anyone who has it can get in and see every project.** Share it only with your own people. On the Team page you can see everyone who joined with it, and you can:

- **Reset link**: the old link stops working at once. People who already joined **stay in**, so this is not how you take someone's access away (see "remove someone" below).
- **Turn off**: nobody new can join until you turn it back on. A good habit once everyone has joined.

A link someone opened but didn't use is forgotten by their browser after an hour, so they may need to open it again.

**The careful way: add one email at a time.** On the Team page, use **Or add one person by email**. That person opens the site, clicks **Create an account**, and signs up with that same email. Use this for anyone you'd rather not send the link to. Ask them to sign up soon: until they do, that spot belongs to whoever signs up with the email first.

**Making someone an admin.** Admins can turn the invite link on and off, remove people, and make other admins. Once the person has created their account, click **Make admin** next to their name on the Team page. The app won't let you make someone an admin before they have an account, and it always keeps at least one admin. Only do it when you're sure the account is really theirs (ask them in person which email they signed up with).

To **remove someone**, click **Remove** next to their email on the Team page. They lose access right away, and if an invite link is on, the database resets it in the same step so they can't use the old one to come back. Copy the new link for anyone who still needs to join. You can also delete their login in Supabase under **Authentication** → **Users**.

If you set up your database before invite links existed, run the latest `supabase/schema.sql` in the Supabase SQL Editor once more. Paste it exactly as it is, with nothing to edit this time: it keeps all your data and your admins. (One exception: an admin spot you gave to an email that never created an account goes back to regular access. Make them an admin again from the Team page once they've signed up.)

If someone **forgets their password**, go to Supabase → **Authentication** → **Users**, find them, open the **⋯** menu and delete the user. Then have them click **Create an account** again with the same email, right away. Their RFIs, logs and comments stay, because the work isn't tied to the login itself. Signed-in users can change their own password in **Settings**.

If that person is an **admin**, click **Remove admin** for them on the Team page first, and make them an admin again after they've signed back up. Otherwise their admin spot sits open to whoever signs up with that email. If you are the only admin, do the delete and the new sign-up in one sitting.

---

## What it costs

Both free plans cover a small team:

- **Supabase Free**: 500 MB of data (a very large number of RFIs and logs) and 1 GB of attachments. A free project **pauses after about a week with no activity**. You'll get an email, and one click in Supabase restores it. If you outgrow it or don't want pauses, **Pro is $25/month**.
- **Netlify Free**: plenty for an internal tool, and commercial use is allowed.

## Good to know

- **Backups**: Supabase's free plan doesn't include backups you can restore yourself. Download a copy now and then from **Settings** → **Export backup** (Pro includes daily backups).
- **Who can see what**: everyone on the Team list sees every project. Per-project permissions and outside access for subs and architects are on the roadmap.
- **Emails aren't verified**: with "Confirm email" off, the app takes people's word for the email they sign up with. That's fine inside a team that trusts each other, but it means the invite link is the only lock on the door. Keep it inside the company.
- **Live updates**: when a teammate changes something, it shows up on your screen within a second or two, with no refresh needed.
- **Running the team version on your own computer** (developers): copy `.env.example` to `.env.local`, fill in the two values, then run `npm run dev`.
