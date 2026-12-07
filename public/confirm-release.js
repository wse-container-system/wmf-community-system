const params = new URLSearchParams(window.location.search);
const token = params.get('token');
const content = document.getElementById('content');

function setupSigPad(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.strokeStyle = '#0f2a3d';
  let drawing = false;
  function pos(e) { const rect = canvas.getBoundingClientRect(); const p = e.touches ? e.touches[0] : e; return { x: p.clientX - rect.left, y: p.clientY - rect.top }; }
  function start(e) { drawing = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); e.preventDefault(); }
  function move(e) { if (!drawing) return; const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); e.preventDefault(); }
  function end() { drawing = false; }
  canvas.addEventListener('mousedown', start); canvas.addEventListener('mousemove', move); window.addEventListener('mouseup', end);
  canvas.addEventListener('touchstart', start, { passive: false }); canvas.addEventListener('touchmove', move, { passive: false }); canvas.addEventListener('touchend', end);

  // Option to upload a picture of a signature instead of drawing it.
  (function addUpload() {
    if (!canvas.parentNode) return;
    const lab = document.createElement('label');
    lab.className = 'btn secondary sig-upload';
    lab.style.cssText = 'display:inline-block;cursor:pointer;margin-left:8px;';
    lab.innerHTML = 'Upload a signature image<input type="file" accept="image/*" style="display:none;" />';
    let nx = canvas.nextElementSibling; while (nx && nx.tagName !== 'BUTTON' && nx.tagName !== 'LABEL') nx = nx.nextElementSibling;
    if (nx && nx.tagName === 'BUTTON') nx.insertAdjacentElement('afterend', lab); else canvas.parentNode.appendChild(lab);
    lab.querySelector('input').addEventListener('change', (ev) => {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        const img = new Image();
        img.onload = () => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          const sc = Math.min(canvas.width / img.width, canvas.height / img.height, 1);
          const w = img.width * sc, h = img.height * sc;
          ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
          canvas.classList.remove('invalid');
        };
        img.onerror = () => alert('That file is not a picture.');
        img.src = rd.result;
      };
      rd.readAsDataURL(f); ev.target.value = '';
    });
  })();
  return {
    clear: () => ctx.clearRect(0, 0, canvas.width, canvas.height),
    isEmpty: () => { const b = document.createElement('canvas'); b.width = canvas.width; b.height = canvas.height; return canvas.toDataURL() === b.toDataURL(); },
    dataUrl: () => canvas.toDataURL('image/png')
  };
}

async function loadBatch(bt) {
  try {
    const res = await fetch(`/api/release-batch/${bt}`);
    const r = await res.json();
    if (!res.ok) { content.innerHTML = `<p>${r.error || 'Invalid link'}</p>`; return; }
    const b = r.batch;
    if (b.status !== 'Awaiting Chris') { content.innerHTML = `<p>This batch was already ${b.status === 'Verified' ? 'confirmed' : b.status.toLowerCase()}${b.chrisSignedAt ? ' on ' + new Date(b.chrisSignedAt).toLocaleString() : ''}.</p>`; return; }
    content.innerHTML = `
      <h3>Request ${r.id} - Batch ${b.number}</h3>
      <p><strong>Requester:</strong> ${r.requesterName}<br/><strong>Approved by:</strong> ${r.approverName || '-'}<br/><strong>Taken by:</strong> ${b.managerName}</p>
      <p class="small">Please physically count the item(s) below, then sign to confirm and release them. Inventory is updated once you confirm. Released so far: ${r.progress.done} of ${r.progress.total} (before this batch).</p>
      <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;">
        <tr><th>#</th><th>Item ID</th><th>Size</th><th>Qty in this batch</th></tr>
        ${b.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${l.itemId}</td><td>${l.size || ''}</td><td><strong>${l.quantity}</strong></td></tr>`).join('')}
      </table>
      <div class="field" style="margin-top:14px;"><label>Signed by</label><div style="font-weight:700;font-size:16px;">${r.signerName}</div></div>
      <div class="field"><label>Signature</label>
        <canvas id="sigPad" class="sigpad" width="360" height="120"></canvas><br/>
        <button type="button" class="btn secondary" id="sigClear">Clear</button>
      </div>
      <button class="btn" id="approveBtn">Confirm Count &amp; Release</button>
      <button class="btn danger" id="rejectBtn">Reject</button>
      <div class="small" id="msg"></div>`;
    const pad = setupSigPad(document.getElementById('sigPad'));
    document.getElementById('sigClear').addEventListener('click', () => pad.clear());
    async function submit(decision) {
      const msg = document.getElementById('msg');
      if (pad.isEmpty()) { msg.textContent = 'Please sign before submitting.'; return; }
      const res2 = await fetch(`/api/release-batch/${bt}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, signatureDataUrl: pad.dataUrl() }) });
      const data = await res2.json();
      if (!res2.ok) { msg.textContent = data.error || 'Failed'; return; }
      content.innerHTML = `<p>Thank you - batch ${b.number} of ${r.id} has been ${decision}.</p>`;
    }
    document.getElementById('approveBtn').addEventListener('click', () => submit('Approved'));
    document.getElementById('rejectBtn').addEventListener('click', () => submit('Rejected'));
  } catch (e) { content.innerHTML = `<p>Error loading batch: ${e.message}</p>`; }
}

