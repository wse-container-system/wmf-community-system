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

async function load() {
  if (!token) { content.innerHTML = '<p>Missing token.</p>'; return; }
  try {
    const res = await fetch(`/api/approve/${token}`);
    const r = await res.json();
    if (!res.ok) { content.innerHTML = `<p>${r.error || 'Invalid link'}</p>`; return; }

    if (r.approverDecision) {
      content.innerHTML = `<p>This request was already ${r.approverDecision} by ${r.approverName} on ${new Date(r.approverSignedAt).toLocaleString()}.</p>`;
      return;
    }

    const isKeyHolder = r.type === 'Key Holder Waiver Record';
    const isAccessRequest = isKeyHolder && r.subType === 'Access Request';
    const detailsHtml = isKeyHolder ? `
      <p><strong>${isAccessRequest ? 'Requester' : 'Key Holder'}:</strong> ${r.requesterName} (${r.requesterEmail})<br/>
      <strong>Role/Department:</strong> ${r.role || '-'}<br/>
      ${isAccessRequest
        ? `<strong>Purpose:</strong> ${r.purpose || '-'}<br/><strong>Date Required:</strong> ${r.requiredDate || '-'}`
        : `<strong>Reason for Access:</strong> ${r.accessReason || '-'}<br/><strong>Date Access Granted:</strong> ${r.accessDate || '-'}`}
      </p>
    ` : `
      <p><strong>Requester:</strong> ${r.requesterName} (${r.requesterEmail})<br/>
      <strong>Event/Project:</strong> ${r.eventProject || '-'}<br/>
      <strong>Purpose:</strong> ${r.purpose || '-'}</p>
      <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;">
        <tr><th>#</th><th>Photo</th><th>Item ID</th><th>Qty</th><th>Size</th><th>Colour</th></tr>
        ${(r.itemLines || []).map((l, i) => `<tr><td>${i + 1}</td><td><img src="/data/photos/${encodeURIComponent(l.itemId)}.jpg" alt="" width="110" style="width:110px;height:auto;border-radius:6px;display:block;" onerror="this.replaceWith(document.createTextNode('No photo'))"></td><td>${l.itemId}</td><td>${l.quantity}</td><td>${l.size || ''}</td><td>${l.colour || ''}</td></tr>`).join('')}
      </table>
    `;
    content.innerHTML = `
      <h3>Request ${r.id}</h3>
      ${detailsHtml}
      <div class="field" style="margin-top:14px;"><label>Approver</label><div style="font-weight:700;font-size:16px;">${r.signerName || 'PAOLA ACOSTA'}</div></div>
      <div class="field"><label>Signature</label>
        <canvas id="sigPad" class="sigpad" width="360" height="120"></canvas><br/>
        <button type="button" class="btn secondary" id="sigClear">Clear</button>
      </div>
      <button class="btn" id="approveBtn">${isKeyHolder ? 'Sign' : 'Approve'}</button>
      <button class="btn danger" id="rejectBtn">${isKeyHolder ? 'Decline' : 'Reject'}</button>
      <div class="small" id="msg"></div>
    `;
    const pad = setupSigPad(document.getElementById('sigPad'));
    document.getElementById('sigClear').addEventListener('click', () => pad.clear());
    async function submit(decision) {
      const msg = document.getElementById('msg');
      if (pad.isEmpty()) { msg.textContent = 'Please sign before submitting.'; return; }
      const res2 = await fetch(`/api/approve/${token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, signatureDataUrl: pad.dataUrl() })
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
