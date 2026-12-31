# Downpen
> Export public CodePen Pens from Chrome or Firefox

The browser extension uses your existing CodePen session and CodePen's own
export controls. It does not ask for or store your password.

## Before you use Downpen

- **Downpen is an unofficial tool.** It is not affiliated with, endorsed by or
  supported by CodePen.
- **You use it at your own risk.** It is provided "as is", without warranty of
  any kind, and you are responsible for how you use it.

## Build and install the extension

1. Run `npm install`.
2. Run `npm run build:extensions`.
3. Load `extension/build/chrome` as an unpacked extension in
   `chrome://extensions` with Developer mode enabled, or load
   `extension/build/firefox/manifest.json` temporarily from
   `about:debugging#/runtime/this-firefox`.
4. Sign in to CodePen in that browser and open your profile or its public-Pens
   page. Downpen scans `/<username>/pens/public?grid_type=LIST`, clicks the
   listing's Next button after each page, and stops when the button is absent
   or disabled.
5. In Firefox, open Downpen from the toolbar for a quick popup, or open it from
   the sidebar menu for a persistent panel that stays open while you switch
   tabs. Chrome opens Downpen in the Side panel. Enter your CodePen username if
   it is not detected automatically, then choose **Start backup**. Starting
   from the Firefox toolbar popup opens a Downpen tab for the backup, so it
   continues if you switch away or the popup closes.

Pens are exported one at a time through CodePen's Export > Export ZIP controls.
On free accounts CodePen shows an ad with a countdown before each download;
Downpen waits for it to finish, so allow about 27 seconds per Pen. Downpen
shows an estimated time remaining, which adjusts as Pens finish.
ZIPs are saved inside your download location, in a folder named from **Folder
name** (default `downpen`) plus the date and time the backup started, such as
`downpen_2026_12_31_14-05`. Keep the Downpen tab or panel open until it reports
completion; closing it stops the backup. **Downpen opens a separate minimized
window, then opens and closes a CodePen tab in it for every Pen.** Leave that
window alone; it closes when the backup ends, and you can carry on browsing in
the meantime. A failed Pen or profile scan is tried up to three times. The
backup stops early if CodePen shows a browser check or three Pens in a row
fail. **Stop backup** prevents further exports after the
current download finishes.

The extension needs access to CodePen pages to read the public-Pens list and
operate the export controls. It uses the downloads permission to report when
each ZIP has finished. It does not access unrelated websites. The browser asks
for CodePen site access when you install or reload the extension; grant it in
the extension's site-access settings if prompted.

## Legacy CLI

The original Puppeteer downloader remains in `app.js`; it is separate from the
extension. Its legacy invocation is `node app.js "username" "password"`.

## Puppeteer test helper

For testing on sites you own or are authorized to test, `test-browser.js` launches
Puppeteer's bundled Chromium and appends an identifying `DownpenTest/1.0` marker
to Chromium's default User-Agent. It does not change the legacy downloader's
browser settings or hide automation.

```js
import { launchTestBrowser } from './test-browser.js';

const { browser, page } = await launchTestBrowser({ headless: true });
try {
  await page.goto('http://localhost:3000');
  // Run test interactions here.
} finally {
  await browser.close();
}
```

## Meta

This project is licensed under the MIT License
