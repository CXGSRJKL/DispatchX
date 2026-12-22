/**
 * "Real Flights" tab: search real-world airline route networks (OpenFlights data served by the bridge)
 * and turn an airline's network into a playable DispatchX airline profile.
 */

const view = {
  status: null,
  statusError: '',
  airlineQuery: '',
  airlines: [],
  selected: null,
  info: null,
  filters: { from: '', to: '', equipment: '' },
  routes: null,
  aircraftTypes: null,
  gen: { hub: '', fleetTypeId: '', fleetSize: 12, registrations: '', maxDestinations: 40, currencyCode: 'USD', currencySymbol: '$', perUsd: 1, name: '', overwrite: false },
  preview: null,
  busy: '',
  message: ''
};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(ctx, path, options) {
  const resp = await fetch(`${ctx.apiBase()}${path}`, options);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `Request failed (HTTP ${resp.status})`);
  return data;
}

async function loadStatus(ctx) {
  try {
    view.status = await api(ctx, '/api/openflights/status');
    view.statusError = '';
  } catch (err) {
    view.status = { available: false };
    view.statusError = `Bridge unreachable: ${err.message}`;
  }
}

async function loadAircraftTypes(ctx) {
  if (view.aircraftTypes) return;
  try {
    view.aircraftTypes = (await api(ctx, '/api/aircraft-types')).types;
  } catch {
    view.aircraftTypes = [];
  }
}

async function loadAirlineInfo(ctx, airlineId, hub = '') {
  const qs = new URLSearchParams({ airline: airlineId });
  if (hub) qs.set('hub', hub);
  view.info = await api(ctx, `/api/openflights/airline-info?${qs.toString()}`);
  view.gen.hub = view.info.hub;
  const suggested = view.info.fleetSuggestions[0]?.typeId;
  if (!view.gen.fleetTypeId || !view.info.fleetSuggestions.some((f) => f.typeId === view.gen.fleetTypeId)) {
    view.gen.fleetTypeId = suggested || view.gen.fleetTypeId || '';
  }
}

function statusCard() {
  const st = view.status;
  let body;
  if (!st) {
    body = '<span class="muted">Checking OpenFlights data…</span>';
  } else if (st.available) {
    body = `
      <span class="badge badge-success">Data ready</span>
      <span class="muted mono">${st.counts.airlines.toLocaleString()} airlines · ${st.counts.airports.toLocaleString()} airports · ${st.counts.routes.toLocaleString()} routes · downloaded ${esc(st.fetchedAt?.slice(0, 10))}</span>
      <button type="button" class="btn btn-sm" data-flights-refresh ${view.busy ? 'disabled' : ''}>${view.busy === 'refresh' ? 'Downloading…' : 'Refresh data'}</button>`;
  } else {
    body = `
      <span class="badge badge-warn">No data downloaded yet</span>
      <button type="button" class="btn btn-primary btn-sm" data-flights-refresh ${view.busy || view.statusError ? 'disabled' : ''}>${view.busy === 'refresh' ? 'Downloading…' : 'Download OpenFlights data'}</button>
      ${view.statusError ? `<span class="muted">${esc(view.statusError)}</span>` : ''}`;
  }
  return `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">Real-World Flight Search</h2>
          <div class="muted">Browse real airline route networks, then turn any airline into a playable profile.</div>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">${body}</div>
      <p class="muted" style="margin:10px 0 0;font-size:12px;">
        Source: <a href="https://openflights.org/data" target="_blank" rel="noopener noreferrer">OpenFlights</a> (Open Database License), downloaded to this PC only when you click the button.
        The dataset has no timetables or flight numbers and dates from 2017, so schedules, fares and tail numbers in generated profiles are simulated; the route network and aircraft types are real.
      </p>
      ${view.message ? `<div class="badge badge-neutral" style="margin-top:8px;">${esc(view.message)}</div>` : ''}
    </div>`;
}

