(() => {
  const panel = window.mcpPanel;
  const { element, translate } = panel;
  const VIEW_NAMES = ['clients', 'server', 'settings', 'audit'];
  const REFRESH_INTERVAL_MS = 3000;

  let state;
  let auditEntries = [];
  let activeView = 'clients';

  function renderSummary() {
    const { capabilities, server, vault } = state;
    const lines = [];
    if (server.isRunning) lines.push(['is-positive', translate('summary.running', { endpoint: server.endpoint })]);
    else lines.push(['is-warning', translate(server.problem ? `summary.${server.problem}` : 'summary.stopped')]);
    lines.push([vault === 'unlocked' ? 'is-positive' : 'is-warning', translate(`summary.vault.${vault}`)]);
    if (server.isFallbackPort) lines.push(['is-negative', translate('summary.fallbackPort')]);
    if (!capabilities.sshExec || !capabilities.sftp) {
      lines.push(['is-warning', translate('summary.missingCapabilities')]);
    }
    document
      .getElementById('server-summary')
      .replaceChildren(...lines.map(([className, textContent]) => element('span', { className, textContent })));
  }

  function selectView(name, shouldFocus) {
    activeView = name;
    panel.render();
    if (shouldFocus) document.getElementById(`view-${name}`).focus();
  }

  function renderNavigation() {
    const buttons = VIEW_NAMES.map((name, index) =>
      element('button', {
        type: 'button',
        id: `view-${name}`,
        textContent: translate(`nav.${name}`),
        tabIndex: name === activeView ? 0 : -1,
        attributes: { role: 'tab', 'aria-selected': String(name === activeView), 'aria-controls': 'content' },
        on: {
          click: () => selectView(name, true),
          keydown: (event) => {
            const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
            if (step) selectView(VIEW_NAMES[(index + step + VIEW_NAMES.length) % VIEW_NAMES.length], true);
          },
        },
      }),
    );
    document.getElementById('navigation').replaceChildren(...buttons);
  }

  function renderContent() {
    const content = document.getElementById('content');
    const focusedId = content.contains(document.activeElement) ? document.activeElement.id : '';
    content.setAttribute('aria-labelledby', `view-${activeView}`);
    content.replaceChildren(...panel.views[activeView](state, auditEntries).filter(Boolean));
    if (focusedId) document.getElementById(focusedId)?.focus();
  }

  panel.render = () => {
    panel.language = state.settings.language;
    document.documentElement.lang = panel.language;
    document.getElementById('language').value = panel.language;
    for (const node of document.querySelectorAll('[data-text]')) node.textContent = translate(node.dataset.text);
    renderSummary();
    renderNavigation();
    renderContent();
  };

  async function load() {
    const [nextState, nextEntries] = [await panel.invoke('state'), await panel.invoke('audit')];
    if (nextState) state = nextState;
    if (nextEntries) auditEntries = nextEntries;
  }

  panel.refresh = async () => {
    await load();
    if (state) panel.render();
  };

  panel.saveSettings = async (update) => {
    const nextState = await panel.invoke('settings:update', update);
    if (!nextState) return;
    state = nextState;
    panel.render();
    panel.showMessage('message.saved');
  };

  /** Formulare werden im Hintergrund nie neu gezeichnet, sonst gingen Eingaben verloren. */
  async function poll() {
    if (document.hidden || !state) return;
    const previousEntryId = auditEntries[0]?.id;
    await load();
    renderSummary();
    if (activeView === 'audit' && auditEntries[0]?.id !== previousEntryId) renderContent();
  }

  document
    .getElementById('language')
    .addEventListener('change', (event) => panel.saveSettings({ language: event.target.value }));
  setInterval(() => void poll(), REFRESH_INTERVAL_MS);
  void panel.refresh();
})();
