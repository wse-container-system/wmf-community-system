const params = new URLSearchParams(window.location.search);
const token = params.get('token');
const content = document.getElementById('content');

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
async function load() {
  if (!token) { content.innerHTML = '<p>Missing token.</p>'; return; }
  try {
    const res = await fetch(`/api/borrow-return/${token}`);
    const r = await res.json();
    if (!res.ok) { content.innerHTML = `<p>${r.error || 'Invalid link'}</p>`; return; }

    if (r.fullPullOut) {
      content.innerHTML = `<h3>Request ${r.id}</h3><p>This request was recorded as a <strong>full pull-out from the inventory</strong>, so nothing needs to be returned. Thank you!</p>`;
      return;
    }
    if (r.borrowReturnReportedAt) {
      content.innerHTML = `<p>You already reported this item returned on ${new Date(r.borrowReturnReportedAt).toLocaleString()}. The Container/Inventory Custodian will confirm shortly.</p>`;
      return;
    }

    content.innerHTML = `
      <h3>Request ${r.id}</h3>
      <p><strong>Item:</strong> ${((r.borrowLines && r.borrowLines.length) ? r.borrowLines : [{ itemId: r.itemId, description: r.itemDescription, quantity: r.quantity }]).map((l) => (l.itemId === 'OTHER' ? 'Other: ' : l.itemId + ' - ') + (l.description || '') + ' &times; ' + (l.quantity || 1)).join('<br/>')}</p>
      <p>Click below to let us know you have returned this item to the container. The Container/Inventory Custodian will inspect and confirm.</p>
      <div class="field"><label>Photo of the item as you return it (optional)</label><input id="retPhoto" type="file" accept="image/*" /></div>
      <button class="btn" id="reportBtn">I have returned this item</button>
      <div class="small" id="msg"></div>
    `;
    document.getElementById('reportBtn').addEventListener('click', async () => {
      const rb = document.getElementById('reportBtn'); rb.disabled = true; rb.textContent = 'Sending, please wait...';
      let photo = '';
      const pf = document.getElementById('retPhoto');
      try { if (pf && pf.files[0]) photo = await shrink(pf.files[0]); } catch (e) { document.getElementById('msg').textContent = e.message; rb.disabled = false; rb.textContent = 'I have returned this item'; return; }
      const res2 = await fetch(`/api/borrow-return/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo }) });
      const data = await res2.json();
      if (!res2.ok) { document.getElementById('msg').textContent = data.error || 'Failed'; rb.disabled = false; rb.textContent = 'I have returned this item'; return; }
      content.innerHTML = `<p>Thanks! We've let the Container/Inventory Custodian know. You'll receive a confirmation email once they've inspected the item.</p>`;
    });
  } catch (e) {
    content.innerHTML = `<p>Error: ${e.message}</p>`;
  }
}
load();