function searchCard() {
  const disabled = !view.status?.available;
  const airlineRows = view.airlines.map((a) => `
    <button type="button" class="pairing-tile ${view.selected?.id === a.id ? 'selected' : ''}" data-flights-pick-airline="${esc(a.id)}" style="text-align:left;">
      <div style="font-weight:700;">${esc(a.name)}</div>
      <div class="muted mono">${esc(a.iata || '--')} / ${esc(a.icao || '---')} · ${esc(a.country)} · ${a.routeCount.toLocaleString()} routes</div>
    </button>`).join('');

  const routeRows = view.routes === null ? '' : (view.routes.length === 0
    ? '<tr><td colspan="5" class="muted">No nonstop routes match these filters.</td></tr>'
    : view.routes.map((r) => `
      <tr>
        <td><button type="button" class="btn btn-sm" data-flights-pick-airline="${esc(r.airlineId)}">${esc(r.airlineName)}</button></td>
        <td class="mono"><strong>${esc(r.from)}</strong> <span class="muted">${esc(r.fromCity)}</span></td>
        <td class="mono"><strong>${esc(r.to)}</strong> <span class="muted">${esc(r.toCity)}${r.toCountry ? `, ${esc(r.toCountry)}` : ''}</span></td>
        <td class="mono">${r.distanceNm != null ? `${r.distanceNm.toLocaleString()} nm` : '—'}</td>
        <td class="mono">${esc(r.equipment.join(' ')) || '—'}${r.codeshare ? ' <span class="badge badge-neutral">codeshare</span>' : ''}</td>
      </tr>`).join(''));

  return `
    <div class="card" style="margin-bottom:16px;">
      <div class="grid-2" style="gap:14px;align-items:start;">
        <div>
          <label for="flights-airline-q" class="field-label">1 · Find an airline</label>
          <form id="flights-airline-form" style="display:flex;gap:6px;margin-bottom:8px;">
            <input id="flights-airline-q" type="search" class="input" placeholder="e.g. Cathay, BA, Lufthansa" value="${esc(view.airlineQuery)}" ${disabled ? 'disabled' : ''} />
            <button type="submit" class="btn btn-primary" ${disabled ? 'disabled' : ''}>Search</button>
          </form>
          <div style="display:grid;gap:6px;max-height:260px;overflow:auto;">${airlineRows || '<div class="muted">Search for an airline to see its route count.</div>'}</div>
        </div>
        <div>
          <span class="field-label">2 · Search routes ${view.selected ? `<span class="badge badge-jade">${esc(view.selected.name)}</span> <button type="button" class="btn btn-sm" data-flights-clear-airline>Any airline</button>` : '(all airlines)'}</span>
          <form id="flights-route-form" class="grid-3" style="gap:8px;">
            <div><label for="flights-from" class="field-label">From (IATA)</label><input id="flights-from" class="input mono" maxlength="4" value="${esc(view.filters.from)}" placeholder="HKG" ${disabled ? 'disabled' : ''} /></div>
            <div><label for="flights-to" class="field-label">To (IATA)</label><input id="flights-to" class="input mono" maxlength="4" value="${esc(view.filters.to)}" placeholder="TPE" ${disabled ? 'disabled' : ''} /></div>
            <div><label for="flights-equip" class="field-label">Aircraft (IATA code)</label><input id="flights-equip" class="input mono" maxlength="4" value="${esc(view.filters.equipment)}" placeholder="32Q" ${disabled ? 'disabled' : ''} /></div>
            <div style="grid-column:1 / -1;"><button type="submit" class="btn btn-primary" ${disabled ? 'disabled' : ''}>Search routes</button></div>
          </form>
        </div>
      </div>
      ${view.routes === null ? '' : `
      <div class="table-wrap" style="margin-top:14px;max-height:380px;overflow:auto;">
        <table class="data-table">
          <thead><tr><th>Airline</th><th>From</th><th>To</th><th>Distance</th><th>Equipment</th></tr></thead>
          <tbody>${routeRows}</tbody>
        </table>
      </div>
      <div class="muted" style="margin-top:6px;font-size:12px;">Showing up to 200 nonstop route records.</div>`}
    </div>`;
}

