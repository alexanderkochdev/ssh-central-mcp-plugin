(() => {
  const panel = window.mcpPanel;
  panel.language = 'de';

  panel.translate = (key, values = {}) => {
    const text = panel.translations[panel.language][key] ?? key;
    return text.replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder);
  };

  /**
   * Baut Elemente nur ueber DOM-Eigenschaften. Host-Namen und Audit-Texte sind fremde Daten und
   * duerfen nie als HTML interpretiert werden.
   */
  panel.element = (tagName, properties = {}, ...children) => {
    const { attributes = {}, on = {}, ...direct } = properties;
    const node = Object.assign(document.createElement(tagName), direct);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    for (const [name, listener] of Object.entries(on)) node.addEventListener(name, listener);
    node.append(...children.flat().filter((child) => child !== null && child !== undefined));
    return node;
  };

  const { element, translate } = panel;

  panel.button = (labelKey, onClick, className = '') =>
    element('button', { type: 'button', className, textContent: translate(labelKey), on: { click: onClick } });

  /** Verlangt einen zweiten Klick; `window.confirm` ist im sandboxed iframe nicht verfuegbar. */
  panel.confirmButton = (labelKey, onConfirm, className = '') => {
    let timer;
    const reset = () => {
      timer = undefined;
      node.textContent = translate(labelKey);
    };
    const node = panel.button(
      labelKey,
      () => {
        if (timer === undefined) {
          node.textContent = translate('clients.confirm');
          timer = setTimeout(reset, 4000);
          return;
        }
        clearTimeout(timer);
        reset();
        onConfirm();
      },
      className,
    );
    return node;
  };

  panel.select = (options, value, properties = {}) => {
    const node = element(
      'select',
      properties,
      options.map(([optionValue, label, disabled = false]) =>
        element('option', { value: optionValue, textContent: label, disabled }),
      ),
    );
    node.value = value;
    return node;
  };

  panel.field = (labelKey, control, hintKey) =>
    element(
      'label',
      { className: 'field' },
      element('span', { textContent: translate(labelKey) }),
      control,
      hintKey ? element('small', { textContent: translate(hintKey) }) : null,
    );

  panel.choice = (labelKey, isChecked, hintKey) => {
    const input = element('input', { type: 'checkbox', checked: isChecked });
    const text = element('span', { textContent: translate(labelKey) });
    if (hintKey) text.append(element('small', { textContent: translate(hintKey) }));
    return { input, node: element('label', { className: 'choice' }, input, text) };
  };

  panel.heading = (key, descriptionKey) => [
    element('h2', { textContent: translate(key) }),
    descriptionKey ? element('p', { className: 'muted', textContent: translate(descriptionKey) }) : null,
  ];

  panel.table = (headingKeys, rows) =>
    element(
      'div',
      { className: 'table-wrapper' },
      element(
        'table',
        {},
        element(
          'thead',
          {},
          element(
            'tr',
            {},
            headingKeys.map((key) => element('th', { scope: 'col', textContent: translate(key) })),
          ),
        ),
        element('tbody', {}, rows),
      ),
    );

  panel.cell = (content, className = '') => element('td', { className }, content);

  /** Der Text liegt nur waehrend des Kopierens in einem losen Textfeld und wird danach entfernt. */
  panel.copyText = (text) => {
    const textarea = element('textarea', { value: text, attributes: { 'aria-hidden': 'true' } });
    document.body.append(textarea);
    textarea.select();
    const isCopied = document.execCommand('copy');
    textarea.value = '';
    textarea.remove();
    panel.showMessage(isCopied ? 'message.copied' : 'message.copyFailed', !isCopied);
  };

  panel.showMessage = (key, isError = false, values = {}) => {
    const node = document.getElementById('message');
    node.textContent = translate(key, values);
    node.className = `message ${isError ? 'is-negative' : 'is-positive'}`;
    node.hidden = false;
    clearTimeout(panel.messageTimer);
    if (!isError) panel.messageTimer = setTimeout(() => (node.hidden = true), 4000);
  };

  /** Ruft das Plugin-Modul auf und zeigt Fehler einheitlich an; liefert bei Fehlern `undefined`. */
  panel.invoke = async (channel, payload = {}) => {
    try {
      return await window.sshCentral.invoke(channel, payload);
    } catch (error) {
      const [, code, detail] = /^([A-Z_]+): (.*)$/s.exec(error.message) ?? [];
      const key = `error.${code}`;
      panel.showMessage(key in panel.translations.en ? key : 'error.unknown', true, { detail });
      return undefined;
    }
  };
})();
