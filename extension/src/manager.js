const api = globalThis.browser ?? globalThis.chrome;
let username;
const intro = document.querySelector('#intro');
const status = document.querySelector('#status');
const usernameInput = document.querySelector('#username');
const folderInput = document.querySelector('#folder');
const estimate = document.querySelector('#estimate');
const progress = document.querySelector('#progress');
const results = document.querySelector('#results');
const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const maxProfilePages = 500;
const tabLoadTimeout = 30000;
const profileRenderTimeout = 20000;
const codePenHosts = new Set(['codepen.io', 'www.codepen.io']);
const maxAttempts = 3;
const retryDelay = 5000;
const maxConsecutiveFailures = 3;
// Starting guess per Pen, mostly CodePen's download countdown.
const expectedPenSeconds = 27;
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const pageParameters = new URLSearchParams(location.search);
const isToolbarPopup = pageParameters.get('popup') === '1';
const shouldStartBackup = pageParameters.get('start') === '1';
let backupLaunching = false;

let stopRequested = false;
const knownTabUrls = new Map();
let workerWindowId;
let backupRunning = false;

// Do not leave the minimized window behind if Downpen is closed mid-backup.
window.addEventListener('pagehide', closeWorkerWindow);

// Only Chrome lets an extension rename a download that a page started.
const canRenameDownloads = Boolean(api.downloads.onDeterminingFilename);
folderInput.value = localStorage.getItem('folder') ?? 'downpen';
folderInput.addEventListener('input', () => {
  localStorage.setItem('folder', folderInput.value);
});

