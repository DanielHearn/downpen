# Downpen
> Export public CodePen Pens from Chrome or Firefox

The browser extension uses your existing CodePen session and CodePen's own
export controls. It does not ask for or store your password.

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
5. Click Downpen, choose **Continue**, then choose **Start backup**. The backup
   manager and CodePen pages open in background tabs, so your current tab stays
   in front; switch to the manager tab if you want to monitor progress.

Pens are exported one at a time through CodePen's Export > Export ZIP controls.
Downloads use the browser's normal download location and settings. Keep the
backup tab open until it reports completion. **Stop backup** prevents further
exports after the current download finishes.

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
