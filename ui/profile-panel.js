/**
 * Airline profile management panel (Fleet & Settings tab): career mode, quick profile edits,
 * save-as-copy, import/export and delete.
 */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

function uniqueId(base, existingIds) {
  let id = base.length >= 2 ? base : `${base}-profile`;
  let n = 2;
  while (existingIds.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  return id;
}

export function renderProfilePanel(root, ctx) {
  const profile = ctx.getProfile();
  const list = ctx.getProfileList();
  const ftlOptions = ctx.getFtlRulesets();
  const mode = ctx.getCareerMode();
  const meta = list.find((p) => p.id === profile.id);
  const isBuiltin = Boolean(profile.builtin || meta?.builtin);

  const rows = list.map((p) => `
    <tr>
      <td><strong>${esc(p.name)}</strong>${p.builtin ? ' <span class="badge badge-gold">built-in</span>' : ''}${p.id === profile.id ? ' <span class="badge badge-jade">active</span>' : ''}
        <div class="muted mono">${esc(p.airline.iata)} / ${esc(p.airline.icao)} · hub ${esc(p.hub)} · ${esc(p.fleetName)} × ${p.aircraftCount} · ${p.rotationCount} rotations · ${esc(p.ftl)}${p.sourceType === 'openflights' ? ' · OpenFlights' : ''}</div></td>
      <td style="text-align:right;white-space:nowrap;">
        ${p.id === profile.id ? '' : `<button type="button" class="btn btn-sm" data-profile-switch="${esc(p.id)}">Switch</button>`}
        ${p.builtin ? '' : `<button type="button" class="btn btn-sm btn-danger" data-profile-delete="${esc(p.id)}">Delete</button>`}
      </td>
    </tr>`).join('');

  root.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Airline Profiles</h2>
            <div class="muted">Switch airlines from the header, build new ones in <strong>Real Flights</strong>, or import a profile JSON file.</div>
          </div>
        </div>
        <div class="table-wrap"><table class="data-table"><tbody>${rows}</tbody></table></div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
          <button type="button" id="profile-export" class="btn">Export active profile</button>
          <label class="btn" style="cursor:pointer;">Import profile JSON<input id="profile-import" type="file" accept="application/json" class="hidden" /></label>
        </div>

        <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);">
          <span class="field-label">Career mode</span>
          <label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;margin-bottom:6px;">
            <input type="radio" name="career-mode" value="per-profile" ${mode === 'per-profile' ? 'checked' : ''} />
            <span><strong>Separate career per airline</strong> — each profile has its own hours, rank, logbook and stamps.</span>
          </label>
          <label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;">
            <input type="radio" name="career-mode" value="shared" ${mode === 'shared' ? 'checked' : ''} />
            <span><strong>One shared pilot career</strong> — hours, rank, logbook and stamps follow you across airlines; tails and bids stay per airline.</span>
          </label>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Customize "${esc(profile.name)}"</h3>
            <div class="muted">${isBuiltin ? 'Built-in profiles are read-only: edit the fields and use "Save as new profile".' : 'Edits are saved to profiles/' + esc(profile.id) + '.json.'}</div>
          </div>
        </div>
        <form id="profile-edit-form" style="display:grid;gap:10px;">
          <div class="grid-2" style="gap:10px;">
            <div><label for="pe-name" class="field-label">Profile name</label><input id="pe-name" class="input" value="${esc(profile.name)}" required /></div>
            <div><label for="pe-ftl" class="field-label">Flight / duty time rules</label>
              <select id="pe-ftl" class="select">${ftlOptions.map((f) => `<option value="${esc(f.id)}" ${f.id === profile.ftl ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select>
            </div>
            <div><label for="pe-title" class="field-label">Header title</label><input id="pe-title" class="input" value="${esc(profile.brand.title)}" /></div>
            <div><label for="pe-sub" class="field-label">Header subtitle</label><input id="pe-sub" class="input" value="${esc(profile.brand.subtitle)}" /></div>
            <div><label for="pe-sb" class="field-label">SimBrief airline code (ICAO)</label><input id="pe-sb" class="input mono" maxlength="3" value="${esc(profile.simbrief.airline)}" /></div>
            <div><label for="pe-cur" class="field-label">Currency (code · symbol · per USD)</label>
              <div style="display:flex;gap:6px;">
                <input id="pe-cur-code" class="input mono" maxlength="3" value="${esc(profile.currency.code)}" style="width:70px;" />
                <input id="pe-cur-sym" class="input mono" maxlength="4" value="${esc(profile.currency.symbol)}" style="width:60px;" />
                <input id="pe-cur-rate" type="number" step="0.0001" min="0.0001" class="input mono" value="${profile.currency.perUsd}" />
              </div>
            </div>
          </div>
          <div class="muted" style="font-size:12px;">Fares in rotations are stored in this currency; changing the rate does not rescale existing fares.</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="submit" class="btn btn-primary" ${isBuiltin ? 'disabled' : ''}>Save changes</button>
            <button type="button" id="pe-save-copy" class="btn">Save as new profile</button>
          </div>
        </form>
        <p class="muted" style="font-size:12px;margin:10px 0 0;">Airports, fleet, tails and rotations can be edited directly in the profile JSON (see README → Airline profiles), then re-imported here.</p>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-profile-switch]').forEach((btn) => btn.addEventListener('click', () => ctx.switchProfile(btn.dataset.profileSwitch)));

  root.querySelectorAll('[data-profile-delete]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.profileDelete;
    const target = list.find((p) => p.id === id);
    if (!window.confirm(`Delete profile "${target?.name || id}" and its saved career data? This cannot be undone.`)) return;
    try {
      await ctx.deleteProfile(id);
      ctx.showToast('Profile deleted.');
    } catch (err) {
      ctx.showToast(`Delete failed: ${err.message}`);
    }
  }));

  root.querySelectorAll('input[name="career-mode"]').forEach((input) => input.addEventListener('change', (e) => {
    if (e.target.checked) ctx.setCareerMode(e.target.value);
  }));

  function collectEdits(raw) {
    const next = JSON.parse(JSON.stringify(raw));
    next.name = root.querySelector('#pe-name').value.trim() || raw.name;
    next.ftl = root.querySelector('#pe-ftl').value;
    next.brand = { ...(next.brand || {}), title: root.querySelector('#pe-title').value.trim(), subtitle: root.querySelector('#pe-sub').value.trim() };
    next.simbrief = { ...(next.simbrief || {}), airline: root.querySelector('#pe-sb').value.trim().toUpperCase() };
    const rate = Number(root.querySelector('#pe-cur-rate').value);
    next.currency = {
      code: root.querySelector('#pe-cur-code').value.trim().toUpperCase() || 'USD',
      symbol: root.querySelector('#pe-cur-sym').value.trim() || '$',
      perUsd: rate > 0 ? rate : 1
    };
    return next;
  }

  root.querySelector('#profile-edit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isBuiltin) return;
    try {
      const raw = await ctx.fetchRawProfile(profile.id);
      await ctx.saveProfile(collectEdits(raw), { overwrite: true });
      ctx.showToast('Profile saved.');
      await ctx.onProfileSaved(profile.id);
    } catch (err) {
      ctx.showToast(`Save failed: ${err.message}`);
    }
  });

  root.querySelector('#pe-save-copy')?.addEventListener('click', async () => {
    try {
      const raw = await ctx.fetchRawProfile(profile.id);
      const next = collectEdits(raw);
      const ids = new Set(list.map((p) => p.id));
      next.id = uniqueId(slugify(next.name), ids);
      if (next.name === raw.name) next.name = `${raw.name} (copy)`;
      delete next.builtin;
      next.source = { ...(raw.source || {}), type: raw.source?.type === 'builtin' ? 'custom' : (raw.source?.type || 'custom'), copiedFrom: raw.id };
      const saved = await ctx.saveProfile(next, { overwrite: false });
      ctx.showToast(`Saved "${saved.name}".`);
      await ctx.switchProfile(saved.id);
    } catch (err) {
      ctx.showToast(`Save failed: ${err.message}`);
    }
  });

  root.querySelector('#profile-export')?.addEventListener('click', async () => {
    try {
      const raw = await ctx.fetchRawProfile(profile.id);
      const blob = new Blob([`${JSON.stringify(raw, null, 2)}\n`], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${profile.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      ctx.showToast(`Export failed: ${err.message}`);
    }
  });

  root.querySelector('#profile-import')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      delete raw.builtin;
      const exists = list.some((p) => p.id === raw.id);
      if (exists && !window.confirm(`A profile with id "${raw.id}" already exists. Overwrite it?`)) return;
      const saved = await ctx.saveProfile(raw, { overwrite: exists });
      ctx.showToast(`Imported "${saved.name}".`);
      await ctx.switchProfile(saved.id);
    } catch (err) {
      ctx.showToast(`Import failed: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  });
}
