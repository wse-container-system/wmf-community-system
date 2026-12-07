const box = document.getElementById('box');
let opts = null;
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function remembered() { try { return localStorage.getItem('doorName') || ''; } catch (e) { return ''; } }
function remember(n) { try { localStorage.setItem('doorName', n); } catch (e) {} }

async function load() {
  try {
    const res = await fetch('/api/door/options');
    opts = await res.json();
    if (!res.ok) throw new Error(opts.error || 'Could not load');
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}. Please try again in a few seconds.</p>`; return; }
  draw();
}
function draw() {
  const me = remembered();
  box.innerHTML = `
    <label><strong>Who are you?</strong></label>
    <select id="dName"><option value="">Select your name</option>${opts.keyHolders.map((n) => `<option ${n === me ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
    <div id="more">
      <label style="margin-top:8px;display:block;"><strong>Purpose</strong></label>
      <select id="dPurpose"><option value="">Select purpose</option>${opts.purposes.map((p) => `<option>${esc(p)}</option>`).join('')}</select>
      <label style="margin-top:8px;display:block;" id="noteLbl">Details (optional)</label>
      <input id="dNote" maxlength="300" placeholder="e.g. my road bike, back by 6pm" />
      <label style="margin-top:8px;display:block;">Photo (optional, e.g. the item or the bike)</label>
      <input id="dPhoto" type="file" accept="image/*" />
      <button class="btn" id="dSubmit" style="width:100%;margin-top:14px;padding:14px;font-size:18px;">Log In</button>
    </div>
    <div class="err" id="dMsg"></div>
    <p class="small" style="margin-top:14px;">Key holders only. Not on the list? Complete the Key Holder Waiver in the Request Portal.</p>`;
  document.getElementById('dPurpose').onchange = (e) => {
    const other = /^Other/.test(e.target.value);
    document.getElementById('noteLbl').innerHTML = other ? '<strong>Please write the purpose</strong>' : 'Details (optional)';
    document.getElementById('dNote').placeholder = other ? 'What is the reason for your visit?' : 'e.g. my road bike, back by 6pm';
  };
  document.getElementById('dSubmit').onclick = submit;
}
// Phone photos are shrunk in the browser first so the upload stays small.
function shrink(file, max = 1000) {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onerror = () => reject(new Error('Could not read the photo.'));
    rd.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That file is not a picture.'));
      img.onload = () => {
        const sc = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.src = rd.result;
    };
    rd.readAsDataURL(file);
  });
}
async function submit() {
  const g = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
  const name = g('dName');
  const msg = document.getElementById('dMsg'); msg.textContent = '';
  if (!name) { msg.textContent = 'Please select your name'; return; }
  if (!g('dPurpose')) { msg.textContent = 'Please choose a purpose'; return; }
  const btn = document.getElementById('dSubmit'); btn.disabled = true;
  btn.textContent = 'Saving, please wait...';
  try {
    let photo = '';
    const pf = document.getElementById('dPhoto');
    if (pf && pf.files[0]) photo = await shrink(pf.files[0]);
    const res = await fetch('/api/door/log', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, purpose: g('dPurpose'), note: g('dNote'), photo }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not save');
    remember(name);
    const t = new Date(data.entry.at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' });
    box.innerHTML = `<div class="ok"><strong>Logged in.</strong><br/>${esc(data.entry.name)} - logged in at ${t}${data.entry.purpose ? '<br/>' + esc(data.entry.purpose) : ''}${data.entry.note ? '<br/>' + esc(data.entry.note) : ''}</div>
      <button class="btn secondary" id="again" style="margin-top:12px;">Log another</button>`;
    document.getElementById('again').onclick = draw;
  } catch (e) { msg.textContent = e.message; btn.disabled = false; btn.textContent = 'Log In'; }
}
load();
