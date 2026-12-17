// Editor ⇄ output window messaging (same-origin windows/tabs).
//   editor → output: state, view, audio
//   output → editor: hello, outputSize
const bc = new BroadcastChannel('projection-mapper');

export const channel = {
  send(type, payload = {}) { bc.postMessage({ type, ...payload }); },
  on(handler) { bc.addEventListener('message', (e) => handler(e.data)); },
};
