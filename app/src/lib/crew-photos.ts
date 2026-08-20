/**
 * Crew photos + card-expand + offline helpers (v2 M3.5 Task #8 — 2026-08-20).
 *
 * The crew app's /app/crew/today page needs three behaviors beyond what
 * the existing /app/crew surface ships:
 *
 *   1. **Photos section** on each today card (before/after buttons +
 *      thumbnail strip + lightbox). The exact same upload flow as
 *      the office's schedule popup (`lib/schedule-popup.ts`) — we
 *      reuse the existing /api/schedule/entries/:id/photos endpoints
 *      (the office-created routes don't gate on tier, only on auth).
 *   2. **Expandable entry card** — tap a card to reveal the full
 *      address + notes + the building's geofence radius + the
 *      customer's contact name (if present) + a distance-from-current
 *      hint when not yet clocked in.
 *   3. **Offline detection** — wrap every fetch with a check for
 *      `navigator.onLine === false` so the crew sees a clear "You're
 *      offline" toast instead of a generic "Network error" on a
 *      flaky connection at a job site.
 *
 * The shared photo flow lives here as pure-ish helpers (returns
 * closures / configuration objects, no IIFE — the caller wires them
 * into the page's IIFE). This keeps the main page file from growing
 * past its current ~1050 lines.
 *
 * Lock-in: source-read tests in v2-m3-5-crew-app.test.ts pin every
 * piece (the 3 helper functions, the export shape, the photo
 * endpoints used, the offline-check pattern).
 */

import { escape } from './page';

