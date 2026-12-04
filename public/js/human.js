// The invisible check for sign-up (the server half is src/human.js). Nothing here is shown to the visitor:
// a puzzle is solved in the background while the form is filled, and real touches and key presses on the
// chosen fields are counted. Only genuine events made by the browser count (script-made ones are not "trusted").
export function startHuman(fields) {
  let touches = 0;
  const count = (e) => { if (e.isTrusted) touches += 1; };
  for (const el of fields) for (const type of ['pointerdown', 'keydown', 'change']) el.addEventListener(type, count);
  const hex = (n) => n.toString(16);
  const solved = (async () => {
    const ticket = await (await fetch('/api/auth/human', { cache: 'no-store' })).json();
    const enc = new TextEncoder();
    for (let i = 0; ; i += 1) {
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${ticket.token}:${hex(i)}`)));
      let bits = 0;
      for (const byte of d) { if (byte === 0) { bits += 8; continue; } bits += Math.clz32(byte) - 24; break; }
      if (bits >= ticket.bits) return { token: ticket.token, answer: hex(i), minMs: ticket.minMs };
    }
  })();
  solved.catch(() => {});
  const asked = Date.now();
  return {
    // Called when the form is sent: waits for the puzzle and for the ticket to be old enough.
    async proof() {
      const s = await solved;
      const wait = s.minMs + 300 - (Date.now() - asked);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return { token: s.token, answer: s.answer, touches };
    },
  };
}
