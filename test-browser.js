import puppeteer from 'puppeteer';

export async function launchTestBrowser (options = {}) {
  const browser = await puppeteer.launch(options);

  try {
    const page = await browser.newPage();
    const userAgent = await page.evaluate(() => globalThis.navigator.userAgent);
    await page.setUserAgent(`${userAgent} DownpenTest/1.0`);
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
