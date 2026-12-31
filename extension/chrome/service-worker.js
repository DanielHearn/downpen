globalThis.chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(error => {
    console.error('Could not configure Downpen to open in the side panel.', error);
  });
