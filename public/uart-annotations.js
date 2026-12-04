(() => {
  "use strict";
  const api = window.UartDebugAnnotations;
  if (!api) return;
  api.createSelection({
    document,
    getScope: () => "uart",
    sources: () => [
      ["terminalSent", "UART · TxD log"],
      ["terminalReceived", "UART · RxD log"],
    ].map(([id, label]) => ({ element: document.getElementById(id), source: () => ({ kind: "uart", label }) })),
    onAdd: annotation => api.transfer(window, annotation),
    onError: error => window.UartDebugNotifications?.notify({ title: "Annotation", tone: "warning", message: error.message }),
  });
})();