function generatorCard() {
  if (!view.selected) return '';
  const info = view.info;
  const g = view.gen;
  const suggestedIds = new Set((info?.fleetSuggestions || []).map((f) => f.typeId));
  const hubOptions = (info?.hubs || []).map((h) => `<option value="${esc(h.iata)}" ${h.iata === g.hub ? 'selected' : ''}>${esc(h.iata)} — ${esc(h.city)} (${h.routeCount} routes)</option>`).join('');
  const suggestedOptions = (info?.fleetSuggestions || []).map((f) => `<option value="${esc(f.typeId)}" ${f.typeId === g.fleetTypeId ? 'selected' : ''}>${esc(f.name)} — flies ${f.routeCount} of this hub's routes</option>`).join('');
  const otherOptions = (view.aircraftTypes || []).filter((t) => !suggestedIds.has(t.code)).map((t) => `<option value="${esc(t.code)}" ${t.code === g.fleetTypeId ? 'selected' : ''}>${esc(t.name)} (${t.seats} seats, ${t.rangeNm.toLocaleString()} nm)</option>`).join('');

  const pv = view.preview;
  const previewHtml = pv ? `
    <div class="status-chip" style="display:block;margin-top:12px;padding:10px 12px;">
      <strong>${esc(pv.name)}</strong> · ${pv.rotations.length} rotations from ${esc(pv.hub)} · ${esc(pv.fleets[pv.activeFleet].name)} × ${pv.fleets[pv.activeFleet].aircraft.length}
      · FTL ${esc(pv.ftl)} · ${esc(pv.currency.code)}
      ${info && !suggestedIds.has(pv.activeFleet) && !suggestedIds.has(g.fleetTypeId) ? '<div style="margin-top:4px;">The route data never shows this type here, so these are the airline’s destinations within its range.</div>' : ''}
      <div class="mono muted" style="margin-top:4px;word-break:break-word;">${pv.rotations.map((r) => esc(r.dest)).join(' · ')}</div>
    </div>` : '';

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">3 · Create airline profile: ${esc(view.selected.name)}</h3>
          <div class="muted">Builds airports, a synthetic fleet and rotations from the airline's real nonstop routes${info?.hubs?.length ? '' : ' — no hub data found'}.</div>
        </div>
      </div>
      <form id="flights-generate-form" style="display:grid;gap:12px;">
        <div class="grid-3" style="gap:10px;">
          <div><label for="gen-hub" class="field-label">Hub</label><select id="gen-hub" class="select">${hubOptions}</select></div>
          <div><label for="gen-fleet" class="field-label">Aircraft type</label>
            <select id="gen-fleet" class="select">
              ${suggestedOptions ? `<optgroup label="Seen on this airline's routes">${suggestedOptions}</optgroup>` : ''}
              <optgroup label="Other supported types">${otherOptions}</optgroup>
            </select>
          </div>
          <div><label for="gen-name" class="field-label">Profile name (optional)</label><input id="gen-name" class="input" value="${esc(g.name)}" placeholder="${esc(view.selected.name)} · ${esc(g.hub)}" /></div>
          <div><label for="gen-size" class="field-label">Fleet size</label><input id="gen-size" type="number" min="1" max="676" class="input mono" value="${g.fleetSize}" /></div>
          <div><label for="gen-dests" class="field-label">Max destinations</label><input id="gen-dests" type="number" min="1" max="120" class="input mono" value="${g.maxDestinations}" /></div>
          <div><label for="gen-cur" class="field-label">Currency (code · symbol · per USD)</label>
            <div style="display:flex;gap:6px;">
              <input id="gen-cur-code" class="input mono" maxlength="3" value="${esc(g.currencyCode)}" style="width:70px;" />
              <input id="gen-cur-sym" class="input mono" maxlength="4" value="${esc(g.currencySymbol)}" style="width:60px;" />
              <input id="gen-cur-rate" type="number" step="0.0001" min="0.0001" class="input mono" value="${g.perUsd}" />
            </div>
          </div>
        </div>
        <div>
          <label for="gen-regs" class="field-label">Real registrations (optional)</label>
          <textarea id="gen-regs" class="input mono" rows="3" placeholder="VH-VXA, VH-VXB, VH-VXC …">${esc(g.registrations)}</textarea>
          <div class="muted" style="font-size:12px;margin-top:4px;">For the aircraft type above, separated by spaces, commas or new lines. When filled in, these are your tails and Fleet size is ignored.</div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
          <input id="gen-overwrite" type="checkbox" ${g.overwrite ? 'checked' : ''} />
          <span>Overwrite an existing generated profile with the same id</span>
        </label>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button type="button" class="btn" data-flights-preview ${view.busy ? 'disabled' : ''}>${view.busy === 'preview' ? 'Building…' : 'Preview'}</button>
          <button type="submit" class="btn btn-primary" ${view.busy ? 'disabled' : ''}>${view.busy === 'create' ? 'Creating…' : 'Create profile & switch'}</button>
        </div>
      </form>
      ${view.message ? `<div class="status-chip" role="alert" style="display:block;margin-top:12px;padding:10px 12px;">${esc(view.message)}</div>` : ''}
      ${previewHtml}
    </div>`;
}

function readGenForm(root) {
  const g = view.gen;
  g.hub = root.querySelector('#gen-hub')?.value || g.hub;
  g.fleetTypeId = root.querySelector('#gen-fleet')?.value || g.fleetTypeId;
  g.name = root.querySelector('#gen-name')?.value.trim() || '';
  g.fleetSize = Number(root.querySelector('#gen-size')?.value) || 12;
  g.registrations = root.querySelector('#gen-regs')?.value.trim() || '';
  g.maxDestinations = Number(root.querySelector('#gen-dests')?.value) || 40;
  g.currencyCode = (root.querySelector('#gen-cur-code')?.value || 'USD').trim().toUpperCase().slice(0, 3);
  g.currencySymbol = (root.querySelector('#gen-cur-sym')?.value || '$').trim() || g.currencyCode;
  g.perUsd = Number(root.querySelector('#gen-cur-rate')?.value) > 0 ? Number(root.querySelector('#gen-cur-rate').value) : 1;
  g.overwrite = Boolean(root.querySelector('#gen-overwrite')?.checked);
  return {
    airlineId: view.selected.id,
    hub: g.hub,
    fleetTypeId: g.fleetTypeId,
    fleetSize: g.fleetSize,
    anyTypeRoutes: true,
    ...(g.registrations ? { registrations: g.registrations } : {}),
    maxDestinations: g.maxDestinations,
    ...(g.name ? { name: g.name } : {}),
    currency: { code: g.currencyCode, symbol: g.currencySymbol, perUsd: g.perUsd }
  };
}

export function renderFlightsTab(root, ctx) {
  root.innerHTML = `${statusCard()}${searchCard()}${generatorCard()}`;

  if (view.status === null) {
    loadStatus(ctx).then(() => renderFlightsTab(root, ctx));
  }
  if (view.selected && !view.aircraftTypes) {
    loadAircraftTypes(ctx).then(() => renderFlightsTab(root, ctx));
  }

  const rerender = () => renderFlightsTab(root, ctx);

  root.querySelectorAll('[data-flights-refresh]').forEach((btn) => btn.addEventListener('click', async () => {
    view.busy = 'refresh';
    view.message = '';
    rerender();
    try {
      view.status = await api(ctx, '/api/openflights/refresh', { method: 'POST' });
      view.message = 'OpenFlights data downloaded.';
    } catch (err) {
      view.message = err.message;
    }
    view.busy = '';
    rerender();
  }));

  root.querySelector('#flights-airline-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    view.airlineQuery = root.querySelector('#flights-airline-q').value.trim();
    try {
      view.airlines = (await api(ctx, `/api/openflights/airlines?q=${encodeURIComponent(view.airlineQuery)}&limit=30`)).airlines;
      view.message = view.airlines.length === 0 ? 'No active airlines with routes match that search.' : '';
    } catch (err) {
      view.message = err.message;
    }
    rerender();
  });

  root.querySelectorAll('[data-flights-pick-airline]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.flightsPickAirline;
    try {
      let airline = view.airlines.find((a) => a.id === id);
      if (!airline) {
        // Picked from a route row: look it up by name
        const row = view.routes?.find((r) => r.airlineId === id);
        airline = (await api(ctx, `/api/openflights/airlines?q=${encodeURIComponent(row?.airlineName || '')}&limit=50`)).airlines.find((a) => a.id === id)
          || { id, name: row?.airlineName || id, iata: row?.airlineIata || '', icao: '', country: '', routeCount: 0 };
      }
      view.selected = airline;
      view.preview = null;
      await loadAircraftTypes(ctx);
      await loadAirlineInfo(ctx, id);
      view.message = '';
    } catch (err) {
      view.message = err.message;
    }
    rerender();
  }));

  root.querySelector('[data-flights-clear-airline]')?.addEventListener('click', () => {
    view.selected = null;
    view.info = null;
    view.preview = null;
    rerender();
  });

  root.querySelector('#flights-route-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    view.filters = {
      from: root.querySelector('#flights-from').value.trim().toUpperCase(),
      to: root.querySelector('#flights-to').value.trim().toUpperCase(),
      equipment: root.querySelector('#flights-equip').value.trim().toUpperCase()
    };
    const qs = new URLSearchParams({ limit: '200', from: view.filters.from, to: view.filters.to, equipment: view.filters.equipment });
    if (view.selected) qs.set('airline', view.selected.id);
    if (!view.selected && !view.filters.from && !view.filters.to && !view.filters.equipment) {
      view.message = 'Pick an airline or enter at least one filter first.';
      rerender();
      return;
    }
    try {
      view.routes = (await api(ctx, `/api/openflights/routes?${qs.toString()}`)).routes;
      view.message = '';
    } catch (err) {
      view.message = err.message;
    }
    rerender();
  });

  root.querySelector('#gen-hub')?.addEventListener('change', async (e) => {
    readGenForm(root);
    try {
      await loadAirlineInfo(ctx, view.selected.id, e.target.value);
      view.gen.hub = e.target.value;
    } catch (err) {
      view.message = err.message;
    }
    view.preview = null;
    rerender();
  });

  root.querySelector('[data-flights-preview]')?.addEventListener('click', async () => {
    const options = readGenForm(root);
    view.busy = 'preview';
    rerender();
    try {
      view.preview = (await api(ctx, '/api/openflights/generate-profile', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ options, save: false })
      })).profile;
      view.message = '';
    } catch (err) {
      view.preview = null;
      view.message = err.message;
    }
    view.busy = '';
    rerender();
  });

  root.querySelector('#flights-generate-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const options = readGenForm(root);
    view.busy = 'create';
    rerender();
    try {
      const data = await api(ctx, '/api/openflights/generate-profile', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ options, save: true, overwrite: view.gen.overwrite })
      });
      view.busy = '';
      view.message = '';
      ctx.showToast(`Created profile "${data.profile.name}".`);
      await ctx.onProfileCreated(data.profile.id);
      return;
    } catch (err) {
      view.message = err.message;
    }
    view.busy = '';
    rerender();
  });
}
