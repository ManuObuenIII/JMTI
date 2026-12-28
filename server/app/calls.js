/* JMTI voice calls, page part (add-on for the JMTI server; MANU 2026-12-27 "audio call for my messaging").
   Loaded only on the new server (window.JMTI_SELF). Adds a phone button to every one-to-one chat; the call
   itself is WebRTC between the two browsers, with the server passing the call messages (/call/events, /call/send). */
(function(){
'use strict';
const BASE = (function(){ try { return new URL(document.currentScript.src).origin; } catch(e){ return location.origin; } })();   // the JMTI server, also when the page is the GitHub copy
if(window.JMTI_CALLS || !(window.JMTI_SELF || BASE !== location.origin)) return;
window.JMTI_CALLS = 1;

const K = {es:null, tok:'', cid:'c' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36), ice:null, me:'', ready:false, wait:1000, call:null};
/* the app's own names (TOKEN, CH, chatName…) are top-level names of Index.html's script, reachable here by name */
const tokenNow = () => { try { return typeof TOKEN !== 'undefined' && TOKEN ? TOKEN : ''; } catch(e){ return ''; } };
const say = (m, err) => { try { if(typeof toast === 'function') return toast(m, err); } catch(e){} console.log(m); };
const nameOf = u => { try { if(typeof chatName === 'function') return chatName(u); } catch(e){} return String(u).toUpperCase(); };
const avOf = (u, n) => { try { if(typeof chatAv === 'function') return chatAv(u, false, n); } catch(e){} return ''; };
const chatState = () => { try { return typeof CH !== 'undefined' ? CH : null; } catch(e){ return null; } };
const groupConv = c => { try { if(typeof isGroup === 'function') return isGroup(c); } catch(e){} return String(c).charAt(0) === '#'; };
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const ICON = {
  phone: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg>',
  end: '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 0 1-.56.9 11.5 11.5 0 0 0-2.66 1.85 1 1 0 0 1-1.4 0L.29 13.08a1 1 0 0 1 0-1.41C3.34 8.77 7.46 7 12 7s8.66 1.77 11.71 4.67a1 1 0 0 1 0 1.41l-2.49 2.49a1 1 0 0 1-1.4 0 11.3 11.3 0 0 0-2.67-1.85 1 1 0 0 1-.56-.9v-3.1A15 15 0 0 0 12 9z"/></svg>',
  mic: '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M19 11h-1.7c0 .74-.16 1.43-.43 2.05l1.23 1.23c.56-.98.9-2.09.9-3.28zm-4.02.17c0-.06.02-.11.02-.17V5a3 3 0 0 0-6 0v.18zM4.27 3 3 4.27l6 6V11a3 3 0 0 0 4.03 2.81l1.66 1.66A5 5 0 0 1 7 11H5a7 7 0 0 0 6 6.92V21h2v-3.08a6.9 6.9 0 0 0 2.54-.9L19.73 21 21 19.73z"/></svg>',
  spk: '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.500-4zM14 3.230v2.060a7 7 0 0 1 0 13.420v2.060a9 9 0 0 0 0-17.540z"/></svg>',
  min: '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z"/></svg>',
};

// ---------------- look ----------------
const css = document.createElement('style');
css.textContent = `
#callUi{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(2,10,53,.72);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);font-family:inherit}
#callUi[hidden],#callPill[hidden]{display:none}
#callUi .cu-card{width:min(360px,92vw);padding:34px 22px 26px;border-radius:26px;text-align:center;color:#fff;background:linear-gradient(160deg,#0A27B5 0%,#020A35 100%);box-shadow:0 24px 60px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.14);position:relative}
@media (max-width:600px){#callUi .cu-card{width:100vw;height:100%;border-radius:0;display:flex;flex-direction:column;justify-content:center}}
#callUi .cu-min{position:absolute;top:10px;left:10px;background:none;border:0;color:#fff;opacity:.8;padding:8px;cursor:pointer}
#callUi .cu-av{display:flex;justify-content:center;margin-bottom:16px}
#callUi .cu-av .ms-av{width:104px;height:104px;font-size:38px;line-height:104px;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;overflow:hidden}
#callUi .cu-av .ms-av img{width:100%;height:100%;object-fit:cover}
#callUi.ringing .cu-av .ms-av{animation:cuPulse 1.6s ease-out infinite}
@keyframes cuPulse{0%{box-shadow:0 0 0 0 rgba(46,91,255,.75)}100%{box-shadow:0 0 0 26px rgba(46,91,255,0)}}
#callUi .cu-name{font-size:22px;font-weight:700;margin:0 0 6px;word-wrap:break-word}
#callUi .cu-st{font-size:15px;opacity:.85;min-height:20px}
#callUi .cu-note{font-size:13px;opacity:.75;min-height:18px;margin-top:6px}
#callUi .cu-btns{display:flex;justify-content:center;gap:34px;margin-top:34px;flex-wrap:wrap}
#callUi .cu-b{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:13px;color:#fff;background:none;border:0;cursor:pointer;font-family:inherit}
#callUi .cu-b span.cu-c{width:66px;height:66px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.16);transition:transform .12s}
#callUi .cu-b:active span.cu-c{transform:scale(.92)}
#callUi .cu-b.red span.cu-c{background:#E53935}
#callUi .cu-b.green span.cu-c{background:#22A45D}
#callUi .cu-b.on span.cu-c{background:#fff;color:#0A1F8F}
#callUi .cu-b[disabled]{opacity:.45;cursor:default}
#callPill{position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;transform:translateX(-50%);z-index:2147482999;background:#22A45D;color:#fff;border:0;border-radius:22px;padding:9px 18px;font:600 14px/1.2 inherit;box-shadow:0 8px 22px rgba(0,0,0,.3);cursor:pointer;display:flex;gap:8px;align-items:center;max-width:92vw}
.ms-ib.call-btn{color:inherit}
`;
document.head.appendChild(css);

const ui = document.createElement('div'); ui.id = 'callUi'; ui.hidden = true; ui.setAttribute('role', 'dialog'); ui.setAttribute('aria-label', 'Voice call');
const pill = document.createElement('button'); pill.id = 'callPill'; pill.type = 'button'; pill.hidden = true;
const audio = document.createElement('audio'); audio.id = 'callAudio'; audio.autoplay = true; audio.setAttribute('playsinline', '');
document.addEventListener('DOMContentLoaded', mount); if(document.readyState !== 'loading') mount();
function mount(){ if(ui.isConnected) return; document.body.append(ui, pill, audio); }
pill.onclick = () => { pill.hidden = true; ui.hidden = false; };

function draw(){
  const c = K.call; if(!c){ ui.hidden = true; pill.hidden = true; return; }
  const incoming = c.role === 'callee' && c.state === 'incoming';
  const live = c.state === 'live' || c.state === 'connecting' || c.state === 'reconnecting';
  ui.classList.toggle('ringing', incoming || c.state === 'calling');
  ui.innerHTML = `<div class="cu-card">
    ${live ? `<button type="button" class="cu-min" data-cu="min" title="Keep using the app" aria-label="Keep using the app">${ICON.min}</button>` : ''}
    <div class="cu-av">${avOf(c.peer, c.name)}</div>
    <p class="cu-name">${escH(c.name)}</p>
    <div class="cu-st" id="cuSt">${escH(stText(c))}</div>
    <div class="cu-note" id="cuNote">${escH(c.note || '')}</div>
    <div class="cu-btns">${incoming
      ? `<button type="button" class="cu-b red" data-cu="decline"><span class="cu-c">${ICON.end}</span>Decline</button><button type="button" class="cu-b green" data-cu="accept"><span class="cu-c">${ICON.phone}</span>Answer</button>`
      : c.state === 'over' ? ''
      : `<button type="button" class="cu-b${c.muted ? ' on' : ''}" data-cu="mute"${live ? '' : ' disabled'}><span class="cu-c">${c.muted ? ICON.micOff : ICON.mic}</span>${c.muted ? 'Unmute' : 'Mute'}</button>${EAR ? `<button type="button" class="cu-b${c.spk ? ' on' : ''}" data-cu="spk"><span class="cu-c">${ICON.spk}</span>Speaker</button>` : ''}<button type="button" class="cu-b red" data-cu="end"><span class="cu-c">${ICON.end}</span>End</button>`}
    </div></div>`;
  if(c.min && live){ ui.hidden = true; pill.hidden = false; } else { ui.hidden = false; pill.hidden = true; }
  tick();
}
function stText(c){
  if(c.state === 'calling') return c.ringing ? 'Ringing…' : 'Calling…';
  if(c.state === 'incoming') return 'Incoming voice call';
  if(c.state === 'connecting') return 'Connecting…';
  if(c.state === 'reconnecting') return 'Weak signal, reconnecting…';
  if(c.state === 'live') return clock(c);
  return c.over || 'Call ended';
}
const clock = c => { const s = c.liveAt ? Math.floor((Date.now() - c.liveAt) / 1000) : 0, m = Math.floor(s / 60); return (m >= 60 ? Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
function tick(){
  const c = K.call; if(!c) return;
  const st = document.getElementById('cuSt'); if(st) st.textContent = stText(c);
  if(!pill.hidden) pill.innerHTML = `${ICON.phone}<span>${escH(c.name)} · ${escH(c.state === 'live' ? clock(c) : stText(c))} · tap to open</span>`;
}
setInterval(tick, 1000);
ui.addEventListener('click', e => {
  const b = e.target.closest('[data-cu]'); if(!b || b.disabled) return;
  const a = b.dataset.cu;
  if(a === 'accept') accept(); else if(a === 'decline') hang('decline'); else if(a === 'end') hang(); else if(a === 'mute') mute(); else if(a === 'spk') speaker();
  else if(a === 'min' && K.call){ K.call.min = true; draw(); }
});

// ---------------- sounds (made in the page, no files) ----------------
let ac = null, toneT = null;
function tone(kind){
  toneOff();
  try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume && ac.resume(); } catch(e){ ac = null; }
  const beep = (f1, f2, ms) => {
    if(!ac) return;
    const o1 = ac.createOscillator(), o2 = ac.createOscillator(), gn = ac.createGain(), t = ac.currentTime;
    o1.frequency.value = f1; o2.frequency.value = f2; gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(kind === 'in' ? .16 : .07, t + .03);
    gn.gain.setValueAtTime(kind === 'in' ? .16 : .07, t + ms / 1000 - .05); gn.gain.linearRampToValueAtTime(0, t + ms / 1000);
    o1.connect(gn); o2.connect(gn); gn.connect(ac.destination); o1.start(t); o2.start(t); o1.stop(t + ms / 1000); o2.stop(t + ms / 1000);
  };
  const play = kind === 'in' ? () => { beep(880, 660, 400); setTimeout(() => beep(880, 660, 400), 600); try { navigator.vibrate && navigator.vibrate([400, 200, 400]); } catch(e){} }
    : kind === 'out' ? () => beep(425, 425, 1000) : () => beep(480, 620, 250);
  play(); if(kind !== 'end') toneT = setInterval(play, kind === 'in' ? 2400 : 4000);
}
function toneOff(){ clearInterval(toneT); toneT = null; try { navigator.vibrate && navigator.vibrate(0); } catch(e){} }

// ---------------- the JMTI Android app (window.AndroidJMTI): phone notifications ----------------
/* The app rings for a call and shows chat messages and JMTI ALERTS while it is closed or the phone is locked.
   Here the page tells the server which signed-in person this phone belongs to (and stops that at sign-out),
   and answers the call when Answer was pressed on the ringing notification. */
const NATIVE = (function(){ try { return window.AndroidJMTI && typeof AndroidJMTI.pushToken === 'function' ? AndroidJMTI : null; } catch(e){ return null; } })();
const PH = {tok:'', sent:'', at:0};
function phoneOn(){
  if(!NATIVE || !K.tok || Date.now() < PH.at) return;
  let pt = ''; try { pt = String(NATIVE.pushToken() || ''); } catch(e){}
  if(!pt){ PH.at = Date.now() + 5000; return; }                 // Firebase has not given this phone its address yet
  if(PH.sent === pt + '|' + K.tok) return;
  PH.at = Date.now() + 15000;
  fetch(BASE + '/push/register', {method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({t: K.tok, token: pt})})
    .then(r => r.json()).then(j => { if(j && j.ok){ PH.sent = pt + '|' + K.tok; PH.tok = pt; } }).catch(() => {});
}
function phoneOff(){
  if(!NATIVE || !PH.tok) return;
  const pt = PH.tok; PH.tok = ''; PH.sent = '';
  try { fetch(BASE + '/push/unregister', {method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({token: pt}), keepalive: true}).catch(() => {}); } catch(e){}
}
/* Answer pressed on the notification: accept as soon as that call is on screen. */
function phoneAnswer(){
  const c = K.call; if(!NATIVE || !c || c.state !== 'incoming') return;
  let id = ''; try { id = String(NATIVE.takeAnswer(c.id) || ''); } catch(e){}
  if(id === c.id) accept();
}
setInterval(phoneAnswer, 700);
/* Sound of a call in the Android app (MANU 2026-12-28 "the audio call only has loud speaker, add non-loud speaker
   option"): like a phone call it starts at the ear (or the headset), and the Speaker button switches to the loudspeaker. */
const EAR = (function(){ try { return !!(NATIVE && typeof NATIVE.setSpeaker === 'function' && typeof NATIVE.callAudio === 'function'); } catch(e){ return false; } })();
function callSound(on){ if(!EAR) return; try { NATIVE.callAudio(!!on); if(on) NATIVE.setSpeaker(!!(K.call && K.call.spk)); } catch(e){} }
function speaker(){
  const c = K.call; if(!EAR || !c || c.state === 'over') return;
  c.spk = !c.spk; try { NATIVE.setSpeaker(c.spk); } catch(e){}
  draw();
}

// ---------------- the live line to the server ----------------
function connect(){
  const t = tokenNow();
  if(t !== K.tok){ if(K.es){ K.es.close(); K.es = null; } K.ready = false; K.tok = t; K.wait = 1000; if(!t) phoneOff(); }
  phoneOn();
  if(!t || K.es || connect.at > Date.now()) return;
  const es = new EventSource(BASE + '/call/events?t=' + encodeURIComponent(t) + '&cid=' + K.cid);
  K.es = es;
  es.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch(x){ return; } K.wait = 1000; onMsg(m); };
  es.onerror = () => {
    if(es.readyState === EventSource.CLOSED){ es.close(); if(K.es === es){ K.es = null; K.ready = false; connect.at = Date.now() + K.wait; K.wait = Math.min(K.wait * 2, 60000); } }
  };
}
connect.at = 0;
setInterval(connect, 2000); setTimeout(connect, 300);
document.addEventListener('visibilitychange', () => { if(!document.hidden){ connect.at = 0; connect(); } });

async function post(type, extra){
  const body = JSON.stringify(Object.assign({t: K.tok, cid: K.cid, type, id: K.call && K.call.id}, extra || {}));
  try { const r = await fetch(BASE + '/call/send', {method: 'POST', headers: {'Content-Type': 'text/plain'}, body}); return await r.json(); }
  catch(e){ return {ok: false, error: 'No signal. The call message did not go through.'}; }
}
window.addEventListener('pagehide', () => {
  if(!K.call || K.call.state === 'over') return;
  const type = K.call.role === 'callee' && K.call.state === 'incoming' ? 'decline' : 'hangup';
  try { navigator.sendBeacon(BASE + '/call/send', JSON.stringify({t: K.tok, cid: K.cid, type, id: K.call.id})); } catch(e){}
});

function onMsg(m){
  const c = K.call, mine = c && m.id && m.id === c.id;
  switch(m.type){
    case 'hello': K.ready = true; K.me = m.me; K.ice = m.ice; break;
    case 'ring':
      if(c && c.state !== 'over') return;   // the server only rings people not in a call
      K.call = {id: m.id, role: 'callee', peer: m.from, name: m.fromName || nameOf(m.from), state: 'incoming', ice: m.ice || K.ice, q: []};
      draw(); tone('in'); notify(K.call.name); phoneAnswer(); break;
    case 'accept': if(mine && c.role === 'caller'){ toneOff(); c.state = 'connecting'; draw(); offer(false); } break;
    case 'offer': if(mine) gotOffer(m.data); break;
    case 'answer': if(mine && c.pc) c.pc.setRemoteDescription(m.data).then(flushIce).catch(err => console.warn('answer', err)); break;
    case 'ice': if(mine) addIce(m.data); break;
    case 'media': if(mine){ c.note = m.data && m.data.muted ? c.name.split(/[ ,]+/)[0] + ' is on mute' : ''; const n = document.getElementById('cuNote'); if(n) n.textContent = c.note; } break;
    case 'taken': if(mine){ finish('Answered on another device', true); } break;
    case 'end': if(mine){
      const first = c.name.split(/[ ,]+/)[0];
      finish(m.why === 'declined' ? (c.role === 'caller' ? first + ' declined the call' : 'Call declined')
        : m.why === 'missed' ? (c.role === 'caller' ? 'No answer' : 'Missed call')
        : m.why === 'lost' ? 'Call dropped (no signal)' : 'Call ended' + (m.sec ? ' · ' + Math.floor(m.sec / 60) + ':' + String(m.sec % 60).padStart(2, '0') : ''));
    } break;
  }
}
function notify(name){
  if(!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  const opt = {body: name + ' is calling you on JMTI', tag: 'jmti-call', renotify: true, requireInteraction: true};
  try { const n = new Notification('Incoming voice call', opt); n.onclick = () => { window.focus(); n.close(); }; }
  catch(e){ try { navigator.serviceWorker && navigator.serviceWorker.getRegistration().then(r => r && r.showNotification('Incoming voice call', opt)); } catch(x){} }
}

// ---------------- calling ----------------
async function mic(){
  if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser cannot make calls. Use Chrome, Edge or Safari.');
  try { return await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true}, video: false}); }
  catch(e){ throw new Error(e && e.name === 'NotAllowedError' ? 'Allow the microphone for this site to make calls (tap the lock icon by the address).' : e && e.name === 'NotFoundError' ? 'No microphone found on this device.' : 'The microphone could not start: ' + (e && e.message || e)); }
}
async function startCall(to){
  if(K.call && K.call.state !== 'over') return say('You are already in a call.', true);
  if(!K.ready){ connect.at = 0; connect(); return say('Calls are still connecting. Try again in a few seconds.', true); }
  to = String(to || '').toLowerCase();
  const c = K.call = {id: null, role: 'caller', peer: to, name: nameOf(to), state: 'calling', q: [], ice: K.ice};
  draw();
  try { c.stream = await mic(); } catch(e){ if(K.call === c){ K.call = null; draw(); } return say(e.message, true); }
  if(K.call !== c || c.state !== 'calling') return stopStream(c);
  const r = await post('ring', {to});
  if(K.call !== c || c.state !== 'calling'){ if(r.ok){ c.id = r.id; post('cancel', {id: r.id}); } return; }
  if(!r.ok){ stopStream(c); return finish(r.why === 'offline' ? c.name + ' does not have the app open right now. A missed call note was left in your chat.' : r.why === 'busy' ? c.name + ' is in another call.' : (r.error || 'The call did not go through.'), r.why !== 'busy' && r.why !== 'offline'); }   // the name as the chat shows it
  c.id = r.id; if(r.toName) c.name = r.toName; c.ringing = true; draw(); tone('out');
}
async function accept(){
  const c = K.call; if(!c || c.state !== 'incoming') return;
  toneOff(); c.state = 'connecting'; draw();
  try { c.stream = await mic(); } catch(e){ say(e.message, true); return hang('decline'); }
  if(K.call !== c || c.state === 'over') return stopStream(c);
  makePc(c);
  const r = await post('accept');
  if(!r.ok) finish(r.error || 'The call has ended.', true);
}
function makePc(c){
  callSound(true);
  const pc = c.pc = new RTCPeerConnection({iceServers: c.ice || K.ice || [{urls: 'stun:stun.l.google.com:19302'}]});
  c.stream.getTracks().forEach(t => pc.addTrack(t, c.stream));
  pc.onicecandidate = e => { if(e.candidate) post('ice', {data: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate}); };
  pc.ontrack = e => { audio.srcObject = e.streams[0] || new MediaStream([e.track]); const p = audio.play(); if(p && p.catch) p.catch(() => { c.note = 'Tap the screen to hear the call'; draw(); document.addEventListener('click', () => audio.play(), {once: true}); }); };
  pc.onconnectionstatechange = () => {
    if(K.call !== c) return;
    const s = pc.connectionState;
    if(s === 'connected'){ if(!c.liveAt) c.liveAt = Date.now(); c.state = 'live'; clearTimeout(c.failT); draw(); }
    else if(s === 'disconnected'){ c.state = 'reconnecting'; draw(); clearTimeout(c.failT); c.failT = setTimeout(() => { if(K.call === c && pc.connectionState !== 'connected') retry(c); }, 6000); }
    else if(s === 'failed') retry(c);
  };
  return pc;
}
function retry(c){
  if(K.call !== c) return;
  if((c.restarts || 0) >= 2){ post('hangup'); return finish(c.liveAt ? 'Call dropped (weak signal)' : 'Could not connect the call. The network may be blocking calls.'); }
  c.restarts = (c.restarts || 0) + 1; c.state = 'reconnecting'; draw();
  if(c.role === 'caller') offer(true);   // the other side answers a new offer by itself
}
async function offer(restart){
  const c = K.call; if(!c) return;
  if(!c.pc) makePc(c);
  try { const o = await c.pc.createOffer(restart ? {iceRestart: true} : {}); await c.pc.setLocalDescription(o); post('offer', {data: {type: o.type, sdp: o.sdp}}); }
  catch(e){ console.warn('offer', e); post('hangup'); finish('Could not start the call.'); }
}
async function gotOffer(d){
  const c = K.call; if(!c) return;
  if(!c.pc){ if(!c.stream) return; makePc(c); }
  try { await c.pc.setRemoteDescription(d); await flushIce(); const a = await c.pc.createAnswer(); await c.pc.setLocalDescription(a); post('answer', {data: {type: a.type, sdp: a.sdp}}); }
  catch(e){ console.warn('offer in', e); }
}
function addIce(d){ const c = K.call; if(!c || !d) return; if(c.pc && c.pc.remoteDescription) c.pc.addIceCandidate(d).catch(() => {}); else c.q.push(d); }
async function flushIce(){ const c = K.call; if(!c || !c.pc) return; const q = c.q.splice(0); for(const d of q){ try { await c.pc.addIceCandidate(d); } catch(e){} } }
function mute(){
  const c = K.call; if(!c || !c.stream) return;
  c.muted = !c.muted; c.stream.getAudioTracks().forEach(t => { t.enabled = !c.muted; });
  post('media', {data: {muted: c.muted}}); draw();
}
function hang(kind){
  const c = K.call; if(!c) return;
  if(c.state === 'over'){ K.call = null; return draw(); }
  if(c.id) post(kind || (c.role === 'caller' && !c.liveAt && c.state === 'calling' ? 'cancel' : 'hangup'));
  finish(kind === 'decline' ? 'Call declined' : 'Call ended' + (c.liveAt ? ' · ' + clock(c) : ''));
}
function stopStream(c){ try { c.stream && c.stream.getTracks().forEach(t => t.stop()); } catch(e){} }
function finish(text, quiet){
  const c = K.call; if(!c) return;
  toneOff(); clearTimeout(c.failT); stopStream(c); callSound(false);
  try { c.pc && c.pc.close(); } catch(e){} c.pc = null;
  audio.srcObject = null;
  if(quiet){ K.call = null; draw(); if(text) say(text); return; }
  c.state = 'over'; c.over = text; c.min = false; draw(); tone('end');
  setTimeout(() => { if(K.call === c){ K.call = null; draw(); } }, 2200);
}

// ---------------- the phone button in a one-to-one chat ----------------
function addButtons(){
  const CH = chatState();
  if(!CH || CH.view !== 'conv') return;
  const conv = CH.conv, one = conv && conv !== '#team' && conv !== 'jmti-alerts' && !groupConv(conv);
  document.querySelectorAll('.ms-top').forEach(top => {
    const have = top.querySelector('.call-btn');
    if(!one){ if(have) have.remove(); return; }
    if(have){ have.dataset.to = conv; return; }
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ms-ib call-btn'; b.title = 'Voice call'; b.setAttribute('aria-label', 'Voice call'); b.innerHTML = ICON.phone; b.dataset.to = conv;
    b.addEventListener('click', e => { e.stopPropagation(); startCall(b.dataset.to); });
    const close = top.querySelector('[data-chclose]'), grp = top.querySelector('[data-chgrp]');
    top.insertBefore(b, grp || close || null);
  });
}
let mo = 0;
new MutationObserver(() => { if(!mo) mo = requestAnimationFrame(() => { mo = 0; addButtons(); }); }).observe(document.documentElement, {childList: true, subtree: true});
addButtons(); setInterval(addButtons, 1500);

window.jmtiCall = startCall;   // e.g. from a profile pop-up later
})();
