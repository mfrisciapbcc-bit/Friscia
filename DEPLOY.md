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

## Turn on the assistant

Optional, about 15 minutes, no coding. The assistant is a chat panel that answers questions about your projects ("which RFIs are overdue on the library job?") and can make changes when asked. It runs on Claude, an AI service from a company called Anthropic, which you pay for by use.

You do three things: update the database, get an AI key from Anthropic, and add one small "function" to the Supabase project you already have. The function is the go-between: it keeps the AI key on Supabase's side, so the key never reaches anyone's browser, and it only answers people on your Team list.

Do this signed in to Groundwork as an **admin**. A short version of the same steps is on the **Team** page, under **Assistant**.

1. **Update the database.**
   - In Supabase, open your project, then **SQL Editor** in the left menu, then **New query**.
   - Open [`supabase/schema.sql`](supabase/schema.sql) from this repo and copy all of it into the editor. Paste it exactly as it is: there is nothing to edit this time.
   - Click **Run**. You should see *Success. No rows returned.* It keeps all your data and your admins.

2. **Get an AI key, and set a spending limit.**
   - Go to **console.anthropic.com** and create an account for your company.
   - Open **Settings** → **Billing** and add a payment method. Anthropic works on credit you buy in advance: $20 is plenty to start.
   - Open **Settings** → **Limits** and set a **monthly spending limit** you are comfortable with (for example $50). Anthropic stops answering when it is reached, so the bill can never surprise you.
   - Open **API keys**, click **Create key**, name it `groundwork`, and copy the key. It starts with `sk-ant-` and is shown only once. Treat it like a password: don't email it or paste it into a chat.

3. **Add the function to Supabase.**
   - In Groundwork, go to **Team** → **Assistant** → **How to set it up**, and click **Copy the function code**.
   - In Supabase, open **Edge Functions** in the left menu. Click **Deploy a new function**, then **Via Editor**.
   - The editor opens with some sample code in it. Select all of the sample, delete it, and paste what you copied.
   - In the **Function name** box, type exactly `assistant` (all lower case, nothing else). The name matters: the site looks for a function with this name.
   - Click **Deploy function** and wait until it says the function is deployed.

4. **Switch off "Verify JWT with legacy secret".**
   - Still in **Edge Functions**, click the **assistant** function, then open its **Details** tab (some versions of the dashboard call it **Settings**).
   - Turn **off** the switch named **Verify JWT with legacy secret**, then click **Save changes**.

   Why: that switch is an older way for Supabase to check who is calling, and your site signs people in the newer way, so with it left on nobody could get through; the function does the checking itself, by asking your database whether the person is on your Team list.

5. **Save the AI key as a secret.**
   - In **Edge Functions**, open **Secrets** (in the menu beside the list of functions).
   - Add a new secret. For the name, type exactly `ANTHROPIC_API_KEY`. For the value, paste the key from step 2, exactly as Anthropic showed it: no spaces, quotation marks or line breaks around it or inside it. (If you kept the key in an email or a document, copy it from the Anthropic console again instead; those can slip in curly quotes or hidden characters.)
   - Click **Save**. Supabase hides the value from then on; that is normal.

6. **Check it.**
   - Back in Groundwork, go to **Team** → **Assistant** and click **Check connection**.
   - It should say **The assistant is connected and working.** If it says anything else, it names what is missing and which step to go back to. Fix that and click **Check connection** again.

On the same panel you can then choose which AI model the assistant uses and how many requests each person may send a day, and see who has used it.

**What the assistant costs.** You pay Anthropic only for what your team asks; Supabase's free plan covers the function.

- On the default model (Claude Opus 5.5), an ordinary question costs **a few cents**: about 7¢. Ten people asking ten questions each on a working day comes to roughly $7 a day.
- The cheaper models cost less: Claude Sonnet 5.5 is about half (around 3¢ a question), and Claude Haiku 5.5 is under 1¢. Choose on the Team page; the change takes effect straight away.
- Long conversations, and questions that need a lot of project information, cost more than short ones.
- **The daily limit caps it.** Each person gets a set number of requests a day (300 unless you change it). One question usually takes two to six requests, because the assistant looks things up before it answers. When someone reaches the limit, the assistant tells them it starts again at midnight, Chicago time.
- The **monthly spending limit** you set at Anthropic in step 2 is the hard stop for the whole company.
- The Team page shows an estimate of what each person has used in the last 30 days. The real bill is in the Anthropic console.

**What gets sent.** When someone asks the assistant a question, the question and the project information needed to answer it are sent to Anthropic, the company that makes Claude. Nothing is sent while nobody is using the assistant.

**How to turn it off.**

- **For a while**: on the Team page, set the daily limit to **0** and save. The assistant tells people it is paused, and the Team page shows it as paused. Set the limit back to turn it on again.
- **For good**: in Supabase, open **Edge Functions** → **Secrets** and delete `ANTHROPIC_API_KEY`, or delete the **assistant** function itself. Either one stops it at once; the rest of Groundwork carries on as before. You can also delete the key in the Anthropic console, which makes it useless everywhere.

**If the Team page ever says the assistant function needs updating**, repeat steps 1 and 3: run the latest `schema.sql` again, then copy the code, open the **assistant** function in Supabase, replace the old code with the new, and deploy it again. Steps 4 and 5 stay as they are.

---

## What it costs

Both free plans cover a small team (the assistant, if you turn it on, is paid for separately by use: see "Turn on the assistant" above):

- **Supabase Free**: 500 MB of data (a very large number of RFIs and logs) and 1 GB of files (attachments, photos and drawing PDFs). Photos are shrunk to about 0.5 to 1 MB each before upload, so that is roughly 1,000 photos plus a few drawing sets; the Pro plan's 100 GB is far more than a team needs. A free project **pauses after about a week with no activity**. You'll get an email, and one click in Supabase restores it. If you outgrow it or don't want pauses, **Pro is $25/month**.
- **Netlify Free**: plenty for an internal tool, and commercial use is allowed.

## Good to know

- **Backups**: Supabase's free plan doesn't include backups you can restore yourself. Download a copy now and then from **Settings** → **Export backup** (Pro includes daily backups). The backup holds your project data and points to your files; the files themselves (attachments, photos, drawing PDFs) stay in Supabase storage. Deleting a project keeps its files there, so restoring a backup brings everything back.
- **Who can see what**: everyone on the Team list sees every project. Per-project permissions and outside access for subs and architects are on the roadmap.
- **Emails aren't verified**: with "Confirm email" off, the app takes people's word for the email they sign up with. That's fine inside a team that trusts each other, but it means the invite link is the only lock on the door. Keep it inside the company.
- **Live updates**: when a teammate changes something, it shows up on your screen within a second or two, with no refresh needed.
- **Running the team version on your own computer** (developers): copy `.env.example` to `.env.local`, fill in the two values, then run `npm run dev`.
