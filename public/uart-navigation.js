(() => {
  "use strict";

  const storageKey = "uartdebug.uart-navigation";
  const hashPrefix = "#terminal-setup=";
  const choices = {
    baudRate: [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600],
    dataBits: [7, 8],
    stopBits: [1, 2],
    parity: ["none", "even", "odd"],
    txMode: ["ascii", "hex"],
    rxMode: ["ascii", "hex"],
    rxView: ["terminal", "oscilloscope"],
    timestamps: [true, false],
    autoScroll: [true, false],
    focus: ["connect", "settings", "baudRate", "dataBits", "stopBits", "parity"],
  };

  function validate(settings) {
    if (!settings || typeof settings !== "object" || Array.isArray(settings))
      throw new Error("UART settings must be an object.");
    for (const [name, value] of Object.entries(settings)) {
      if (!Object.hasOwn(choices, name) || !choices[name].includes(value))
        throw new Error("The requested UART setting is unavailable.");
    }
    return settings;
  }

  function open(value) {
    if (!value.trim()) return location.assign("/uart");
    let settings;
    try { settings = JSON.parse(value); }
    catch { throw new Error("The requested UART settings could not be read."); }
    validate(settings);
    if (!Object.keys(settings).length) return location.assign("/uart");
    const token = crypto.randomUUID();
    try { sessionStorage.setItem(storageKey, JSON.stringify({ token, settings })); }
    catch { throw new Error("The browser could not carry these settings to the UART terminal."); }
    location.assign("/uart" + hashPrefix + token);
  }

  function consume() {
    const hash = location.hash;
    if (!hash.startsWith(hashPrefix)) return null;
    history.replaceState(history.state, "", location.pathname + location.search);
    try {
      const record = JSON.parse(sessionStorage.getItem(storageKey));
      if (!record || hash !== hashPrefix + record.token) return null;
      sessionStorage.removeItem(storageKey);
      return validate(record.settings);
    } catch { return null; }
  }

  window.UartDebugTerminalNavigation = { open, consume };
})();
