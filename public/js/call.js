// An online voice call between a customer and the deliverer carrying their order, inside the shop.
// Neither side sees the other's phone number. The shop only passes set-up messages along (WebRTC "signalling");
// the voice goes straight between the two phones, or through a relay server when the shop has one.
import { h, api, icon } from './lib.js';

const SECONDS_TO_ANSWER = 40;

// base: the order's call address, for example /api/orders/REF/call. Returns the panel to put on the page.
export function callPanel(base) {
  let state = 'idle'; // idle | calling | incoming | connecting | connected
  let pc = null;
  let stream = null;
  let callId = '';
  let remote = null; // the offer waiting to be answered
  let early = []; // network candidates that arrived before the call was ready
  let after = 0;
  let timer = null;
  let ringing = null;
  let config = null;

  const audio = h('audio', { autoplay: true });
  const say = h('p', { class: 'muted', 'aria-live': 'polite' });
  const buttons = h('div', { class: 'row' });
  const el = h('div', { class: 'panel call' }, h('h2', {}, icon('phone'), ' Call'), say, buttons, audio);

  const send = (kind, payload) => api(base, { method: 'POST', body: { kind, payload } });
  const draw = () => {
    const act = (label, fn, cls = '', turned = false) => h('button', { type: 'button', class: `${cls} ${turned ? 'hang' : ''}`.trim(), onclick: () => fn().catch((e) => finish(false, e.message)) }, icon('phone'), label);
    buttons.replaceChildren(...({
      idle: [act('Call', start)],
      calling: [act('Cancel', async () => finish(true, 'Call cancelled'), 'danger', true)],
      incoming: [act('Answer', accept), act('Decline', async () => finish(true, 'Call declined'), 'danger', true)],
      connecting: [act('Hang up', async () => finish(true, 'Call ended'), 'danger', true)],
      connected: [act('Hang up', async () => finish(true, 'Call ended'), 'danger', true)],
    })[state]);
  };
  const setState = (s, text) => { state = s; if (text !== undefined) say.textContent = text; draw(); };

  function cleanup() {
    clearTimeout(ringing);
    stream?.getTracks().forEach((t) => t.stop());
    pc?.close();
    stream = pc = remote = null;
    early = [];
    audio.srcObject = null;
  }
  function finish(tell, text) {
    if (state === 'idle') return;
    if (tell) send('hangup', { call: callId }).catch(() => {});
    cleanup();
    callId = '';
    setState('idle', text || '');
  }

  async function ready() {
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error('This phone or browser cannot make calls here.');
    config ||= await api(`${base}/ice`);
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false }); } catch { throw new Error('Allow the microphone to make a call.'); }
    pc = new RTCPeerConnection({ iceServers: config.servers, iceTransportPolicy: config.relayOnly ? 'relay' : 'all' });
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.ontrack = (e) => { audio.srcObject = e.streams[0]; audio.play().catch(() => {}); };
    const mine = callId;
    pc.onicecandidate = (e) => { if (e.candidate && mine === callId) send('ice', { call: mine, candidate: e.candidate }).catch(() => {}); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') { clearTimeout(ringing); setState('connected', 'Connected. You can talk now.'); }
      else if (['failed', 'closed'].includes(pc.connectionState) && state !== 'idle') finish(true, 'The call was lost.');
    };
  }

  async function start() {
    callId = crypto.randomUUID();
    setState('calling', 'Starting the call…');
    await ready();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await send('offer', { call: callId, sdp: offer.sdp });
    setState('calling', 'Calling…');
    ringing = setTimeout(() => finish(true, 'No answer'), SECONDS_TO_ANSWER * 1000);
  }

  async function accept() {
    setState('connecting', 'Connecting…');
    await ready();
    await pc.setRemoteDescription({ type: 'offer', sdp: remote });
    for (const c of early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await send('answer', { call: callId, sdp: answer.sdp });
  }

  async function hear(s) {
    const p = s.payload || {};
    if (s.kind === 'offer' && state === 'idle') {
      callId = String(p.call || '');
      remote = String(p.sdp || '');
      setState('incoming', 'Incoming call…');
      ringing = setTimeout(() => finish(false, 'Missed call'), SECONDS_TO_ANSWER * 1000);
      if (document.hidden && 'Notification' in window) { /* the notification bell already tells them */ }
    } else if (p.call !== callId || !callId) {
      // a message from an old call: ignore
    } else if (s.kind === 'answer' && state === 'calling' && pc) {
      await pc.setRemoteDescription({ type: 'answer', sdp: String(p.sdp || '') });
      for (const c of early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      setState('connecting', 'Connecting…');
    } else if (s.kind === 'ice') {
      if (pc?.remoteDescription) await pc.addIceCandidate(p.candidate).catch(() => {}); else early.push(p.candidate);
    } else if (s.kind === 'hangup') {
      finish(false, state === 'incoming' ? 'Missed call' : 'The other person ended the call.');
    }
  }

  async function poll() {
    if (!el.isConnected) { cleanup(); return; } // the person left this page
    try {
      const r = await api(`${base}?after=${after}`);
      for (const s of r.signals) { after = Math.max(after, s.id); await hear(s); }
    } catch (e) { if (/on its way/.test(e.message)) { finish(false, ''); } }
    timer = setTimeout(poll, state === 'idle' ? 3000 : 1000);
  }

  draw();
  // The first look at the server skips anything older than a minute, so an old ring never shows up.
  queueMicrotask(poll);
  el.addEventListener('stop', () => clearTimeout(timer));
  return el;
}