// Local helper — shared page.ts only exports `escape` (HTML-body
// escape); for attribute escapes (used inside data-crew-*="..." 
// attribute values), we do our own. The escape rule is: & → &amp;,
// " → &quot;, < → &lt;, > → &gt; — sufficient for the data-* +
// href values we render.
function escapeAttr(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Re-export for the caller so they don't need a second import.
export { escape, escapeAttr };

// ----------------------------------------------------------------------------
// 1. Photos section helpers
// ----------------------------------------------------------------------------

/**
 * Render the per-card photos section markup (before/after buttons +
 * thumbnail grids). Pure HTML — no JS. The JS state lives in
 * `crewPhotosScript()` below.
 *
 * Photos are optional by default; the soft warning + required
 * behavior is wired through the office's schedule popup already.
 * The crew side follows the same pattern for visual consistency.
 */
export function renderCrewPhotosSection(entryId: string): string {
  const safeId = escapeAttr(entryId);
  return `
    <div class="crew-photos" data-crew-photos-entry-id="${safeId}">
      <div class="crew-photos-section">
        <div class="crew-photos-row">
          <span class="crew-photos-label">Before</span>
          <span class="crew-photos-count" data-crew-photos-count="before">0/1</span>
        </div>
        <div class="crew-photos-grid" data-crew-photos-grid="before"></div>
        <div class="crew-photos-actions">
          <button type="button" class="crew-photo-btn" data-crew-photos-capture="before" data-crew-photos-source="camera">📷 Before</button>
          <button type="button" class="crew-photo-btn crew-photo-btn-ghost" data-crew-photos-capture="before" data-crew-photos-source="file">📁 Upload</button>
        </div>
      </div>
      <div class="crew-photos-section">
        <div class="crew-photos-row">
          <span class="crew-photos-label">After</span>
          <span class="crew-photos-count" data-crew-photos-count="after">0/1</span>
        </div>
        <div class="crew-photos-grid" data-crew-photos-grid="after"></div>
        <div class="crew-photos-actions">
          <button type="button" class="crew-photo-btn" data-crew-photos-capture="after" data-crew-photos-source="camera">📷 After</button>
          <button type="button" class="crew-photo-btn crew-photo-btn-ghost" data-crew-photos-capture="after" data-crew-photos-source="file">📁 Upload</button>
        </div>
      </div>
      <div class="crew-photos-warning" data-crew-photos-warning hidden></div>
    </div>
  `;
}

/**
 * Build the CSS for the photos section (mobile-first, fits inside
 * the existing 480px column).
 */
export function renderCrewPhotosStyles(): string {
  return `
    .crew-photos { margin-top: 14px; display: flex; flex-direction: column; gap: 12px; }
    .crew-photos-section { background: rgba(255,255,255,0.03); border: 1px solid var(--rule); border-radius: 10px; padding: 10px 12px; }
    .crew-photos-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
    .crew-photos-label { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--paper-2); }
    .crew-photos-count { font-size: 11px; color: var(--paper-3); }
    .crew-photos-count.is-complete { color: #b4d9b6; font-weight: 600; }
    .crew-photos-grid { display: flex; flex-wrap: wrap; gap: 6px; min-height: 56px; }
    .crew-photo-tile { position: relative; width: 56px; height: 56px; border-radius: 6px; overflow: hidden; background: rgba(255,255,255,0.06); border: 1px solid var(--rule); }
    .crew-photo-tile img { width: 100%; height: 100%; object-fit: cover; }
    .crew-photo-tile.pending { display: flex; align-items: center; justify-content: center; font-size: 10px; color: var(--paper-3); }
    .crew-photo-tile.failed { display: flex; align-items: center; justify-content: center; font-size: 10px; color: #f0b8a8; cursor: pointer; }
    .crew-photo-tile-delete { position: absolute; top: 2px; right: 2px; background: rgba(0,0,0,0.6); color: white; border: 0; border-radius: 4px; width: 18px; height: 18px; font-size: 12px; line-height: 1; cursor: pointer; padding: 0; }
    .crew-photos-actions { display: flex; gap: 6px; margin-top: 8px; }
    .crew-photo-btn { flex: 1; background: rgba(255,255,255,0.08); border: 1px solid var(--rule); border-radius: 8px; padding: 8px 10px; color: var(--paper); font-family: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }
    .crew-photo-btn-ghost { background: transparent; }
    .crew-photo-btn:active { background: rgba(255,255,255,0.16); }
    .crew-photo-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .crew-photos-warning { background: rgba(199, 90, 60, 0.18); color: #f0b8a8; padding: 8px 12px; border-radius: 8px; font-size: 12px; }
  `;
}

/**
 * Build the JS handler for the photos section. Designed to be
 * stringified into the page's IIFE. Returns a function the caller
 * invokes once per card to attach the handler.
 *
 * The pattern mirrors the office popup's flow (lib/schedule-popup.ts
 * lines 820-1265) — refreshPhotos() → renderPhotos() → upload
 * pendingFile → re-render. Differences: (1) the entry id is read from
 * the section's data-crew-photos-entry-id, (2) the photos grid
 * + counts + warning live inside the section, (3) the camera
 * capture modal is shared with the office flow (getUserMedia
 * rear-camera + canvas.toBlob('image/jpeg', 0.9)).
 */
export function buildCrewPhotosHandler(opts: {
  /**
   * The page's toast helper. Captured by the photos IIFE from the
   * outer scope (the page's main script defines `showToast(msg, kind, ms)`).
   * Optional in the type so the call site can pass `{}` and rely on
   * the runtime capture via `typeof showToast !== 'undefined' ? showToast : null`.
   * Kept in the signature for documentation + future explicit-pass use cases.
   */
  showToast?: (msg: string, kind: 'success' | 'error' | 'warn' | '', ms?: number) => void;
  /** 'You're offline' fallback toast message. */
  offlineMessage?: string;
} = {}): string {
  // Returned code runs inside the page's IIFE. It walks the DOM,
  // attaches one refresh handler per section, and wires the
  // capture buttons + delete buttons + lightbox click.
  //
  // The IIFE captures `showToast` from the enclosing scope (the
  // page's main script) — that's why we wrap the body in a new
  // IIFE that accepts `showToast` as a parameter and threads it
  // through. The caller writes `(function (showToast) { ... })(showToast)`.
  return `
    (function (showToast) {
      var photoSections = document.querySelectorAll('[data-crew-photos-entry-id]');
      if (!photoSections.length) return;

      var offlineMessage = ${JSON.stringify(opts.offlineMessage ?? "You're offline. Reconnect to upload photos.")};

      function photoBytesUrl(entryId, photoId) {
        return '/api/schedule/entries/' + encodeURIComponent(entryId) + '/photos/' + encodeURIComponent(photoId) + '/bytes';
      }

      function isOffline() {
        return navigator.onLine === false;
      }

      // ---- refresh + render per section ----
      photoSections.forEach(function (section) {
        var entryId = section.getAttribute('data-crew-photos-entry-id');
        if (!entryId) return;

        var currentPhotos = [];

        function refreshPhotos() {
          if (isOffline()) {
            // Silently skip — the offline toast already fired.
            return;
          }
          fetch('/api/schedule/entries/' + encodeURIComponent(entryId) + '/photos', {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }).then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            return r.json();
          }).then(function (data) {
            currentPhotos = data.photos || [];
            renderPhotos();
            renderWarning();
          }).catch(function () { /* silent */ });
        }

        function renderPhotos() {
          var beforeGrid = section.querySelector('[data-crew-photos-grid="before"]');
          var afterGrid = section.querySelector('[data-crew-photos-grid="after"]');
          var beforeCount = section.querySelector('[data-crew-photos-count="before"]');
          var afterCount = section.querySelector('[data-crew-photos-count="after"]');
          if (!beforeGrid || !afterGrid || !beforeCount || !afterCount) return;

          function renderGrid(grid, photos) {
            grid.innerHTML = '';
            photos.forEach(function (p) {
              var tile = document.createElement('div');
              tile.className = 'crew-photo-tile' + (p.status === 'pending' ? ' pending' : p.status === 'failed' ? ' failed' : '');
              tile.setAttribute('data-photo-id', p.id);
              if (p.status === 'pending') {
                tile.textContent = '…';
              } else if (p.status === 'failed') {
                tile.textContent = 'Retry';
                tile.addEventListener('click', function () { deleteAndRetry(p.id); });
              } else {
                var img = document.createElement('img');
                img.src = photoBytesUrl(entryId, p.id);
                img.alt = p.kind + ' photo';
                img.loading = 'lazy';
                tile.appendChild(img);
                tile.addEventListener('click', function () { openLightbox(p, currentPhotos); });
                var del = document.createElement('button');
                del.type = 'button';
                del.className = 'crew-photo-tile-delete';
                del.setAttribute('aria-label', 'Delete photo');
                del.textContent = '×';
                del.addEventListener('click', function (ev) {
                  ev.stopPropagation();
                  if (!confirm('Delete this photo?')) return;
                  deletePhoto(p.id);
                });
                tile.appendChild(del);
              }
              grid.appendChild(tile);
            });
          }

          var before = currentPhotos.filter(function (p) { return p.kind === 'before' && p.status === 'uploaded'; });
          var after = currentPhotos.filter(function (p) { return p.kind === 'after' && p.status === 'uploaded'; });
          renderGrid(beforeGrid, currentPhotos.filter(function (p) { return p.kind === 'before'; }));
          renderGrid(afterGrid, currentPhotos.filter(function (p) { return p.kind === 'after'; }));
          beforeCount.textContent = before.length + '/1';
          afterCount.textContent = after.length + '/1';
          beforeCount.classList.toggle('is-complete', before.length >= 1);
          afterCount.classList.toggle('is-complete', after.length >= 1);
        }

        function renderWarning() {
          var warn = section.querySelector('[data-crew-photos-warning]');
          if (!warn) return;
          var beforeCount = currentPhotos.filter(function (p) { return p.kind === 'before' && p.status === 'uploaded'; }).length;
          var afterCount = currentPhotos.filter(function (p) { return p.kind === 'after' && p.status === 'uploaded'; }).length;
          // Only show a soft hint, never block — the office may not require photos.
          var hasBoth = beforeCount >= 1 && afterCount >= 1;
          warn.hidden = hasBoth;
          if (!hasBoth) {
            warn.textContent = 'Snap before + after to complete the proof of work. Optional by default.';
          }
        }

        // ---- lightbox ----
        var lightboxEl = null;
        function openLightbox(photo, allPhotos) {
          if (lightboxEl && lightboxEl.parentNode) lightboxEl.parentNode.removeChild(lightboxEl);
          lightboxEl = document.createElement('div');
          lightboxEl.className = 'photo-lightbox-wrap';
          lightboxEl.setAttribute('role', 'dialog');
          lightboxEl.setAttribute('aria-modal', 'true');
          var idx = allPhotos.findIndex(function (p) { return p.id === photo.id; });
          lightboxEl.innerHTML =
            '<div class="photo-lightbox">' +
              '<button class="photo-lightbox-close" type="button" aria-label="Close">×</button>' +
              '<button class="photo-lightbox-prev" type="button" aria-label="Previous">‹</button>' +
              '<img class="photo-lightbox-img" alt="">' +
              '<button class="photo-lightbox-next" type="button" aria-label="Next">›</button>' +
              '<div class="photo-lightbox-meta">' +
                '<span class="photo-lightbox-kind"></span>' +
              '</div>' +
              '<button class="photo-lightbox-delete btn btn-ghost" type="button" style="color:var(--danger);">Delete</button>' +
            '</div>';
          document.body.appendChild(lightboxEl);
          lightboxEl.addEventListener('click', function (ev) {
            if (ev.target === lightboxEl) closeLightbox();
          });
          lightboxEl.querySelector('.photo-lightbox-close').addEventListener('click', closeLightbox);
          lightboxEl.querySelector('.photo-lightbox-delete').addEventListener('click', function () {
            if (!confirm('Delete this photo?')) return;
            closeLightbox();
            deletePhoto(photo.id);
          });
          lightboxEl.querySelector('.photo-lightbox-prev').addEventListener('click', function () {
            idx = (idx - 1 + allPhotos.length) % allPhotos.length;
            showAt(idx);
          });
          lightboxEl.querySelector('.photo-lightbox-next').addEventListener('click', function () {
            idx = (idx + 1) % allPhotos.length;
            showAt(idx);
          });
          function showAt(i) {
            var p = allPhotos[i];
            if (!p) return;
            lightboxEl.querySelector('.photo-lightbox-img').src = photoBytesUrl(entryId, p.id);
            lightboxEl.querySelector('.photo-lightbox-kind').textContent = p.kind;
          }
          showAt(idx);
        }
        function closeLightbox() {
          if (lightboxEl && lightboxEl.parentNode) lightboxEl.parentNode.removeChild(lightboxEl);
          lightboxEl = null;
        }
        document.addEventListener('keydown', function (e) {
          if (!lightboxEl) return;
          if (e.key === 'Escape') closeLightbox();
          if (e.key === 'ArrowLeft') lightboxEl.querySelector('.photo-lightbox-prev').click();
          if (e.key === 'ArrowRight') lightboxEl.querySelector('.photo-lightbox-next').click();
        });

        // ---- capture flow ----
        var fileInput = null;
        function ensureFileInput() {
          if (fileInput) return fileInput;
          fileInput = document.createElement('input');
          fileInput.type = 'file';
          fileInput.accept = 'image/*';
          fileInput.style.display = 'none';
          document.body.appendChild(fileInput);
          return fileInput;
        }
        var pendingKind = null;
        var pendingFile = null;
        function isMobileCapture() {
          var ua = navigator.userAgent || '';
          if (/Android|iPhone|iPad|iPod|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
          if (navigator.maxTouchPoints && navigator.maxTouchPoints > 1) return true;
          return false;
        }
        section.addEventListener('click', function (ev) {
          var btn = ev.target.closest('[data-crew-photos-capture]');
          if (!btn) return;
          var kind = btn.getAttribute('data-crew-photos-capture');
          var source = btn.getAttribute('data-crew-photos-source');
          pendingKind = kind;
          if (isOffline()) {
            showToast(offlineMessage, 'error', 5000);
            return;
          }
          if (source === 'file' || !isMobileCapture()) {
            var inp = ensureFileInput();
            inp.value = '';
            inp.onchange = function () {
              var f = inp.files && inp.files[0];
              if (!f) return;
              pendingFile = f;
              uploadPending();
            };
            inp.click();
            return;
          }
          captureViaGetUserMedia();
        });

        function captureViaGetUserMedia() {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            var inp = ensureFileInput();
            inp.value = ''; inp.click();
            return;
          }
          navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
            .then(function (stream) {
              var cam = document.createElement('div');
              cam.className = 'photo-camera-wrap';
              cam.innerHTML =
                '<div class="photo-camera">' +
                  '<video autoplay playsinline muted></video>' +
                  '<div class="photo-camera-actions">' +
                    '<button type="button" class="btn btn-ghost" data-camera-action="cancel">Cancel</button>' +
                    '<button type="button" class="btn btn-primary" data-camera-action="shutter">📷 Capture</button>' +
                  '</div>' +
                '</div>';
              document.body.appendChild(cam);
              var video = cam.querySelector('video');
              video.srcObject = stream;
              function cleanup() {
                stream.getTracks().forEach(function (t) { t.stop(); });
                if (cam.parentNode) cam.parentNode.removeChild(cam);
              }
              cam.querySelector('[data-camera-action="cancel"]').addEventListener('click', cleanup);
              cam.querySelector('[data-camera-action="shutter"]').addEventListener('click', function () {
                var canvas = document.createElement('canvas');
                canvas.width = video.videoWidth || 1280;
                canvas.height = video.videoHeight || 960;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                canvas.toBlob(function (blob) {
                  cleanup();
                  if (!blob) { showToast('Camera capture failed.', 'error', 5000); return; }
                  pendingFile = blob;
                  uploadPending();
                }, 'image/jpeg', 0.9);
              });
            })
            .catch(function () {
              var inp = ensureFileInput();
              inp.value = ''; inp.click();
            });
        }

        function uploadPending() {
          if (!entryId || !pendingKind || !pendingFile) return;
          var capturedAt = Date.now();
          var contentType = pendingFile.type || 'image/jpeg';
          var sizeBytes = pendingFile.size;
          // 1. Initiate.
          fetch('/api/schedule/entries/' + encodeURIComponent(entryId) + '/photos', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              kind: pendingKind,
              capturedAt: capturedAt,
              contentType: contentType,
              sizeBytes: sizeBytes,
            }),
          })
            .then(function (r) {
              if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
              return r.json();
            })
            .then(function (init) {
              // 2. PUT bytes.
              return fetch(init.uploadUrl, {
                method: 'PUT', credentials: 'include',
                headers: { 'Content-Type': contentType },
                body: pendingFile,
              }).then(function (r2) {
                if (!r2.ok) return r2.text().then(function (t) { throw new Error(t || ('HTTP ' + r2.status)); });
                return r2.json();
              });
            })
            .then(function () {
              pendingKind = null; pendingFile = null;
              showToast('Photo uploaded ✓', 'success', 2000);
              refreshPhotos();
            })
            .catch(function (err) {
              var msg = (err && err.message) || 'Upload failed.';
              if (isOffline()) msg = offlineMessage;
              showToast(msg, 'error', 5000);
            });
        }

        function deletePhoto(photoId) {
          if (isOffline()) { showToast(offlineMessage, 'error', 5000); return; }
          fetch('/api/schedule/entries/' + encodeURIComponent(entryId) + '/photos/' + encodeURIComponent(photoId), {
            method: 'DELETE', credentials: 'include',
          }).then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            return r.json();
          }).then(function () {
            showToast('Photo deleted.', 'success', 2000);
            refreshPhotos();
          }).catch(function (err) {
            showToast((err && err.message) || 'Delete failed.', 'error', 5000);
          });
        }

        function deleteAndRetry(photoId) {
          deletePhoto(photoId);
        }

        // Initial render.
        refreshPhotos();
      });

      // ---- global offline detector ----
      window.addEventListener('offline', function () {
        if (typeof showToast === 'function') showToast(offlineMessage, 'error', 5000);
      });
      window.addEventListener('online', function () {
        if (typeof showToast === 'function') showToast('Back online.', 'success', 2000);
      });
    })(typeof showToast !== 'undefined' ? showToast : null);
  `;
}

// ----------------------------------------------------------------------------
// 2. Expandable entry card
// ----------------------------------------------------------------------------

/**
 * Render the expandable details block inside a today card. Hidden
 * by default — toggled by tap on the card body. Contains the full
 * address + notes + the building's geofence radius + a distance
 * hint (if geolocation is available).
 */
export function renderCrewCardExpanded(opts: {
  entryId: string;
  address: string | null;
  notes: string | null;
  geofenceRadiusM: number;
  customerName: string | null;
}): string {
  const addressLine = opts.address ? escape(opts.address) : 'Address not set';
  const notesBlock = opts.notes
    ? `<div class="crew-card-detail-row"><span class="crew-card-detail-label">Notes</span><div class="crew-card-detail-notes">${escape(opts.notes)}</div></div>`
    : '';
  const customerBlock = opts.customerName
    ? `<div class="crew-card-detail-row"><span class="crew-card-detail-label">Customer</span><div>${escape(opts.customerName)}</div></div>`
    : '';
  const geofenceLine = opts.geofenceRadiusM > 0
    ? `<div class="crew-card-detail-row"><span class="crew-card-detail-label">Geofence</span><div><span data-crew-card-geofence="${escapeAttr(opts.entryId)}">${opts.geofenceRadiusM}m</span> from the address</div></div>`
    : `<div class="crew-card-detail-row"><span class="crew-card-detail-label">Geofence</span><div class="muted">Disabled</div></div>`;
  const distanceBlock = `<div class="crew-card-detail-row" data-crew-card-distance-row="${escapeAttr(opts.entryId)}" hidden><span class="crew-card-detail-label">Distance</span><div data-crew-card-distance="${escapeAttr(opts.entryId)}">—</div></div>`;

  return `
    <div class="crew-card-expanded" data-crew-card-expanded="${escapeAttr(opts.entryId)}" hidden>
      <div class="crew-card-detail-row"><span class="crew-card-detail-label">Address</span><div>${addressLine}</div></div>
      ${customerBlock}
      ${notesBlock}
      ${geofenceLine}
      ${distanceBlock}
    </div>
  `;
}

/** CSS for the expanded card + the expand toggle hint. */
export function renderCrewExpandStyles(): string {
  return `
    .crew-card { cursor: pointer; }
    .crew-card[data-expanded="1"] { padding-bottom: 6px; }
    .crew-card-expand-hint { font-size: 11px; color: var(--paper-3); margin-top: 8px; text-align: right; }
    .crew-card-expanded { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--rule); display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
    .crew-card-detail-row { display: flex; gap: 10px; align-items: flex-start; }
    .crew-card-detail-label { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--paper-3); flex-shrink: 0; min-width: 78px; padding-top: 2px; }
    .crew-card-detail-notes { color: var(--paper-2); line-height: 1.5; }
  `;
}

/** JS for the expand-toggle behavior. Run inside the page IIFE. */
export function buildCrewExpandHandler(): string {
  return `
    (function () {
      var cards = document.querySelectorAll('[data-entry-id]');
      cards.forEach(function (card) {
        var entryId = card.getAttribute('data-entry-id');
        if (!entryId) return;
        card.addEventListener('click', function (ev) {
          // Don't toggle when the user clicked a photo button or
          // the photos grid (we want the photos interactions to
          // work without collapsing the card).
          if (ev.target.closest('[data-crew-photos-capture], .crew-photo-tile, .crew-photo-tile-delete, button, a, input')) return;
          var exp = card.querySelector('[data-crew-card-expanded]');
          if (!exp) return;
          var open = card.getAttribute('data-expanded') === '1';
          if (open) {
            exp.hidden = true;
            card.removeAttribute('data-expanded');
          } else {
            exp.hidden = false;
            card.setAttribute('data-expanded', '1');
            // Best-effort distance from current location, if the
            // building has lat/lng + the user grants geolocation.
            tryFetchDistance(entryId, card);
          }
        });
      });

      function tryFetchDistance(entryId, card) {
        var row = card.querySelector('[data-crew-card-distance-row="' + entryId + '"]');
        var cell = card.querySelector('[data-crew-card-distance="' + entryId + '"]');
        if (!row || !cell) return;
        if (!navigator.geolocation || !navigator.geolocation.getCurrentPosition) return;
        navigator.geolocation.getCurrentPosition(function (pos) {
          // We don't have the building lat/lng on the client here
          // (the office API doesn't return it; only the office UI
          // shows the map). So we surface "GPS acquired" + the
          // recorded geofence radius and let the crew member
          // compare against their own sense of distance. The
          // authoritative geofence check is server-side on
          // POST /api/crew/clock-in (we never trust the client).
          row.hidden = false;
          cell.textContent = 'GPS acquired — you can clock in once you reach the geofence radius.';
        }, function () {
          // Silent — geolocation optional on the expand-only flow.
        }, { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 });
      }
    })();
  `;
}

// ----------------------------------------------------------------------------
// 3. Offline detector (used by the existing clock-in/out handlers)
// ----------------------------------------------------------------------------

/**
 * Returns a `safeFetch` wrapper that pre-checks navigator.onLine
 * and shows a friendly toast instead of a generic "Network error".
 * The wrapper preserves the native fetch API (callers can `.then()`,
 * `.catch()`, etc.) so it's a drop-in replacement.
 *
 * Usage in the page IIFE:
 *   safeFetch('/api/crew/clock-in', opts, showToast, offlineMessage)
 */
export function buildOfflineFetchWrapper(offlineMessage: string): string {
  return `
    window.safeFetch = function (url, opts, showToast) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (typeof showToast === 'function') showToast(${JSON.stringify(offlineMessage)}, 'error', 5000);
        return Promise.reject(new Error('offline'));
      }
      return fetch(url, opts);
    };
  `;
}

// ----------------------------------------------------------------------------
// (escapeAttr defined at the top of the file so the photos helper
// + the expand helper both share it.)
// ----------------------------------------------------------------------------
