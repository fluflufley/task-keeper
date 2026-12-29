# Task Keeper

A small personal task app: tasks with a **context** and a **status**, which you can **pin to one or more days**, seen through three views — **Tasks**, **Day** and **Calendar**. It's a static site (no build step) that stores data in **Firebase Firestore**, so it runs on GitHub Pages and syncs between your phone and computer.

## Features

- **Tasks view**: every task grouped by status (WIP → To do → Scheduled → Done), with status filters and search.
- **Day view**: what's pinned to a day, with a week strip to jump around. *Today* also shows **Carried over** (open tasks whose pinned days have all passed) and **Also in progress** (WIP tasks not pinned today), each with a one-tap **→ Today**.
- **Calendar view**: month grid with a **task panel** beside it (Unplanned / Open / All, search, quick add). Drag a task from the panel onto a day to pin it, between days to move it (hold **Alt/Ctrl** to pin it there *as well*), or back onto the panel to unpin it. Or tap a task in the panel and then tap days to pin it to several at once — this also works on phones, where the panel sits under the calendar. Click a day to open it in the Day view. The `«` button hides the panel.
- **Pin to several days**: in the task editor, tap as many days as you like on the mini calendar.
- **Contexts** (Home, Work, Computer, Errands… editable, with colours): a task can have **several contexts** (or none). The chip bar at the top filters *every* view to one context, showing every task that has it. New tasks take the selected context. In quick-add you can type `@phone @errands call the bank` (or `#phone #errands`; `@` and `#` are interchangeable) to set them inline.
- **Sub-contexts** (e.g. *Friends › Dana*): selecting **Friends** shows tasks for all friends; a second row then lets you narrow to one friend. Sub-contexts with no open tasks are hidden from that row (use **＋** to show them or create a new one), so you can keep many without clutter. Create them on the fly with `@friends/dana` (or `#friends/dana`) in quick-add, **＋ New** in the editor, or **Edit** → *Add under…*, which also has a one-click *Remove sub-contexts with no open tasks*.
- **Urgent**: flag a task as urgent (the **! Urgent** button in the editor, the status menu on any task, or type `!` in quick-add). Urgent tasks are highlighted in red and listed first everywhere; the Tasks view gathers open urgent tasks in an *Urgent* group at the top.
- **Statuses**: `To do`, `WIP`, `Scheduled`, `Done`. *Scheduled* means pinned to today or a later day: pinning a *To do* task to an upcoming day makes it *Scheduled*, and once all its pinned days are in the past (or you remove them) it goes back to *To do* automatically. Past pins are kept, so it still shows under *Carried over* on today.
- Undo for delete / done / unpin, offline support, dark mode, installable on your phone's home screen, JSON export/import (account menu, top right).
- Keyboard (desktop): `N` new task · `1` `2` `3` switch views · `T` today · `←` `→` previous/next day or month · `Ctrl/⌘+Enter` save in editor.

## Try it locally (no Firebase yet)

With `apiKey` empty in `firebase-config.js`, the app runs in **local mode** and keeps data in the browser.

```bash
cd task-keeper
python3 -m http.server 8000     # any static server works
# open http://localhost:8000
```

(Opening `index.html` straight from disk won't work — ES modules need a server.)

## Setup

### 1. Firebase (free Spark plan is plenty)

1. Go to <https://console.firebase.google.com> → **Create a project** (Analytics not needed).
2. **Project settings → General → Your apps → Add app → Web (`</>`)**. Give it a name; skip Firebase Hosting. Copy the `firebaseConfig` values into **`firebase-config.js`**.
3. **Build → Authentication → Get started → Sign-in method → Google → Enable**, pick a support email, Save.
4. **Build → Firestore Database → Create database** → *production mode* → choose a location close to you.
5. **Firestore → Rules** → replace the contents with **`firestore.rules`** from this repo → **Publish**.
   (Optional: use the commented-out variant to lock it to your own email address.)

### 2. GitHub Pages

1. Create a new GitHub repository (it can be private if your plan allows Pages on private repos; otherwise public is fine — the Firebase config isn't a secret, your data is protected by the rules + sign-in).
2. Push these files to the `main` branch:
   ```bash
   cd task-keeper
   git init && git add . && git commit -m "Task Keeper"
   git branch -M main
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
3. Repo **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)`** → Save.
4. After a minute the site is at `https://<you>.github.io/<repo>/`.

### 3. Allow your domain for sign-in

Firebase console → **Authentication → Settings → Authorized domains → Add domain** → `<you>.github.io`.

### 4. On your phone

Open the site and sign in with Google, then:
- **iPhone (Safari)**: Share → **Add to Home Screen**.
- **Android (Chrome)**: ⋮ menu → **Add to Home screen / Install app**.

## Alternative: Firebase Hosting

If you'd rather host on Firebase instead of GitHub Pages (`firebase.json` is included):

```bash
npm i -g firebase-tools
firebase login
firebase use --add            # pick your project
firebase deploy               # deploys hosting + firestore rules
```

## Data model

```
users/{uid}/tasks/{taskId}
  title: string
  notes: string
  status: "todo" | "wip" | "scheduled" | "done"
  contexts: string[]         // context ids ([] = none)
  pinnedDates: string[]      // ["2026-12-14", "2026-12-16"] — local dates
  urgent: boolean
  createdAt, updatedAt: number (ms)
  completedAt: number | null

users/{uid}/meta/settings
  contexts: [{ id, name, color, parent? }]   // parent = id of the context it sits under
```

## Files

| File | What it is |
|---|---|
| `index.html`, `styles.css` | Page shell and styling (responsive, light/dark) |
| `app.js` | Views, editor, interactions |
| `store.js` | Data model + local (browser) store |
| `firebase.js` | Google sign-in + Firestore store (SDK loaded from Google's CDN) |
| `firebase-config.js` | **Your Firebase config** and week-start preference |
| `firestore.rules` | Security rules — paste into the console |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support + home-screen install |

## Settings

- Week starts on Sunday. Change `WEEK_STARTS_ON` in `firebase-config.js` (`1` = Monday).

## Troubleshooting

- **`auth/unauthorized-domain`** — add your `github.io` domain under Authentication → Settings → Authorized domains.
- **"Permission denied"** toast — the Firestore rules weren't published, or you used the email-restricted rule with a different account.
- **Sign-in from the iPhone home-screen app doesn't complete** — the home-screen app keeps its own login, separate from Safari. Try once more (allow the pop-up); if it still fails, use the site in a normal Safari tab.
- **Changes don't show after a push** — GitHub Pages takes ~1 min; then reload (the service worker always fetches the newest files when online).
