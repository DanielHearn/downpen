const api = globalThis.browser ?? globalThis.chrome;
const params = new URLSearchParams(location.search);
const username = params.get('username');
const intro = document.querySelector('#intro');
const status = document.querySelector('#status');
const progress = document.querySelector('#progress');
const results = document.querySelector('#results');
const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const maxProfilePages = 500;
const tabLoadTimeout = 30000;
const profileRenderTimeout = 20000;
const codePenHosts = new Set(['codepen.io', 'www.codepen.io']);
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const publicPensUrl =
  `https://codepen.io/${encodeURIComponent(username || '')}/pens/public?grid_type=LIST`;

let stopRequested = false;
const knownTabUrls = new Map();
const backgroundTabIds = new Set();
const managerTabIdPromise = api.tabs.getCurrent().then(tab => tab?.id);
let backupRunning = false;
let preferredActiveTabId;

api.tabs.onCreated.addListener(handleTabCreated);
api.tabs.onActivated.addListener(handleTabActivated);

function handleTabCreated (tab) {
  managerTabIdPromise
    .then(managerTabId => {
      if (tab.openerTabId === managerTabId || backgroundTabIds.has(tab.openerTabId)) {
        backgroundTabIds.add(tab.id);
      }
    })
    .catch(error => {
      console.error('Could not identify a newly opened backup tab.', error);
    });
}

async function handleTabActivated ({ tabId }) {
  let tab;

  try {
    tab = await api.tabs.get(tabId);
  } catch (error) {
    console.error('Could not inspect an activated tab while a backup is running.', error);
  }

  const managerTabId = await managerTabIdPromise;
  const isBackgroundTab = backgroundTabIds.has(tabId)
    || tab?.openerTabId === managerTabId
    || backgroundTabIds.has(tab?.openerTabId);

  if (!isBackgroundTab) {
    preferredActiveTabId = tabId;
    return;
  }
  if (!backupRunning || preferredActiveTabId === undefined) return;

  api.tabs.update(preferredActiveTabId, { active: true }).catch(error => {
    console.error('Could not restore the previously active tab after a backup tab gained focus.', error);
  });
}

intro.textContent = username
  ? `This will export the public Pens for @${username} using your current CodePen session.`
  : 'No CodePen username was provided. Close this tab and open Downpen from a profile page.';

startButton.disabled = !username;

startButton.addEventListener('click', runBackup);
stopButton.addEventListener('click', () => {
  stopRequested = true;
  stopButton.disabled = true;
  status.textContent = 'Stopping before the next export; the current download will finish…';
});

function setStatus (text) {
  status.textContent = text;
}

function getErrorMessage (error) {
  return error instanceof Error ? error.message : String(error);
}

function addResult (text) {
  const item = document.createElement('li');
  item.textContent = text;
  results.prepend(item);
}

async function executeInTab ({
  tabId,
  func,
  args = [],
  knownUrl,
  frameId,
  allFrames = false
}) {
  try {
    const target = { tabId };

    if (frameId !== undefined) target.frameIds = [frameId];
    if (allFrames) {
      delete target.frameIds;
      target.allFrames = true;
    }

    const results = await api.scripting.executeScript({ target, func, args });
    return allFrames ? results : results[0]?.result;
  } catch (error) {
    const errorMessage = getErrorMessage(error);

    if (errorMessage.includes('Missing host permission')) {
      const tab = await api.tabs.get(tabId).catch(() => undefined);
      let origin = 'the CodePen page';

      try {
        const tabOrigin = tab?.url ? new URL(tab.url).origin : 'null';
        const fallbackUrl = knownUrl || knownTabUrls.get(tabId);
        origin = tabOrigin !== 'null' ? tabOrigin : new URL(fallbackUrl).origin;
      } catch {
        origin = 'the CodePen page (tab URL unavailable)';
      }

      throw new Error(
        `Firefox denied script access to ${origin}. Check Downpen's CodePen site permission in about:addons. Browser error: ${errorMessage}`
      );
    }

    throw error;
  }
}

function isCodePenUrl (url) {
  return typeof url === 'string' && url.startsWith('https://');
}

