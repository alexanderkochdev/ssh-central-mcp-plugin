(() => {
  const panel = window.mcpPanel;
  const { button, cell, confirmButton, element, heading, invoke, table } = panel;
  const { translate } = panel;
  panel.views = {};

  async function changeClient(channel, payload) {
    await invoke(channel, payload);
    await panel.refresh();
  }

  function clientRow(client) {
    const copyToken = async () => {
      const token = await invoke('client:revealToken', { id: client.id });
      if (token) panel.copyText(token);
    };
    const lastSeen = client.lastSeenAt
      ? new Date(client.lastSeenAt).toLocaleString(panel.language)
      : translate('clients.never');
    return element(
      'tr',
      {},
      cell(client.name),
      cell('••••••••', 'nowrap'),
      cell(lastSeen),
      cell(
        element(
          'div',
          { className: 'toolbar' },
          button('clients.copyToken', copyToken),
          confirmButton('clients.rotate', () => changeClient('client:rotate', { id: client.id })),
          confirmButton('clients.revoke', () => changeClient('client:revoke', { id: client.id }), 'danger'),
        ),
      ),
    );
  }

  function createClientForm() {
    const name = element('input', {
      required: true,
      maxLength: 60,
      placeholder: translate('clients.name'),
      attributes: { 'aria-label': translate('clients.name') },
    });
    return element(
      'form',
      {
        className: 'toolbar',
        on: {
          submit: (event) => {
            event.preventDefault();
            void changeClient('client:create', { name: name.value });
          },
        },
      },
      name,
      element('button', { type: 'submit', textContent: translate('clients.create') }),
    );
  }

  function snippetSection(state) {
    if (state.snippets.length === 0) return [element('p', { textContent: translate('connect.stopped') })];
    const client = panel.select(
      state.clients.map(({ id, name }) => [id, name]),
      state.clients[0]?.id ?? '',
    );
    const copyWithToken = async (snippet) => {
      const token = await invoke('client:revealToken', { id: client.value });
      if (token) panel.copyText(snippet.text.replace('<TOKEN>', token));
    };
    const describe = ({ id, isTokenInEnvironment }) =>
      [
        translate(isTokenInEnvironment ? 'connect.environment' : 'connect.plaintext'),
        id === 'claudeDesktop' || id === 'genericBridge' ? translate('connect.bridge') : '',
      ].join(' ');
    return [
      panel.field('connect.client', client),
      state.snippets.map((snippet) =>
        element(
          'details',
          {},
          element('summary', { textContent: translate(`snippet.${snippet.id}`) }),
          element('pre', { textContent: snippet.text, tabIndex: 0 }),
          element('p', { className: 'muted', textContent: describe(snippet) }),
          snippet.isTokenInEnvironment
            ? button('connect.copy', () => panel.copyText(snippet.text))
            : button('connect.copyWithToken', () => copyWithToken(snippet)),
        ),
      ),
    ].flat();
  }

  panel.views.clients = (state) => [
    ...heading('clients.title', 'clients.description'),
    state.clients.length === 0
      ? element('p', { textContent: translate('clients.empty') })
      : table(['clients.name', 'clients.token', 'clients.lastSeen', 'clients.actions'], state.clients.map(clientRow)),
    createClientForm(),
    ...heading('connect.title', 'connect.description'),
    ...snippetSection(state),
  ];
})();
