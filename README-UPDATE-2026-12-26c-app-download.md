# AlignTraits backend update, 26 December 2026: the app on your website, and news

On top of the app feedback update of the same day. Upload the `src` folder at the root of the Backend repository
and push. Railway redeploys by itself. No database steps. Push this first, then the website, then the app.

## What it does

1. **The Android app on the website.** Super admins put up a new .apk in Admin, Website, Android app. The server
   checks it first: the AlignTraits app, newer than the last one, signed with the permanent key and not changed since.
   A file that fails is not kept. The first file that goes live sets the key for all later ones.
2. **News.** A story you approve now always shows for at least 14 days, and the latest approved comes first. Before,
   a story whose own date was over 30 days old stayed hidden after you approved it.
3. **Key dates.** A registration that is already open still shows in "Next up" until it closes. Before, it
   disappeared the moment it opened. Only the one that closes first, so it never hides the coming dates.

## One set up on Railway: the bucket that keeps the app files

The website update works without it. Only putting up an app file needs it.

1. Open your Railway project. **Create**, then **Bucket**. Name it `app-files`. Pick the region closest to your backend.
2. Open the bucket, tab **Credentials**. Keep it open. Never send these to anyone, or put them in a chat or in code.
3. Open the **Backend** service, tab **Variables**, and add these five, copied from the bucket:
   `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `REGION`, `ENDPOINT`
4. Deploy. In Admin, Website, Android app, the box "Drop the .apk file here" appears.

The bucket is private. Students get a link that works for one hour. Railway charges $0.015 for each GB a month, and
nothing for downloads from the bucket.

New tables, made by themselves: app_releases, app_settings, app_installs.
