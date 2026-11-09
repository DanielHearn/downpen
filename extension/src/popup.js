const api = globalThis.browser ?? globalThis.chrome;
const message = document.querySelector('#message');
const openManagerButton = document.querySelector('#open-manager');
const codePenHosts = new Set(['codepen.io', 'www.codepen.io']);

function getUsernameFromProfileUrl (url) {
  const profile = new URL(url);
  if (!codePenHosts.has(profile.hostname)) return null;

  const match = profile.pathname.match(/^\/([^/]+)\/?(?:pens(?:\/public)?\/?)?$/);
  return match?.[1] || null;
}

function showError (error) {
  const errorMessage = error instanceof Error ? error.message : String(error);
  message.textContent = `Could not open Downpen: ${errorMessage}`;
  openManagerButton.disabled = false;
}

openManagerButton.addEventListener('click', async () => {
  openManagerButton.disabled = true;
  message.textContent = 'Checking the current tab…';

  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    const username = tab?.url ? getUsernameFromProfileUrl(tab.url) : null;

    if (!username) {
      message.textContent = 'Open a CodePen profile or public-pens page first.';
      openManagerButton.disabled = false;
      return;
    }

    const managerUrl = new URL(api.runtime.getURL('manager.html'));
    managerUrl.searchParams.set('username', username);
    await api.tabs.create({ url: managerUrl.href, active: false });
    window.close();
  } catch (error) {
    showError(error);
  }
});
