(() => {
  const panel = window.mcpPanel;
  const { button, cell, choice, element, field, heading, select, table, translate } = panel;

  const numberInput = (value) => element('input', { type: 'number', value: String(value), min: '1' });
  const fields = (...nodes) => element('div', { className: 'fields' }, nodes);

  panel.views.server = ({ settings }) => {
    const enabled = choice('server.enabled', settings.isServerEnabled, 'server.enabled.hint');
    const address = select(
      ['127.0.0.1', '::1'].map((value) => [value, value]),
      settings.bindAddress,
    );
    const port = numberInput(settings.port);
    const save = () =>
      panel.saveSettings({
        isServerEnabled: enabled.input.checked,
        bindAddress: address.value,
        port: port.valueAsNumber,
      });
    return [
      ...heading('server.title'),
      fields(enabled.node, field('server.address', address), field('server.port', port)),
      button('action.save', save, 'primary'),
    ];
  };

  panel.views.settings = ({ settings, capabilities }) => {
    const canShowWindow = capabilities.sessionWindow;
    const mode = select(
      [
        ['hidden', translate('session.mode.hidden')],
        ['window', translate('session.mode.window'), !canShowWindow],
      ],
      settings.session.mode,
      { id: 'session-mode' },
    );
    const focus = choice('session.focus', settings.session.shouldFocusWindow, 'session.focus.hint');
    const updateFocus = () => (focus.input.disabled = !canShowWindow || mode.value !== 'window');
    mode.addEventListener('change', updateFocus);
    updateFocus();
    const idle = select(
      [5, 15, 60, 0].map((minutes) => [
        String(minutes),
        minutes === 0 ? translate('session.idle.never') : translate('session.idle.minutes', { minutes }),
      ]),
      String(settings.session.idleMinutes),
      { id: 'session-idle' },
    );
    const limits = Object.entries(settings.limits).map(([name, value]) => [name, numberInput(value)]);
    const save = () =>
      panel.saveSettings({
        session: {
          mode: mode.value,
          shouldFocusWindow: focus.input.checked,
          idleMinutes: Number(idle.value),
        },
        limits: Object.fromEntries(limits.map(([name, control]) => [name, control.valueAsNumber])),
      });
    return [
      ...heading('session.title', capabilities.sessions ? 'session.description' : 'session.unsupported'),
      fields(
        field('session.mode', mode, canShowWindow ? 'session.mode.hint' : 'session.mode.unsupported'),
        field('session.idle', idle, 'session.idle.hint'),
        focus.node,
      ),
      ...heading('settings.limits'),
      fields(...limits.map(([name, control]) => field(`limit.${name}`, control))),
      button('action.save', save, 'primary'),
    ];
  };

  const STATUS_CLASSES = { success: 'is-positive', error: 'is-negative', denied: 'is-warning', info: 'muted' };

  function auditRow(entry) {
    const action = entry.kind === 'security' ? translate(`event.${entry.action}`) : entry.action;
    const details = [entry.hostId, entry.summary].filter(Boolean).join(' · ');
    return element(
      'tr',
      {},
      cell(new Date(entry.time).toLocaleTimeString(panel.language), 'nowrap'),
      cell(
        [translate(`status.${entry.status}`), entry.code].filter(Boolean).join(' · '),
        STATUS_CLASSES[entry.status] ?? '',
      ),
      cell(entry.clientName ?? ''),
      cell(action),
      cell(details),
      cell(entry.durationMs === undefined ? '' : `${entry.durationMs} ms`, 'nowrap'),
    );
  }

  function exportAudit(entries) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' }));
    element('a', { href: url, download: 'ssh-central-mcp-audit.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  panel.auditFilter = { text: '', status: '' };
  panel.views.audit = (_state, entries) => {
    const body = element('div');
    const findMatches = () => {
      const { text, status } = panel.auditFilter;
      return entries.filter(
        (entry) =>
          (status === '' || entry.status === status) &&
          JSON.stringify(entry).toLowerCase().includes(text.toLowerCase()),
      );
    };
    const renderRows = () => {
      const matches = findMatches();
      body.replaceChildren(
        matches.length === 0
          ? element('p', { textContent: translate('audit.empty') })
          : table(
              ['audit.time', 'audit.status', 'audit.client', 'audit.action', 'audit.details', 'audit.duration'],
              matches.map(auditRow),
            ),
      );
    };
    const update = (name) => (event) => {
      panel.auditFilter[name] = event.target.value;
      renderRows();
    };
    const statusOptions = ['success', 'error', 'denied', 'info'].map((value) => [value, translate(`status.${value}`)]);
    renderRows();
    return [
      ...heading('audit.title', 'audit.description'),
      element(
        'div',
        { className: 'toolbar' },
        element('input', {
          id: 'audit-filter',
          type: 'search',
          value: panel.auditFilter.text,
          placeholder: translate('audit.filter'),
          attributes: { 'aria-label': translate('audit.filter') },
          on: { input: update('text') },
        }),
        select([['', translate('audit.all')], ...statusOptions], panel.auditFilter.status, {
          id: 'audit-status',
          attributes: { 'aria-label': translate('audit.status') },
          on: { change: update('status') },
        }),
        button('audit.export', () => exportAudit(findMatches())),
      ),
      body,
    ];
  };
})();