async function load() {
  if (params.get('batch')) return loadBatch(params.get('batch'));
  if (!token) { content.innerHTML = '<p>Missing token.</p>'; return; }
  try {
    const res = await fetch(`/api/confirm-release/${token}`);
    const r = await res.json();
    if (!res.ok) { content.innerHTML = `<p>${r.error || 'Invalid link'}</p>`; return; }

    const isKeyHolder = r.type === 'Key Holder Waiver Record';
    const alreadyDecided = isKeyHolder ? r.shameeraDecision : r.chrisDecision;
    const decidedBy = isKeyHolder ? r.shameeraName : r.chrisName;
    const decidedAt = isKeyHolder ? r.shameeraSignedAt : r.chrisSignedAt;
    if (alreadyDecided) {
      content.innerHTML = `<p>This request was already ${alreadyDecided} by ${decidedBy} on ${new Date(decidedAt).toLocaleString()}.</p>`;
      return;
    }

    const isAccessRequest = isKeyHolder && r.subType === 'Access Request';
    const khLabel = isAccessRequest ? 'Container Access Request' : 'Key Holder Waiver Record';
    const detailsHtml = isKeyHolder ? `
      <p><strong>${isAccessRequest ? 'Requester' : 'Key Holder'}:</strong> ${r.requesterName}<br/>
      <strong>Role/Department:</strong> ${r.role || '-'}<br/>
      ${isAccessRequest
        ? `<strong>Purpose:</strong> ${r.purpose || '-'}<br/><strong>Date Required:</strong> ${r.requiredDate || '-'}`
        : `<strong>Reason for Access:</strong> ${r.accessReason || '-'}`}<br/>
      <strong>Signed by Paola:</strong> ${r.approverName || '-'}</p>
      <p class="small">Please sign below as witness to this ${khLabel}.</p>
    ` : `
      <p><strong>Requester:</strong> ${r.requesterName}<br/>
      <strong>${r.type === 'Giveaway/Merchandise Return or Exchange' ? 'Reason' : 'Approved by'}:</strong> ${r.type === 'Giveaway/Merchandise Return or Exchange' ? (r.reason || '-') : (r.approverName || '-')}<br/>
      <strong>Prepared by:</strong> ${r.managerName || '-'}</p>
      <p class="small">Please physically count the item(s) below against this list, then sign to confirm and release them. This is the final step - inventory will be updated once you confirm.</p>
      <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;">
        <tr><th>#</th><th>Item ID</th><th>Qty</th></tr>
        ${(r.itemLines || []).map((l, i) => `<tr><td>${i + 1}</td><td>${l.lineType === 'replacement' ? 'Replacement: ' : (l.lineType === 'return' ? 'Returned: ' : '')}${l.itemId}</td><td>${l.quantity}</td></tr>`).join('')}
      </table>
    `;
    content.innerHTML = `
      <h3>Request ${r.id}</h3>
      ${detailsHtml}
      ${r.signerName ? `<div class="field" style="margin-top:14px;"><label>Signed by</label><div style="font-weight:700;font-size:16px;">${r.signerName}</div></div>` : '<div class="field" style="margin-top:14px;"><label>Your Name</label><input id="chrisName" /></div>'}
      <div class="field"><label>Signature</label>
        <canvas id="sigPad" class="sigpad" width="360" height="120"></canvas><br/>
        <button type="button" class="btn secondary" id="sigClear">Clear</button>
      </div>
      <button class="btn" id="approveBtn">${isKeyHolder ? 'Sign as Witness' : 'Confirm Count &amp; Release'}</button>
      <button class="btn danger" id="rejectBtn">${isKeyHolder ? 'Decline' : 'Reject'}</button>
      <div class="small" id="msg"></div>
    `;
    const pad = setupSigPad(document.getElementById('sigPad'));
    document.getElementById('sigClear').addEventListener('click', () => pad.clear());
    async function submit(decision) {
      const msg = document.getElementById('msg');
      const chrisName = r.signerName || document.getElementById('chrisName').value.trim();
      if (!chrisName) { msg.textContent = 'Please enter your name.'; return; }
      if (pad.isEmpty()) { msg.textContent = 'Please sign before submitting.'; return; }
      const res2 = await fetch(`/api/confirm-release/${token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, chrisName, signatureDataUrl: pad.dataUrl() })
      });
      const data = await res2.json();
      if (!res2.ok) { msg.textContent = data.error || 'Failed'; return; }
      content.innerHTML = `<p>Thank you — request ${r.id} has been ${decision}.</p>`;
    }
    document.getElementById('approveBtn').addEventListener('click', () => submit('Approved'));
    document.getElementById('rejectBtn').addEventListener('click', () => submit('Rejected'));
  } catch (e) {
    content.innerHTML = `<p>Error loading request: ${e.message}</p>`;
  }
}
load();