function getDownloadFolder () {
  return folderInput.value
    .split(/[\\/]+/)
    .map(part => part.replace(/[<>:"|?*]/g, '').replace(/^[\s.]+|[\s.]+$/g, ''))
    .filter(Boolean)
    .join('/');
}

// Same yyyy_mm_dd_HH-MM format as the command-line downloader, in local time.
function formatStartTime (date) {
  const pad = number => String(number).padStart(2, '0');
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())];
  return `${day.join('_')}_${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

let runFolder;

function chooseDownloadPath (item, suggest) {
  const isPenExport = [item.url, item.finalUrl]
    .some(url => url?.includes('/pen/export/'));

  if (isPenExport) {
    const name = item.filename.split(/[\\/]/).pop();
    suggest({ filename: `${runFolder}/${name}`, conflictAction: 'uniquify' });
  } else {
    suggest();
  }
}

startButton.addEventListener('click', runBackup);
stopButton.addEventListener('click', () => {
  stopRequested = true;
  stopButton.disabled = true;
  status.textContent = 'Stopping before the next export; the current download will finish…';
});

usernameInput.addEventListener('input', () => {
  username = usernameInput.value.trim();
  startButton.disabled = !username || backupRunning;

  if (username) {
    intro.textContent = `Export the public Pens for @${username} using your current CodePen session.`;
    setStatus('Ready to scan the public-Pens list.');
  } else {
    intro.textContent = 'Enter your CodePen username to prepare a backup.';
  }
});

initializePopup();

async function initializePopup () {
  startButton.disabled = true;
  setStatus('Checking the active tab…');

  const requestedUsername = pageParameters.get('username')?.trim();
  if (requestedUsername) {
    username = requestedUsername;
    usernameInput.value = username;
    intro.textContent = `Export the public Pens for @${username} using your current CodePen session.`;
    setStatus(shouldStartBackup
      ? 'Starting backup in this tab…'
      : 'Ready to scan the public-Pens list.');
    startButton.disabled = false;

    if (shouldStartBackup) {
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete('start');
      history.replaceState(null, '', cleanUrl);
      await runBackup();
    }
    return;
  }

  try {
    const [activeTab] = await api.tabs.query({ active: true, currentWindow: true });
    const profileUrl = activeTab?.url ? new URL(activeTab.url) : null;
    const match = profileUrl && codePenHosts.has(profileUrl.hostname)
      ? profileUrl.pathname.match(/^\/([^/]+)\/?(?:pens(?:\/public)?\/?)?$/)
      : null;

    if (!match) {
      intro.textContent = 'Enter your CodePen username. You can open Downpen from any tab.';
      setStatus('Waiting for a username.');
      startButton.disabled = !usernameInput.value.trim();
      return;
    }

    username = match[1];
    usernameInput.value = username;
    intro.textContent = `Export the public Pens for @${username} using your current CodePen session.`;
    setStatus('Ready to scan the public-Pens list.');
    startButton.disabled = false;
  } catch (error) {
    intro.textContent = 'Enter your CodePen username to prepare a backup.';
    setStatus(`Could not detect the active profile: ${getErrorMessage(error)}`);
    startButton.disabled = !usernameInput.value.trim();
  }
}

function setStatus (text) {
  status.textContent = text;
}

function getErrorMessage (error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('No tab with id')
    ? 'The CodePen tab was closed before the step finished.'
    : message;
}

// An error that would affect every Pen, so retrying or carrying on is pointless.
class BlockedError extends Error {}

// Runs task up to maxAttempts times, waiting longer before each retry.
async function withRetries (description, task) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (error instanceof BlockedError || attempt >= maxAttempts || stopRequested) {
        throw error;
      }

      const delay = retryDelay * attempt;
      setStatus(`${description} failed: ${getErrorMessage(error)} Retrying in ${delay / 1000}s (attempt ${attempt + 1} of ${maxAttempts})…`);

      const retryAt = Date.now() + delay;
      while (Date.now() < retryAt && !stopRequested) await sleep(250);
      if (stopRequested) throw error;

      setStatus(`${description}: attempt ${attempt + 1} of ${maxAttempts}…`);
    }
  }
}

function assertNotBlocked (tab) {
  if (tab.title?.startsWith('Just a moment')) {
    throw new BlockedError('CodePen is showing a browser check. Open codepen.io, complete the check, then start the backup again.');
  }
}

function formatDuration (totalSeconds) {
  const seconds = Math.ceil(totalSeconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;

  if (hours) return `${hours}h ${minutes}m ${seconds % 60}s`;
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

// Counts down every second and corrects itself from the Pens finished so far.
function startEstimate (total) {
  const startedAt = Date.now();
  let penStartedAt = startedAt;
  let done = 0;

  const render = () => {
    // The starting guess counts as one sample, so one odd Pen cannot swing it.
    const average = (expectedPenSeconds + (penStartedAt - startedAt) / 1000) / (done + 1);
    const current = Math.max(average - (Date.now() - penStartedAt) / 1000, 0);
    const remaining = current + average * Math.max(total - done - 1, 0);
    estimate.textContent = `Estimated time remaining: about ${formatDuration(remaining)} (a guess based on about ${Math.round(average)}s per Pen)`;
  };

  render();
  estimate.hidden = false;
  const timer = setInterval(render, 1000);

  return {
    penFinished () {
      done++;
      penStartedAt = Date.now();
      render();
    },
    stop () {
      clearInterval(timer);
      estimate.hidden = true;
    }
  };
}

function addResult (text) {
  const item = document.createElement('li');
  item.textContent = text;
  if (/^(Failed|Could not)/.test(text)) item.className = 'failed';
  results.prepend(item);
}

async function executeInTab ({
  tabId,
  func,
  args = [],
  knownUrl,
  frameId,
  allFrames = false,
  world
}) {
  try {
    const target = { tabId };

    if (frameId !== undefined) target.frameIds = [frameId];
    if (allFrames) {
      delete target.frameIds;
      target.allFrames = true;
    }

    const injection = { target, func, args };
    if (world) injection.world = world;
    const results = await api.scripting.executeScript(injection);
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
    assertNotBlocked(tab);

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

    const clicked = await executeInTab({
      tabId,
      func: clickNextPage,
      knownUrl: page.url,
      frameId: page.frameId
    });
    if (!clicked) throw new Error('Next profile page control is no longer available.');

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
  const isDisabled = !next
    || next.disabled
    || next.getAttribute('aria-disabled') === 'true'
    || next.classList.contains('disabled')
    || next.closest('.disabled, [aria-disabled="true"]');

  if (isDisabled) return false;

  next.click();
  return true;
}

async function startPenExport (tabId) {
  const result = await executeInTab({
    tabId,
    args: [canRenameDownloads],
    func: async clickLink => {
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
      if (!exportButton) {
        return { error: `Export button was not found on "${document.title}".` };
      }
      exportButton.click();

      const zipButton = await waitForElement(
        () => document.querySelector('[data-test-id="export-zip"]')
      );
      if (!zipButton) return { error: 'Export ZIP option was not found.' };
      zipButton.click();

      // Free accounts see an ad with a countdown before the link appears.
      const downloadLink = await waitForElement(
        () => document.querySelector('a[data-test-id="export-ad-modal-download"][href]')
          || document.querySelector('a[href*="/pen/export/"]'),
        90000
      );
      if (!downloadLink) return { error: 'CodePen did not offer a ZIP download link.' };
      if (clickLink) {
        // A new-tab link would be popup-blocked for a scripted click.
        downloadLink.target = '_self';
        downloadLink.click();
      }
      return { url: downloadLink.href };
    }
  });

  if (!result?.url) {
    throw new Error(result?.error || 'The Pen page closed or changed during the export.');
  }
  return result.url;
}

async function closeTab (tabId, label) {
  try {
    await api.tabs.remove(tabId);
  } catch (error) {
    if (error.message?.includes('No tab with id')) return;
    const message = `Could not close ${label} tab: ${getErrorMessage(error)}`;
    console.error(message, error);
    addResult(message);
  }
}

async function findDownload (zipUrl, startedAt, timeout = 30000) {
  const deadline = Date.now() + timeout;
  const zipPath = new URL(zipUrl).pathname;

  while (Date.now() < deadline) {
    const items = await api.downloads.search({
      startedAfter: new Date(startedAt - 1000).toISOString()
    });
    const download = items.find(item => [item.url, item.finalUrl]
      .some(url => url && new URL(url).pathname === zipPath));

    if (download) return download.id;
    await sleep(500);
  }

  throw new Error('No browser download started.');
}

async function waitForDownload (downloadId, timeout = 180000) {
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const [download] = await api.downloads.search({ id: downloadId });

    if (!download) throw new Error('Could not find the browser download.');
    if (download.state === 'interrupted') {
      throw new Error(`Browser download interrupted: ${download.error || 'unknown error'}.`);
    }
    if (download.state === 'complete') {
      if (!download.filename.toLowerCase().endsWith('.zip')) {
        throw new Error(`CodePen did not return a ZIP file (saved ${download.filename}).`);
      }
      return download.filename;
    }
    await sleep(1000);
  }

  // Stop the stalled download so that a retry does not leave two copies.
  await api.downloads.cancel(downloadId).catch(() => {});
  throw new Error('Timed out waiting for the browser download to finish.');
}

// Runs as the Pen page itself, so CodePen treats the request as its own.
async function fetchZipInPage (url) {
  try {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) return { error: `CodePen refused the download (HTTP ${response.status}).` };

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      return { error: 'CodePen did not return a ZIP file.' };
    }

    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const disposition = response.headers.get('content-disposition') || '';
    return { data: btoa(binary), name: disposition.match(/filename="?([^";]+)/)?.[1] };
  } catch (error) {
    return { error: `Could not fetch the ZIP: ${error.message}` };
  }
}

// Used where downloads cannot be renamed (Firefox): fetch the ZIP, then save it
// under the folder we want.
async function saveZip (tabId, zipUrl, penId) {
  const zip = await executeInTab({
    tabId,
    func: fetchZipInPage,
    args: [zipUrl],
    world: 'MAIN'
  });
  if (!zip?.data) throw new Error(zip?.error || 'The Pen page closed before the ZIP was fetched.');

  const bytes = Uint8Array.from(atob(zip.data), character => character.charCodeAt(0));
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const name = (zip.name || `${penId}.zip`).replace(/[\\/<>:"|?*]/g, '-').replace(/^\.+/, '');

  try {
    const downloadId = await api.downloads.download({
      url: blobUrl,
      filename: `${runFolder}/${name}`,
      conflictAction: 'uniquify',
      saveAs: false
    });
    return await waitForDownload(downloadId);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function runBackup () {
  username = usernameInput.value.trim();
  if (!username) {
    setStatus('Enter your CodePen username before starting.');
    usernameInput.focus();
    return;
  }

  if (isToolbarPopup) {
    if (backupLaunching) return;
    backupLaunching = true;
    startButton.disabled = true;
    setStatus('Opening a Downpen tab so the backup can continue in the background…');

    try {
      const backupUrl = new URL(api.runtime.getURL('manager.html'));
      backupUrl.searchParams.set('username', username);
      backupUrl.searchParams.set('start', '1');
      await api.tabs.create({ url: backupUrl.href, active: true });
    } catch (error) {
      backupLaunching = false;
      startButton.disabled = false;
      setStatus(`Could not open a backup tab: ${getErrorMessage(error)}`);
    }
    return;
  }

  startButton.disabled = true;
  stopButton.disabled = false;
  usernameInput.disabled = true;
  folderInput.disabled = true;
  runFolder = [getDownloadFolder(), formatStartTime(new Date())]
    .filter(Boolean)
    .join('_');
  if (canRenameDownloads) {
    api.downloads.onDeterminingFilename.addListener(chooseDownloadPath);
  }
  progress.hidden = false;
  progress.removeAttribute('value');
  stopRequested = false;
  let consecutiveFailures = 0;
  let countdown;
  let completed = 0;
  let failed = 0;

  try {
    backupRunning = true;

    const pens = await withRetries('Scanning profile pages', async () => {
      setStatus('Scanning profile pages…');
      const tab = await createBackgroundTab(getPublicPensUrl(username));

      try {
        return await collectProfilePens(tab.id);
      } finally {
        await closeTab(tab.id, 'profile');
      }
    });

    if (stopRequested) {
      setStatus('Backup stopped before starting any exports.');
      return;
    }
    if (pens.length === 0) {
      throw new Error('The public-Pens list was empty; no backup was started.');
    }

    progress.max = pens.length;
    progress.value = 0;
    countdown = startEstimate(pens.length);

    for (const [index, penUrl] of pens.entries()) {
      if (stopRequested) break;

      const result = await exportPen(penUrl, index + 1, pens.length);
      if (result.success) {
        consecutiveFailures = 0;
        completed++;
        addResult(`Downloaded ${result.penId}: ${result.filename.split(/[\\/]/).pop()}`);
      } else {
        failed++;
        consecutiveFailures++;
        addResult(`Failed ${result.penId}: ${result.error}`);
      }

      progress.value = index + 1;
      countdown.penFinished();

      if (consecutiveFailures >= maxConsecutiveFailures) {
        throw new BlockedError(`${consecutiveFailures} Pens in a row failed, the last with: ${result.error} Check that you are signed in to CodePen.`);
      }
    }

    const stopped = stopRequested ? ' Stopped by user.' : '';
    setStatus(`Finished: ${completed} downloaded, ${failed} failed.${stopped}`);
  } catch (error) {
    const totals = completed || failed
      ? ` ${completed} downloaded, ${failed} failed before stopping.`
      : '';
    setStatus(`Backup could not continue: ${getErrorMessage(error)}${totals}`);
  } finally {
    countdown?.stop();
    await closeWorkerWindow();
    backupRunning = false;
    if (canRenameDownloads) {
      api.downloads.onDeterminingFilename.removeListener(chooseDownloadPath);
    }
    usernameInput.disabled = false;
    folderInput.disabled = false;
    stopButton.disabled = true;
    startButton.disabled = false;
  }
}

function getPublicPensUrl (profileUsername) {
  return `https://codepen.io/${encodeURIComponent(profileUsername)}/pens/public?grid_type=LIST`;
}

// CodePen pages are opened in a separate minimized window, away from the
// user's own tabs. Its blank first tab keeps it open between Pens.
async function getWorkerWindowId () {
  if (workerWindowId !== undefined) {
    const existing = await api.windows.get(workerWindowId).catch(() => undefined);
    if (existing) return workerWindowId;
  }

  const previous = await api.windows.getLastFocused().catch(() => undefined);
  const created = await api.windows.create({ url: 'about:blank', state: 'minimized' });
  workerWindowId = created.id;
  // Creating a window can take focus even when minimized, so hand it back.
  if (previous?.focused) {
    await api.windows.update(previous.id, { focused: true }).catch(() => {});
  }
  return workerWindowId;
}

async function closeWorkerWindow () {
  if (workerWindowId === undefined) return;

  const windowId = workerWindowId;
  workerWindowId = undefined;
  // It is fine if the user has already closed it.
  await api.windows.remove(windowId).catch(() => {});
}

async function createBackgroundTab (url) {
  const windowId = await getWorkerWindowId();
  const tab = await api.tabs.create({ windowId, url, active: false });
  knownTabUrls.set(tab.id, url);
  return tab;
}

async function exportPen (penUrl, index, total) {
  const penId = new URL(penUrl).pathname.split('/').filter(Boolean).pop();
  const description = `Pen ${index} of ${total}`;

  try {
    const filename = await withRetries(description, async () => {
      let penTab;

      try {
        setStatus(`Exporting ${description}…`);
        penTab = await createBackgroundTab(penUrl);
        await waitForTabComplete(penTab.id, penUrl);
        const startedAt = Date.now();
        const zipUrl = await startPenExport(penTab.id);
        if (!canRenameDownloads) return await saveZip(penTab.id, zipUrl, penId);
        const downloadId = await findDownload(zipUrl, startedAt);
        return await waitForDownload(downloadId);
      } finally {
        if (penTab?.id !== undefined) {
          await closeTab(penTab.id, `Pen ${penId}`);
        }
      }
    });

    return { success: true, penId, filename };
  } catch (error) {
    if (error instanceof BlockedError) throw error;
    return { success: false, penId, error: getErrorMessage(error) };
  }
}
