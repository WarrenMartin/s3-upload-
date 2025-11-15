// frontend/main.js
// Simple multipart uploader that talks to the provided backend

const backendInput = document.getElementById('backend');
const filesInput = document.getElementById('files');
const uploadBtn = document.getElementById('uploadBtn');
const list = document.getElementById('list');

const PART_SIZE = 8 * 1024 * 1024; // 8 MiB
const CONCURRENCY = 4;
const MAX_RETRIES = 3;

uploadBtn.addEventListener('click', async () => {
  const backend = (backendInput.value || '').replace(/\/$/, '');
  if (!backend) return alert('Set backend base URL');
  const files = filesInput.files;
  if (!files || files.length === 0) return alert('Pick at least one file');

  for (const file of files) {
    await uploadFile(file, backend);
  }
});

function addFileRow(file) {
  const row = document.createElement('div');
  row.className = 'file-row';
  row.innerHTML = `<strong>${file.name}</strong> (${Math.round(file.size / (1024*1024))} MB)
    <div class="progress"><i></i></div>
    <div class="status"></div>`;
  list.appendChild(row);
  return row;
}

async function uploadFile(file, backend) {
  const row = addFileRow(file);
  const progressBar = row.querySelector('.progress > i');
  const status = row.querySelector('.status');

  status.textContent = 'Initializing...';

  // Create multipart upload
  const resp = await fetch(backend + '/create-multipart', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: file.name, contentType: file.type })
  });
  if (!resp.ok) { status.textContent = 'Failed to create multipart on server'; return; }
  const { uploadId, key } = await resp.json();

  // Compute parts
  const totalSize = file.size;
  const parts = [];
  let partNumber = 1;
  for (let offset = 0; offset < totalSize; offset += PART_SIZE) {
    const end = Math.min(offset + PART_SIZE, totalSize);
    parts.push({ partNumber, start: offset, end });
    partNumber++;
  }

  status.textContent = `Uploading ${parts.length} parts...`;

  const uploadedParts = [];
  let uploadedBytes = 0;

  // concurrency queue
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= parts.length) break;
      const p = parts[i];
      const blob = file.slice(p.start, p.end);

      // get presigned url
      let urlResp = await fetch(backend + '/presign-part', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, uploadId, partNumber: p.partNumber, contentType: file.type || 'application/octet-stream' })
      });
      if (!urlResp.ok) { status.textContent = 'Failed to get presigned url'; return; }
      const { url } = await urlResp.json();
          console.log('[uploadFile] presign-part response url:', url);

      // upload with retries (send to server proxy to avoid CORS)
      let attempt = 0;
      while (attempt < MAX_RETRIES) {
        try {
          const proxyUrl = `${backend}/upload-part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${p.partNumber}`;
          console.log('[uploadFile] sending part to proxy URL:', proxyUrl);
          const putResp = await fetch(proxyUrl, { method: 'PUT', body: blob, headers: { 'Content-Type': file.type || 'application/octet-stream' } });

          console.log('[uploadFile] proxy PUT response', { status: putResp.status, statusText: putResp.statusText });
          if (!putResp.ok) {
            let bodyText = '';
            try { bodyText = await putResp.text(); } catch (e) { bodyText = '<unreadable>'; }
            console.error('[uploadFile] proxy PUT failed', putResp.status, putResp.statusText, bodyText);
            throw new Error('Upload failed: ' + putResp.status + ' ' + putResp.statusText + '\n' + bodyText);
          }

          const json = await putResp.json();
          const etag = json.ETag || json.etag || json.ETag;
          uploadedParts.push({ PartNumber: p.partNumber, ETag: etag });
          uploadedBytes += (p.end - p.start);
          const pct = Math.round((uploadedBytes / totalSize) * 100);
          progressBar.style.width = pct + '%';
          status.textContent = `Uploaded part ${p.partNumber}/${parts.length} (${pct}%)`;
          break;
        } catch (err) {
          attempt++;
          if (attempt >= MAX_RETRIES) {
            status.textContent = `Part ${p.partNumber} failed after ${MAX_RETRIES} attempts`; throw err;
          }
          // small backoff
          await new Promise(r => setTimeout(r, 500 * attempt));
        }
      }
    }
  }

  // start workers
  const workers = Array.from({ length: Math.min(CONCURRENCY, parts.length) }, () => worker());
  try {
    await Promise.all(workers);
  } catch (err) {
    status.textContent = 'Upload failed: ' + err.message;
    console.error(err);
    return;
  }

  // Complete multipart - must supply parts sorted by PartNumber
  uploadedParts.sort((a,b) => a.PartNumber - b.PartNumber);
  const completeResp = await fetch(backend + '/complete-multipart', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, uploadId, parts: uploadedParts.map(p => ({ PartNumber: p.PartNumber, ETag: p.ETag })) })
  });
  if (!completeResp.ok) { status.textContent = 'Failed to complete multipart on server'; return; }
  const comp = await completeResp.json();
  progressBar.style.width = '100%';
  status.textContent = 'Completed. S3 Location: ' + (comp.Location || comp.Key || key);
}