async function waitForTabComplete (tabId, expectedUrl, timeout = tabLoadTimeout) {
  if (!isCodePenUrl(expectedUrl)) {
    throw new Error('Cannot wait for the CodePen tab: its expected URL was not provided.');
  }

  const expectedOrigin = new URL(expectedUrl).origin;
  const expectedHost = new URL(expectedUrl).hostname;
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const tab = await api.tabs.get(tabId);

    if (tab.status === 'complete' && tab.url) {
      try {
        const currentUrl = new URL(tab.url);
        const sameCodePenSite = codePenHosts.has(expectedHost)
          && codePenHosts.has(currentUrl.hostname);

        if (currentUrl.origin === expectedOrigin || sameCodePenSite) return tab;
      } catch {
        // Continue waiting while the browser is on an intermediate URL.
      }
    }

    await sleep(250);
  }

  throw new Error(`Timed out waiting for ${expectedOrigin} to finish loading.`);
}

function inspectProfilePage (expectedUsername) {
  // Injected functions are serialized, so they must not depend on outer helpers.
  const listingSelectors = [
    '.profile-grid-pens tr .title a[href]',
    '.profile-grid-pens a[href]',
    'table a[href]'
  ];
  const listingLinks = Array.from(
    document.querySelectorAll(listingSelectors.join(', '))
  );
  const candidateLinks = listingLinks.length > 0
    ? listingLinks
    : Array.from(document.querySelectorAll('a[href]'));
  const links = candidateLinks
    .map(link => {
      try {
        const url = new URL(link.href);
        const parts = url.pathname.split('/').filter(Boolean);
        const penIndex = parts.findIndex(part => part.toLowerCase() === 'pen');

        if (
          !['codepen.io', 'www.codepen.io'].includes(url.hostname)
          || penIndex === -1
          || !parts[penIndex + 1]
        ) {
          return null;
        }

        const profileName = penIndex > 0 ? parts[penIndex - 1] : null;
        if (
          profileName
          && profileName.toLowerCase() !== expectedUsername.toLowerCase()
        ) {
          return null;
        }

        return url.href;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const nextSelectors = [
    'a[rel~="next"]',
    '[aria-label*="next" i]',
    '[title*="next" i]',
    'a[class*="next" i]',
    'button[class*="next" i]'
  ];
  const next = document.querySelector('[data-direction="next"]')
    || document.querySelector(nextSelectors.join(', '))
    || Array.from(document.querySelectorAll('button, a')).find(element => {
      const label = element.textContent.trim().toLowerCase();
      return ['next', '›', '»', '→', '>'].includes(label);
    });
  const disabled = !next
    || next.disabled
    || next.getAttribute('aria-disabled') === 'true'
    || next.classList.contains('disabled')
    || next.closest('.disabled, [aria-disabled="true"]');

  return {
    url: location.href,
    title: document.title,
    links,
    candidateCount: candidateLinks.length,
    candidateSamples: candidateLinks.slice(0, 8).map(link => link.href),
    hasNext: Boolean(next && !disabled)
  };
}

async function collectProfilePens (tabId) {
  const links = new Set();
  const visitedPages = new Set();

  for (let pageNumber = 1; pageNumber <= maxProfilePages; pageNumber++) {
    if (stopRequested) return Array.from(links);

    const expectedUrl = knownTabUrls.get(tabId);
    await waitForTabComplete(tabId, expectedUrl);
    const page = await waitForProfilePage(tabId, expectedUrl);

    if (!page) throw new Error('Could not read the public-pens page.');

    const pageSignature = `${page.url}|${page.links.join('|')}`;
    if (visitedPages.has(pageSignature)) {
      throw new Error(`Profile pagination stopped advancing at page ${pageNumber}.`);
    }
    visitedPages.add(pageSignature);
    page.links.forEach(link => links.add(link));

    if (!page.hasNext) return Array.from(links);

    await executeInTab({
      tabId,
      func: clickNextPage,
      knownUrl: page.url,
      frameId: page.frameId
    });

    const currentPage = await waitForProfilePage(tabId, page.url, pageSignature);
    knownTabUrls.set(tabId, currentPage.url);
  }

  if (visitedPages.size >= maxProfilePages) {
    throw new Error(`Stopped at the safety limit of ${maxProfilePages} profile pages.`);
  }
  return Array.from(links);
}

async function waitForProfilePage (tabId, expectedUrl, previousSignature) {
  const deadline = Date.now() + profileRenderTimeout;
  let latestPage;
  let lastError;

  while (Date.now() < deadline && !stopRequested) {
    try {
      const frameResults = await executeInTab({
        tabId,
        func: inspectProfilePage,
        args: [username],
        knownUrl: expectedUrl,
        allFrames: true
      });
      const pages = frameResults
        .filter(frame => frame.result && typeof frame.result === 'object')
        .map(frame => ({ ...frame.result, frameId: frame.frameId }));

      latestPage = selectBestProfilePage(pages);
      if (latestPage) {
        const signature = `${latestPage.url}|${latestPage.links.join('|')}`;
        const pageChanged = previousSignature === undefined || signature !== previousSignature;
        if (pageChanged && latestPage.links.length > 0) return latestPage;
      }
    } catch (error) {
      lastError = error;
    }

    await sleep(500);
  }

  if (stopRequested) {
    return latestPage || { url: expectedUrl, links: [], hasNext: false };
  }
  if (lastError && !latestPage) {
    throw new Error(`Could not read the public-Pens page: ${getErrorMessage(lastError)}`);
  }

  const title = latestPage?.title || expectedUrl;
  const samples = latestPage?.candidateSamples?.length
    ? ` Sample links: ${latestPage.candidateSamples.join(', ')}`
    : ' No Pen links were present in the main document or its frames.';
  throw new Error(
    `Timed out waiting for Pen links to render on ${title} (${latestPage?.candidateCount || 0} candidate links).${samples}`
  );
}

function selectBestProfilePage (pages) {
  return pages.reduce((best, page) => {
    if (!best || page.links.length > best.links.length) return page;
    if (page.hasNext && !best.hasNext) return page;
    return best;
  }, null);
}

function clickNextPage () {
  // This function is injected into the listing frame and must remain self-contained.
  const nextSelectors = [
    '[data-direction="next"]',
    'a[rel~="next"]',
    '[aria-label*="next" i]',
    '[title*="next" i]',
    'a[class*="next" i]',
    'button[class*="next" i]'
  ];
  const next = document.querySelector(nextSelectors.join(', '))
    || Array.from(document.querySelectorAll('button, a')).find(element => {
      const label = element.textContent.trim().toLowerCase();
      return ['next', '›', '»', '→', '>'].includes(label);
    });
  const isDisabled = !next
    || next.disabled
    || next.getAttribute('aria-disabled') === 'true'
    || next.classList.contains('disabled')
    || next.closest('.disabled, [aria-disabled="true"]');

  if (isDisabled) {
    throw new Error('Next profile page control is no longer available.');
  }

  next.click();
  return true;
}

async function startPenExport (tabId) {
  return executeInTab({
    tabId,
    func: async () => {
      const findExportButton = () => Array.from(
        document.querySelectorAll('button')
      ).find(button => button.textContent.includes('Export'));
      const waitForElement = async (findElement, timeout = 15000) => {
        const deadline = Date.now() + timeout;

        while (Date.now() < deadline) {
          const element = findElement();
          if (element) return element;
          await new Promise(resolve => setTimeout(resolve, 250));
        }

        return null;
      };

      const exportButton = await waitForElement(findExportButton);
      if (!exportButton) throw new Error('Export button was not found.');
      exportButton.click();

      const zipButton = await waitForElement(
        () => document.querySelector('[data-test-id="export-zip"]')
      );
      if (!zipButton) throw new Error('Export ZIP option was not found.');
      zipButton.click();
      return true;
    }
  });
}

async function closeTab (tabId, label) {
  try {
    await api.tabs.remove(tabId);
  } catch (error) {
    const message = `Could not close ${label} tab: ${getErrorMessage(error)}`;
    console.error(message, error);
    addResult(message);
  }
}

async function waitForDownload (tabId, penUrl, startedAt, timeout = 180000) {
  const startDeadline = Date.now() + 30000;
  const penPath = new URL(penUrl).pathname;
  let download;

  while (Date.now() < startDeadline) {
    const items = await api.downloads.search({
      startedAfter: new Date(startedAt - 1000).toISOString()
    });

    download = items.find(item => {
      const recent = Date.parse(item.startTime) >= startedAt - 1000;
      const fromTab = item.tabId === tabId;
      let fromPen = false;

      if (item.referrer) {
        try {
          fromPen = new URL(item.referrer).pathname === penPath;
        } catch {
          fromPen = false;
        }
      }

      return recent && (fromTab || fromPen);
    });

    if (download) break;
    await sleep(500);
  }

  if (!download) throw new Error('No browser download started.');
  if (download.state === 'interrupted') {
    throw new Error(`Browser download interrupted: ${download.error || 'unknown error'}.`);
  }
  if (download.state === 'complete') return download.filename;

  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const [current] = await api.downloads.search({ id: download.id });

    if (!current) throw new Error('Could not find the browser download.');
    if (current.state === 'complete') return current.filename;
    if (current.state === 'interrupted') {
      throw new Error(`Browser download interrupted: ${current.error || 'unknown error'}.`);
    }
    await sleep(1000);
  }

  throw new Error('Timed out waiting for the browser download to finish.');
}

async function runBackup () {
  startButton.disabled = true;
  stopButton.disabled = false;
  progress.hidden = false;
  progress.removeAttribute('value');
  stopRequested = false;
  let profileTab;
  let completed = 0;
  let failed = 0;

  try {
    const [activeTab] = await api.tabs.query({ active: true, currentWindow: true });
    preferredActiveTabId = activeTab?.id;
    backupRunning = true;

    setStatus('Opening the public-pens page in a background tab…');
    profileTab = await createBackgroundTab(publicPensUrl);

    setStatus('Scanning profile pages…');
    const pens = await collectProfilePens(profileTab.id);

    if (stopRequested) {
      setStatus('Backup stopped before starting any exports.');
      return;
    }
    if (pens.length === 0) {
      throw new Error('The public-Pens list was empty; no backup was started.');
    }

    progress.max = pens.length;
    progress.value = 0;

    for (const [index, penUrl] of pens.entries()) {
      if (stopRequested) break;

      const result = await exportPen(penUrl, index + 1, pens.length);
      if (result.success) {
        completed++;
        addResult(`Downloaded ${result.penId}: ${result.filename}`);
      } else {
        failed++;
        addResult(`Failed ${result.penId}: ${result.error}`);
      }

      progress.value = index + 1;
    }

    const stopped = stopRequested ? ' Stopped by user.' : '';
    setStatus(`Finished: ${completed} downloaded, ${failed} failed.${stopped}`);
  } catch (error) {
    setStatus(`Backup could not continue: ${getErrorMessage(error)}`);
  } finally {
    if (profileTab?.id !== undefined) await closeTab(profileTab.id, 'profile');
    backupRunning = false;
    stopButton.disabled = true;
    startButton.disabled = false;
  }
}

async function createBackgroundTab (url) {
  const tab = await api.tabs.create({ url, active: false });
  backgroundTabIds.add(tab.id);
  knownTabUrls.set(tab.id, url);
  return tab;
}

async function exportPen (penUrl, index, total) {
  const penId = new URL(penUrl).pathname.split('/').filter(Boolean).pop();
  let penTab;

  try {
    setStatus(`Exporting Pen ${index} of ${total}…`);
    penTab = await createBackgroundTab(penUrl);
    await waitForTabComplete(penTab.id, penUrl);
    const startedAt = Date.now();
    await startPenExport(penTab.id);
    const filename = await waitForDownload(penTab.id, penUrl, startedAt);

    return { success: true, penId, filename };
  } catch (error) {
    return { success: false, penId, error: getErrorMessage(error) };
  } finally {
    if (penTab?.id !== undefined) {
      await closeTab(penTab.id, `Pen ${penId}`);
    }
  }
}
