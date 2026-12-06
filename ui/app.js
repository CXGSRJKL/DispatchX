import { FLEET_REGISTRY, getAircraftByReg, getVariantSpec } from '../data/fleets.js';
import { AIRPORTS, REGION_LABELS, getOutstations } from '../data/airports.js';
import { A321NEO_ROTATIONS } from '../data/routes-a321neo.js';
import { fetchUpcomingSchedules } from '../engine/live-schedule.js';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { buildDispatchRelease } from '../engine/loadsheet.js';
import { buildSimBriefUrl, formatMcduBriefing } from '../engine/simbrief.js';
import { generateCrewRoster, createAdHocPairing } from '../engine/roster-engine.js';
import {
  RANKS,
  getRankForHours,
  recordCompletedFlight,
  exportCareerJson,
  importCareerJson,
  loadCareerState,
  saveCareerState,
  createDefaultCareerState
} from '../engine/career.js';

let state = loadCareerState('2026-12-06');

let ui = {
  activeTab: 'roster',
  selectedPairingId: null,
  activeLeg: null,
  activeRotation: null,
  extraFuelKg: 0,
  rerollSalt: 0,
  dispatchDateOverride: null,
  overrideTailReg: null,
  bidPanelExpandedMobile: false,
  networkFilters: {
    search: '',
    region: 'ALL',
    market: 'ALL',
    duration: 'ALL'
  },
  theme: 'light',
  pulledSimBrief: null,
  liveSchedule: {
    status: 'idle',
    provider: 'VERIFIED_NW26',
    fetchedAtIso: null,
    byDate: {},
    warnings: [],
    totalRotations: 0,
    liveDateCount: 0,
    rollingDateCount: 0,
    staticDateCount: 0
  }
};

let roster = generateCrewRoster({
  startDateStr: state.simDateStr,
  lengthDays: state.rosterLengthDays || 7,
  bids: state.bids,
  fleetState: state.fleetState,
  seed: state.rosterSeed || 1,
  liveScheduleByDate: ui.liveSchedule.byDate
});
ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id || null;

let acars = {
  bridgeOnline: false,
  demoActive: false,
  simStatus: { status: 'OFFLINE', simName: '', paused: false, detail: 'Local bridge not detected' },
  tracker: { phase: 'IDLE', armedFlight: null, oooi: {}, fuel: {}, telemetry: null },
  lastHandledPirepKey: null
};

function rebuildRoster() {
  roster = generateCrewRoster({
    startDateStr: state.simDateStr,
    lengthDays: state.rosterLengthDays || 7,
    bids: state.bids,
    fleetState: state.fleetState,
    seed: state.rosterSeed || 1,
    liveScheduleByDate: ui.liveSchedule?.byDate || null
  });
}

function getActiveCatalogForDate(dateStr) {
  const liveDay = ui.liveSchedule?.byDate?.[dateStr];
  if (Array.isArray(liveDay) && liveDay.length > 0) {
    const active = liveDay.filter((r) => r && !r.isCancelled && AIRPORTS[r.dest]);
    if (active.length > 0) return active;
  }
  return A321NEO_ROTATIONS;
}

function findRotationById(rotId, dateStr = null) {
  if (dateStr && Array.isArray(ui.liveSchedule?.byDate?.[dateStr])) {
    const matchDay = ui.liveSchedule.byDate[dateStr].find((r) => r.id === rotId);
    if (matchDay) return matchDay;
  }
  for (const list of Object.values(ui.liveSchedule?.byDate || {})) {
    if (!Array.isArray(list)) continue;
    const matchAny = list.find((r) => r.id === rotId);
    if (matchAny) return matchAny;
  }
  return A321NEO_ROTATIONS.find((r) => r.id === rotId) || null;
}

function formatScheduleSourceBadge(source) {
  if (source === 'AIRLABS_LIVE') return { label: 'LIVE AIRLABS', cls: 'badge-success' };
  if (source === 'HKIA_LIVE') return { label: 'LIVE HKIA', cls: 'badge-jade' };
  if (source === 'HKIA_ROLLING_DOW') return { label: 'HKIA DOW', cls: 'badge-gold' };
  return { label: 'VERIFIED CX', cls: 'badge-neutral' };
}

function getBridgeBaseUrl() {
  const custom = (state.pilot.acarsBridgeUrl || '').trim().replace(/\/+$/, '');
  if (custom) return custom;
  if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:3210';
}

function persistState() {
  saveCareerState(state);
  if (acars.bridgeOnline) {
    fetch(`${getBridgeBaseUrl()}/api/career`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state)
    }).catch(() => {});
  }
}

function formatUtcShort(isoStr) {
  if (!isoStr) return '--:--Z';
  const dt = new Date(isoStr);
  return `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}Z`;
}

function findFirstPendingLeg() {
  for (const p of roster.pairings) {
    for (const leg of p.legs) {
      if (!state.completedLegIds.includes(leg.legId)) {
        return leg;
      }
    }
  }
  const firstWithLegs = roster.pairings.find((p) => p.legs.length > 0);
  return firstWithLegs ? firstWithLegs.legs[0] : null;
}

function setActiveLeg(leg) {
  if (!leg) return;
  ui.activeLeg = { ...leg };
  ui.activeRotation = findRotationById(leg.rotationId, leg.dateStr) || A321NEO_ROTATIONS[0];
  ui.dispatchDateOverride = leg.dateStr;
  ui.overrideTailReg = leg.aircraftReg;
  ui.extraFuelKg = 0;
  ui.rerollSalt = 0;
  ui.pulledSimBrief = null;
}

setActiveLeg(findFirstPendingLeg());

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function fmtMins(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function fmtHkd(val) {
  return `HK$${Number(val).toLocaleString('en-US')}`;
}

function getDemandBadgeClass(tier) {
  if (tier === 'PEAK') return 'badge-danger';
  if (tier === 'HIGH') return 'badge-warn';
  if (tier === 'SOFT') return 'badge-neutral';
  return 'badge-jade';
}

function updateScheduleHeaderPill() {
  const pill = document.getElementById('hdr-schedule-pill');
  if (!pill) return;
  const ls = ui.liveSchedule;
  if (ls.status === 'syncing') {
    pill.className = 'badge badge-gold mono';
    pill.textContent = 'Schedule: Syncing Live...';
    pill.title = 'Fetching real-world upcoming Cathay Pacific schedules';
    return;
  }
  if (ls.provider === 'AIRLABS_LIVE') {
    pill.className = 'badge badge-success mono';
    pill.textContent = `Schedule: Live AirLabs (${ls.totalRotations} flts)`;
    pill.title = `Synced via AirLabs at ${ls.fetchedAtIso || ''}`;
    return;
  }
  if (ls.provider === 'HKIA_LIVE') {
    pill.className = 'badge badge-jade mono';
    pill.textContent = `Schedule: Live HKIA (${ls.totalRotations} flts)`;
    pill.title = `Synced via Hong Kong International Airport Open Data at ${ls.fetchedAtIso || ''}`;
    return;
  }
  if (ls.provider === 'HKIA_ROLLING_DOW') {
    pill.className = 'badge badge-gold mono';
    pill.textContent = `Schedule: HKIA DOW (${ls.totalRotations} flts)`;
    pill.title = `Projected from recent 7-day real HKIA Day-of-Week schedules`;
    return;
  }
  pill.className = 'badge badge-slate mono';
  pill.textContent = 'Schedule: Verified CX NW26';
  pill.title = 'Verified static Cathay Pacific A321neo NW26 schedule (offline fallback)';
}

async function syncLiveSchedules({ forceRefresh = false, silent = false } = {}) {
  ui.liveSchedule.status = 'syncing';
  updateScheduleHeaderPill();

  const days = state.rosterLengthDays || 7;
  const scope = state.pilot.liveScheduleScope === 'all_cx' ? 'all_cx' : 'a21n';
  const airlabsApiKey = (state.pilot.airlabsApiKey || '').trim();
  let result = null;

  try {
    const qs = new URLSearchParams({
      startDate: state.simDateStr,
      days: String(days),
      scope
    });
    if (forceRefresh) qs.set('refresh', '1');
    const headers = {};
    if (airlabsApiKey) headers['X-AirLabs-Key'] = airlabsApiKey;

    const resp = await fetch(`${getBridgeBaseUrl()}/api/schedules/live?${qs.toString()}`, { headers });
    if (resp.ok) {
      const json = await resp.json();
      if (json && json.byDate) result = json;
    }
  } catch {
    // Bridge offline or standalone HTML — try direct browser fallback below
  }

  if (!result) {
    result = await fetchUpcomingSchedules({
      startDateStr: state.simDateStr,
      days,
      scope,
      airlabsApiKey
    });
  }

  ui.liveSchedule = {
    status: 'ready',
    provider: result.provider || 'VERIFIED_NW26',
    fetchedAtIso: result.fetchedAtIso || new Date().toISOString(),
    byDate: result.byDate || {},
    warnings: result.warnings || [],
    totalRotations: result.totalRotations || 0,
    liveDateCount: result.liveDateCount || 0,
    rollingDateCount: result.rollingDateCount || 0,
    staticDateCount: result.staticDateCount || 0
  };

  const prevSelectedId = ui.selectedPairingId;
  rebuildRoster();
  if (!roster.pairings.some((p) => p.id === prevSelectedId)) {
    ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id || null;
  }
  const activeLegMatch = ui.activeLeg
    ? roster.pairings.flatMap((p) => p.legs).find((l) => l.legId === ui.activeLeg.legId)
    : null;
  if (activeLegMatch) {
    setActiveLeg(activeLegMatch);
  } else if (!ui.activeLeg) {
    setActiveLeg(findFirstPendingLeg());
  }

  updateScheduleHeaderPill();
  renderCurrentTab();

  if (!silent) {
    const srcLabel = formatScheduleSourceBadge(ui.liveSchedule.provider).label;
    showToast(`Schedule synced (${srcLabel}): ${ui.liveSchedule.totalRotations} rotations across ${days}d.`);
  }
  return ui.liveSchedule;
}

function updateAcarsHeaderPill() {
  const pill = document.getElementById('hdr-acars-pill');
  if (!pill) return;
  pill.className = 'status-chip mono';
  if (!acars.bridgeOnline) {
    pill.textContent = 'ACARS: Offline';
    return;
  }
  const phase = acars.tracker?.phase || 'IDLE';
  if (acars.demoActive) {
    pill.classList.add('jade');
    pill.textContent = `ACARS: DEMO · ${phase}`;
    return;
  }
  if (acars.simStatus?.status === 'CONNECTED') {
    pill.classList.add('jade');
    pill.textContent = `ACARS: MSFS · ${phase}`;
    return;
  }
  pill.textContent = 'ACARS: Waiting for MSFS';
}

function updateHeader() {
  const { current } = getRankForHours(state.careerStats.totalHours);
  document.getElementById('hdr-rank-badge').textContent = `${current.code} · ${current.title}`;
  document.getElementById('hdr-pilot-info').textContent = `${state.pilot.name} (${state.pilot.staffId})`;
  document.getElementById('hdr-hours-chip').textContent = `${state.careerStats.totalHours.toFixed(1)} HRS`;
  document.getElementById('global-sim-date').value = state.simDateStr;
  updateAcarsHeaderPill();
  updateScheduleHeaderPill();

  const fleetSel = document.getElementById('global-fleet-select');
  const hrs = state.careerStats.totalHours;
  fleetSel.options[1].disabled = hrs < 85;
  fleetSel.options[2].disabled = hrs < 150;
  fleetSel.options[3].disabled = hrs < 250;
}

function switchTab(tabName) {
  ui.activeTab = tabName;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  ['roster', 'dispatch', 'network', 'logbook', 'fleet'].forEach((id) => {
    const sec = document.getElementById(`view-${id}`);
    sec.classList.toggle('hidden', id !== tabName);
  });
  renderCurrentTab();
}

function renderCurrentTab() {
  updateHeader();
  if (ui.activeTab === 'roster') renderRosterTab();
  else if (ui.activeTab === 'dispatch') renderDispatchTab();
  else if (ui.activeTab === 'network') renderNetworkTab();
  else if (ui.activeTab === 'logbook') renderLogbookTab();
  else if (ui.activeTab === 'fleet') renderFleetTab();
}

// ==================== TAB 1: MY ROSTER ====================
function renderRosterTab() {
  const root = document.getElementById('view-roster');
  const outstations = getOutstations().sort((a, b) => a.iata.localeCompare(b.iata));
  const selectedPairing = roster.pairings.find((p) => p.id === ui.selectedPairingId) || roster.pairings[0];

  const regionChipsHtml = ['TW', 'JP_KR', 'SEA', 'CN'].map((reg) => {
    const active = state.bids.regions.includes(reg);
    return `<button type="button" class="chip-toggle ${active ? 'active' : ''}" data-bid-region="${reg}">${REGION_LABELS[reg]}</button>`;
  }).join('');

  const pinnedChipsHtml = state.bids.pinnedDestinations.map((iata) => (
    `<span class="badge badge-jade">${iata} <button type="button" data-unpin="${iata}" style="border:none;background:transparent;color:inherit;cursor:pointer;font-weight:700;">×</button></span>`
  )).join('') || '<span class="muted">None pinned (network-wide rotation)</span>';

  const stripHtml = roster.pairings.map((p) => {
    const isSel = selectedPairing && p.id === selectedPairing.id;
    const allDone = p.legs.length > 0 && p.legs.every((l) => state.completedLegIds.includes(l.legId));
    const destList = p.legs.length > 0
      ? [...new Set(p.legs.map((l) => l.dest).filter((d) => d !== 'HKG'))].join(' / ')
      : 'HKG Rest';
    return `
      <button type="button" class="pairing-tile ${isSel ? 'selected' : ''} ${p.type === 'RDO' ? 'rdo' : ''}" data-select-pairing="${p.id}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span class="mono" style="font-size:12px;font-weight:700;">${p.startDate.slice(5)}</span>
          <span class="badge ${p.type === 'RDO' ? 'badge-neutral' : allDone ? 'badge-success' : 'badge-jade'}">${allDone ? 'LOGGED' : p.type}</span>
        </div>
        <div style="font-weight:700;margin-top:6px;font-size:14px;">${destList}</div>
        <div class="muted mono" style="margin-top:2px;">${p.sectorCount} sec · ${fmtMins(p.totalBlockMin)}</div>
      </button>
    `;
  }).join('');

  let detailHtml = '';
  if (selectedPairing) {
    const dayCards = selectedPairing.days.map((d) => {
      const fdpPct = Math.min(100, Math.round((d.fdpMinutes / d.maxFdpMinutes) * 100));
      return `
        <div style="padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;align-items:center;">
            <strong>${d.label} (${d.dateStr})</strong>
            <span class="badge ${d.ftlLegal ? 'badge-success' : 'badge-danger'}">${d.ftlLegal ? 'CAD 371 LEGAL' : 'FTL EXCEEDED'}</span>
          </div>
          <div class="muted mono" style="margin-top:4px;">Sign-On ${d.signOnLocal}L · Off-Duty ${d.offDutyLocal}L · FDP ${fmtMins(d.fdpMinutes)} / Max ${fmtMins(d.maxFdpMinutes)} · Block ${fmtMins(d.blockMinutes)}</div>
          <div class="progress-track" style="margin-top:6px;">
            <div class="progress-fill ${fdpPct > 85 ? 'warn' : ''}" style="width:${fdpPct}%;"></div>
          </div>
        </div>
      `;
    }).join('');

    const hotelHtml = selectedPairing.hotelInfo ? `
      <div class="status-chip" style="width:100%;justify-content:space-between;padding:8px 12px;margin:10px 0;">
        <span>Overnight Layover: <strong>${selectedPairing.hotelInfo.city} (${selectedPairing.hotelInfo.airport})</strong> · ${selectedPairing.hotelInfo.hotelArea}</span>
        <span class="badge badge-gold">Rest ${selectedPairing.hotelInfo.restHours}h</span>
      </div>
    ` : '';

    const legsHtml = selectedPairing.legs.length === 0
      ? `<div class="muted" style="padding:12px 0;">Scheduled Rest Day Off at Hong Kong Base (VHHH). No flight duties assigned.</div>`
      : selectedPairing.legs.map((leg) => {
          const rot = findRotationById(leg.rotationId, leg.dateStr) || A321NEO_ROTATIONS[0];
          const srcBadge = formatScheduleSourceBadge(leg.scheduleSource);
          const demand = estimateSectorDemand({
            rotation: rot,
            direction: leg.direction,
            dateStr: leg.dateStr,
            depLocal: leg.stdLocal,
            aircraftVariant: leg.aircraftVariant
          });
          const isLogged = state.completedLegIds.includes(leg.legId);
          return `
            <div class="leg-card">
              <div>
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
                  <span class="mono" style="font-size:15px;font-weight:700;">${leg.flightNumber}</span>
                  <span style="font-weight:700;">${leg.orig} → ${leg.dest}</span>
                  <span class="badge badge-neutral mono">${leg.aircraftReg} (${leg.aircraftVariant})</span>
                  <span class="badge ${srcBadge.cls} mono">${srcBadge.label}</span>
                  ${leg.liveGate ? `<span class="badge badge-neutral mono">Gate ${leg.liveGate}</span>` : ''}
                  ${leg.liveStatus && leg.liveStatus !== 'Scheduled' ? `<span class="badge badge-gold mono">${leg.liveStatus}</span>` : ''}
                  <span class="badge ${getDemandBadgeClass(demand.demandTier)}">${demand.loadFactorPct}% LF · ${demand.demandTier}</span>
                  ${isLogged ? '<span class="badge badge-success">LOGGED</span>' : ''}
                </div>
                <div class="muted mono" style="margin-top:4px;">
                  ${leg.dateStr} · STD ${leg.stdLocal}L → STA ${leg.staLocal}L (${fmtMins(leg.blockMin)}) · Est. Market ${fmtHkd(demand.estEconomyFareHKD)} · ${demand.totalPax}/${demand.seatsTotal} Pax
                </div>
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn-primary btn-sm" data-open-dispatch-leg="${leg.legId}">Open Dispatch Release →</button>
              </div>
            </div>
          `;
        }).join('');

    const pairBadge = formatScheduleSourceBadge(selectedPairing.scheduleSource);
    detailHtml = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Pairing ${selectedPairing.id}</h3>
            <div class="muted">${selectedPairing.bidReason}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${pairBadge.cls} mono">${pairBadge.label}</span>
            <span class="badge badge-jade mono">${selectedPairing.sectorCount} Sectors · ${fmtMins(selectedPairing.totalBlockMin)} Block</span>
          </div>
        </div>
        <div style="display:grid;gap:8px;margin-bottom:12px;">${dayCards}</div>
        ${hotelHtml}
        <div>${legsHtml}</div>
      </div>
    `;
  }

  const rosterFeedBadge = formatScheduleSourceBadge(roster.scheduleSummary?.primarySource || ui.liveSchedule.provider);

  root.innerHTML = `
    <div class="roster-split">
      <aside class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">PBS Crew Bidding</h2>
            <div class="muted">Preferential Bid Award: ${roster.summary.bidSatisfactionPct}%</div>
          </div>
          <button id="toggle-bid-mobile" type="button" class="btn btn-sm mobile-only">${ui.bidPanelExpandedMobile ? 'Hide' : 'Edit Bids'}</button>
        </div>

        <div id="bid-controls-body" class="bid-controls-grid ${ui.bidPanelExpandedMobile ? '' : 'bid-panel-collapsed'}">
          <div class="grid-2" style="gap:8px;">
            <div>
              <label for="bid-length" class="field-label">Roster Period</label>
              <select id="bid-length" class="select">
                <option value="7" ${state.rosterLengthDays === 7 ? 'selected' : ''}>7 Days</option>
                <option value="14" ${state.rosterLengthDays === 14 ? 'selected' : ''}>14 Days</option>
              </select>
            </div>
            <div>
              <label for="bid-duty-style" class="field-label">Duty Pattern</label>
              <select id="bid-duty-style" class="select">
                <option value="balanced" ${state.bids.dutyStyle === 'balanced' ? 'selected' : ''}>Balanced Mix</option>
                <option value="turns_only" ${state.bids.dutyStyle === 'turns_only' ? 'selected' : ''}>HKG Turns Only</option>
                <option value="layovers_preferred" ${state.bids.dutyStyle === 'layovers_preferred' ? 'selected' : ''}>Layovers Preferred</option>
                <option value="high_sector" ${state.bids.dutyStyle === 'high_sector' ? 'selected' : ''}>High-Sector Double Turns</option>
              </select>
            </div>
          </div>

          <div class="grid-2" style="gap:8px;">
            <div>
              <label for="bid-length-pref" class="field-label">Sector Length</label>
              <select id="bid-length-pref" class="select">
                <option value="any" ${state.bids.lengthPref === 'any' ? 'selected' : ''}>Any Distance</option>
                <option value="short" ${state.bids.lengthPref === 'short' ? 'selected' : ''}>Short (&le; 2h)</option>
                <option value="medium" ${state.bids.lengthPref === 'medium' ? 'selected' : ''}>Medium (2–3.2h)</option>
                <option value="long" ${state.bids.lengthPref === 'long' ? 'selected' : ''}>Regional Trunk (&gt; 3.2h)</option>
              </select>
            </div>
            <div>
              <label for="bid-time-pref" class="field-label">Departure Wave</label>
              <select id="bid-time-pref" class="select">
                <option value="any" ${state.bids.timeOfDay === 'any' ? 'selected' : ''}>Any Wave</option>
                <option value="morning" ${state.bids.timeOfDay === 'morning' ? 'selected' : ''}>Morning Bank</option>
                <option value="afternoon" ${state.bids.timeOfDay === 'afternoon' ? 'selected' : ''}>Afternoon Bank</option>
                <option value="evening" ${state.bids.timeOfDay === 'evening' ? 'selected' : ''}>Evening Bank</option>
              </select>
            </div>
          </div>

          <div>
            <span class="field-label">Target Regions</span>
            <div class="chip-group">${regionChipsHtml}</div>
          </div>

          <div>
            <label for="bid-pin-dest" class="field-label">Pinned Destinations (max 3)</label>
            <div style="display:flex;gap:6px;margin-bottom:6px;">
              <select id="bid-pin-dest" class="select">
                <option value="">+ Pin an outstation...</option>
                ${outstations.map((a) => `<option value="${a.iata}">${a.iata} — ${a.city} (${a.region})</option>`).join('')}
              </select>
            </div>
            <div class="chip-group">${pinnedChipsHtml}</div>
          </div>

          <button id="award-roster-btn" type="button" class="btn btn-primary">Award New Roster</button>
        </div>
      </aside>

      <div>
        <div class="status-chip" style="width:100%;justify-content:space-between;padding:8px 12px;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>Schedule Source:</span>
            <span class="badge ${rosterFeedBadge.cls} mono">${rosterFeedBadge.label}</span>
            <span class="muted mono">${state.simDateStr} · ${state.rosterLengthDays}d window</span>
          </div>
          <button id="sync-live-schedule-btn" type="button" class="btn btn-sm">${ui.liveSchedule.status === 'syncing' ? 'Syncing...' : 'Sync Real Schedule'}</button>
        </div>

        <div class="grid-4" style="margin-bottom:14px;">
          <div class="kpi-card">
            <div class="kpi-label">Rostered Block</div>
            <div class="kpi-val mono">${roster.summary.totalBlockHours} hrs</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Assigned Sectors</div>
            <div class="kpi-val mono">${roster.summary.totalSectors}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Duty / RDO Split</div>
            <div class="kpi-val mono">${roster.summary.workingDays}d / ${roster.summary.rdoDays}d</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">PBS Award Match</div>
            <div class="kpi-val mono" style="color:var(--jade-text);">${roster.summary.bidSatisfactionPct}%</div>
          </div>
        </div>

        <div class="roster-strip">${stripHtml}</div>
        ${detailHtml}
      </div>
    </div>
  `;

  document.getElementById('toggle-bid-mobile')?.addEventListener('click', () => {
    ui.bidPanelExpandedMobile = !ui.bidPanelExpandedMobile;
    renderRosterTab();
  });

  document.getElementById('sync-live-schedule-btn')?.addEventListener('click', () => {
    syncLiveSchedules({ forceRefresh: true, silent: false });
  });

  root.querySelectorAll('[data-bid-region]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reg = btn.dataset.bidRegion;
      const set = new Set(state.bids.regions);
      if (set.has(reg) && set.size > 1) set.delete(reg);
      else set.add(reg);
      state.bids.regions = Array.from(set);
      persistState();
      renderRosterTab();
    });
  });

  document.getElementById('bid-pin-dest')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    if (!state.bids.pinnedDestinations.includes(val) && state.bids.pinnedDestinations.length < 3) {
      state.bids.pinnedDestinations = [...state.bids.pinnedDestinations, val];
      persistState();
      renderRosterTab();
    } else if (state.bids.pinnedDestinations.length >= 3) {
      showToast('Max 3 pinned destinations allowed.');
    }
  });

  root.querySelectorAll('[data-unpin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.unpin;
      state.bids.pinnedDestinations = state.bids.pinnedDestinations.filter((d) => d !== target);
      persistState();
      renderRosterTab();
    });
  });

  document.getElementById('bid-length')?.addEventListener('change', (e) => {
    state.rosterLengthDays = Number(e.target.value);
    persistState();
    syncLiveSchedules({ silent: true });
  });
  document.getElementById('bid-duty-style')?.addEventListener('change', (e) => {
    state.bids.dutyStyle = e.target.value;
    persistState();
  });
  document.getElementById('bid-length-pref')?.addEventListener('change', (e) => {
    state.bids.lengthPref = e.target.value;
    persistState();
  });
  document.getElementById('bid-time-pref')?.addEventListener('change', (e) => {
    state.bids.timeOfDay = e.target.value;
    persistState();
  });

  document.getElementById('award-roster-btn')?.addEventListener('click', () => {
    state.rosterSeed = (state.rosterSeed || 1) + 1;
    persistState();
    rebuildRoster();
    ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id;
    setActiveLeg(findFirstPendingLeg());
    showToast(`New ${state.rosterLengthDays}-day A321neo roster awarded (${roster.summary.totalSectors} sectors).`);
    renderRosterTab();
  });

  root.querySelectorAll('[data-select-pairing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.selectedPairingId = btn.dataset.selectPairing;
      renderRosterTab();
    });
  });

  root.querySelectorAll('[data-open-dispatch-leg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const legId = btn.dataset.openDispatchLeg;
      for (const p of roster.pairings) {
        const found = p.legs.find((l) => l.legId === legId);
        if (found) {
          setActiveLeg(found);
          switchTab('dispatch');
          return;
        }
      }
    });
  });
}

// ==================== TAB 2: DISPATCH RELEASE ====================
let currentDispatchRelease = null;

function renderAcarsPanelContent(release) {
  const panel = document.getElementById('acars-live-panel');
  if (!panel) return;
  const rel = release || currentDispatchRelease;
  if (!rel) return;

  const tr = acars.tracker || {};
  const tel = tr.telemetry;
  const oooi = tr.oooi || {};
  const armed = tr.armedFlight;
  const isArmedForThis = Boolean(armed && armed.flightNumber === rel.flightNumber && armed.orig === rel.orig && armed.dest === rel.dest && tr.phase !== 'IDLE' && tr.phase !== 'ON_BLOCKS');

  let statusBadge = '<span class="badge badge-neutral">Bridge Offline — Run start-cathay-acars.bat on Windows</span>';
  if (acars.bridgeOnline) {
    if (acars.demoActive) statusBadge = '<span class="badge badge-gold">Simulated ACARS Demo Active</span>';
    else if (acars.simStatus?.status === 'CONNECTED') statusBadge = `<span class="badge badge-success">MSFS 2024 Connected (${acars.simStatus.simName || 'SimConnect'})</span>`;
    else statusBadge = '<span class="badge badge-warn">Waiting for MSFS 2024 Flight</span>';
  }

  const prog = tel?.progressPct ?? 0;
  const distText = tel?.distToDestNm != null ? `${tel.distToDestNm} NM` : `${rel.distanceNm} NM`;
  const phaseLabel = tel?.paused ? `${tr.phase || 'IDLE'} (PAUSED)` : (tr.phase || 'IDLE');

  panel.innerHTML = `
    <div class="card-header" style="margin-bottom:10px;padding-bottom:10px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
        <h3 class="card-title">MSFS 2024 Real-Time ACARS</h3>
        ${statusBadge}
        ${armed ? `<span class="badge badge-jade mono">Armed: ${armed.flightNumber} (${armed.orig}→${armed.dest})</span>` : ''}
      </div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
          <input id="acars-auto-pirep-toggle" type="checkbox" ${state.pilot.autoFileAcarsPirep !== false ? 'checked' : ''} />
          <span>Auto-Log PIREP</span>
        </label>
        ${isArmedForThis
          ? `<button id="btn-acars-disarm" type="button" class="btn btn-sm" ${!acars.bridgeOnline ? 'disabled' : ''}>Disarm ACARS</button>`
          : `<button id="btn-acars-arm" type="button" class="btn btn-primary btn-sm" ${!acars.bridgeOnline ? 'disabled' : ''}>Arm ACARS for ${rel.flightNumber}</button>`}
        ${acars.demoActive
          ? `<button id="btn-acars-demo-stop" type="button" class="btn btn-sm btn-danger">Stop Demo</button>`
          : `<button id="btn-acars-demo-start" type="button" class="btn btn-sm" ${!acars.bridgeOnline ? 'disabled' : ''}>Run 30s Demo Flight</button>`}
      </div>
    </div>

    <div class="acars-telemetry-grid mono" style="margin-bottom:10px;">
      <div class="acars-cell"><div class="acars-cell-label">Phase</div><div class="acars-cell-val">${phaseLabel}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Altitude</div><div class="acars-cell-val">${tel ? `${tel.altFt.toLocaleString()} ft` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Ground Speed</div><div class="acars-cell-val">${tel ? `${tel.gsKt} kt` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Vert Speed</div><div class="acars-cell-val">${tel ? `${tel.vsFpm} fpm` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Sim Fuel</div><div class="acars-cell-val">${tel ? `${tel.fuelWeightKg.toLocaleString()} kg` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Dist To ${rel.dest}</div><div class="acars-cell-val">${distText}</div></div>
    </div>

    <div class="progress-track" style="height:6px;margin-bottom:10px;">
      <div class="progress-fill" style="width:${prog}%;"></div>
    </div>

    <div class="oooi-grid mono">
      <div class="acars-cell"><div class="acars-cell-label">OUT (Push/Taxi)</div><div class="acars-cell-val">${formatUtcShort(oooi.outIso)}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">OFF (Airborne)</div><div class="acars-cell-val">${formatUtcShort(oooi.offIso)}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">ON (Touchdown)</div><div class="acars-cell-val">${formatUtcShort(oooi.onIso)}${tr.landingRateFpm != null ? ` · ${tr.landingRateFpm} fpm` : ''}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">IN (Engines Off)</div><div class="acars-cell-val">${formatUtcShort(oooi.inIso)}</div></div>
    </div>
  `;

  document.getElementById('acars-auto-pirep-toggle')?.addEventListener('change', (e) => {
    state.pilot.autoFileAcarsPirep = e.target.checked;
    persistState();
  });

  document.getElementById('btn-acars-arm')?.addEventListener('click', async () => {
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/arm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          legId: ui.activeLeg?.legId || rel.releaseId,
          flightNumber: rel.flightNumber,
          orig: rel.orig,
          origIcao: rel.origIcao,
          dest: rel.dest,
          destIcao: rel.destIcao,
          scheduledBlockMin: rel.blockMin,
          aircraftReg: rel.aircraft.reg,
          variantCode: rel.variant.code,
          paxCount: rel.demand.totalPax,
          freightKg: rel.weights.freightKg,
          loadFactorPct: rel.demand.loadFactorPct,
          dateStr: rel.dateStr
        })
      });
      if (!resp.ok) throw new Error('Arm failed');
      const data = await resp.json();
      acars.tracker = data.tracker;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
      showToast(`ACARS armed for ${rel.flightNumber} (${rel.orig} → ${rel.dest}).`);
    } catch {
      showToast('Unable to reach local ACARS bridge.');
    }
  });

  document.getElementById('btn-acars-disarm')?.addEventListener('click', async () => {
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/disarm`, { method: 'POST' });
      const data = await resp.json();
      acars.tracker = data.tracker;
      acars.demoActive = data.demoActive;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
      showToast('ACARS disarmed.');
    } catch {}
  });

  document.getElementById('btn-acars-demo-start')?.addEventListener('click', async () => {
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/demo/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tickMs: 800,
          flightContext: {
            legId: ui.activeLeg?.legId || rel.releaseId,
            flightNumber: rel.flightNumber,
            orig: rel.orig,
            origIcao: rel.origIcao,
            dest: rel.dest,
            destIcao: rel.destIcao,
            scheduledBlockMin: rel.blockMin,
            aircraftReg: rel.aircraft.reg,
            variantCode: rel.variant.code,
            paxCount: rel.demand.totalPax,
            freightKg: rel.weights.freightKg,
            loadFactorPct: rel.demand.loadFactorPct,
            dateStr: rel.dateStr
          }
        })
      });
      const data = await resp.json();
      acars.tracker = data.tracker;
      acars.demoActive = data.demoActive;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
      showToast(`Started simulated MSFS flight for ${rel.flightNumber}...`);
    } catch {
      showToast('Start local ACARS bridge to run simulated flight.');
    }
  });

  document.getElementById('btn-acars-demo-stop')?.addEventListener('click', async () => {
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/demo/stop`, { method: 'POST' });
      const data = await resp.json();
      acars.demoActive = data.demoActive;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
    } catch {}
  });
}

function renderDispatchTab() {
  const root = document.getElementById('view-dispatch');
  if (!ui.activeLeg || !ui.activeRotation) {
    root.innerHTML = `<div class="card">No active sector selected. Choose a sector from My Roster or Network &amp; Open Time.</div>`;
    return;
  }

  const effectiveDate = ui.dispatchDateOverride || ui.activeLeg.dateStr;
  const activeTail = getAircraftByReg(ui.overrideTailReg || ui.activeLeg.aircraftReg);
  const legForCalc = {
    ...ui.activeLeg,
    dateStr: effectiveDate,
    arrDateStr: effectiveDate === ui.activeLeg.dateStr ? (ui.activeLeg.arrDateStr || effectiveDate) : effectiveDate,
    aircraftReg: activeTail.reg,
    aircraftVariant: activeTail.variant
  };

  const demand = estimateSectorDemand({
    rotation: ui.activeRotation,
    direction: legForCalc.direction,
    dateStr: effectiveDate,
    depLocal: legForCalc.stdLocal,
    aircraftVariant: activeTail.variant,
    rerollSalt: ui.rerollSalt
  });

  const release = buildDispatchRelease({
    leg: legForCalc,
    aircraft: activeTail,
    demand,
    extraFuelKg: ui.extraFuelKg,
    pilotProfile: state.pilot,
    useLegacyKti: state.pilot.useLegacyKti
  });
  currentDispatchRelease = release;

  const simbriefUrl = buildSimBriefUrl(release, state.pilot);
  const w = release.weights;
  const f = release.fuel;
  const isCompleted = state.completedLegIds.includes(ui.activeLeg.legId);

  const tailOptionsHtml = state.fleetState.map((ac) => {
    const v = getVariantSpec(ac.variant);
    return `<option value="${ac.reg}" ${ac.reg === activeTail.reg ? 'selected' : ''}>${ac.reg} · ${ac.variant} (${v.seats} seats) · ${ac.currentStation}</option>`;
  }).join('');

  const sb = ui.pulledSimBrief;
  const pulledSbHtml = sb ? `
    <div style="margin-top:12px;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:var(--surface-alt);font-size:12px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-bottom:4px;">
        <strong>SimBrief OFP Loaded: <span class="mono">${sb.callsign || release.callsign} (${sb.orig} → ${sb.dest})</span></strong>
        <span class="mono">${sb.cruiseFl} · CI ${sb.costIndex} · Wind ${sb.avgWind || 'N/A'} · Block Fuel ${sb.blockFuelKg ? `${sb.blockFuelKg.toLocaleString()} kg` : 'N/A'}</span>
      </div>
      <div class="mono muted" style="word-break:break-word;">RTE: ${sb.route || 'N/A'}</div>
      ${sb.origMetar ? `<div class="mono muted" style="margin-top:3px;">ORIG METAR: ${sb.origMetar}</div>` : ''}
      ${sb.destMetar ? `<div class="mono muted">DEST METAR: ${sb.destMetar}</div>` : ''}
    </div>
  ` : '';

  const srcBadge = formatScheduleSourceBadge(release.scheduleSource);
  const liveStatusChip = release.liveStatus && release.liveStatus !== 'Scheduled'
    ? `<span class="badge badge-gold mono">${release.liveStatus}</span>`
    : '';

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;">
        <div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
            <span class="badge badge-jade mono">${release.releaseId}</span>
            <span class="badge badge-neutral mono">${release.callsign}</span>
            <span class="badge ${srcBadge.cls} mono">${srcBadge.label}</span>
            ${liveStatusChip}
            <span class="badge ${getDemandBadgeClass(demand.demandTier)}">${demand.demandTier} DEMAND</span>
            ${isCompleted ? '<span class="badge badge-success">SECTOR LOGGED</span>' : ''}
          </div>
          <h2 style="margin:6px 0 2px;font-size:20px;">
            ${release.flightNumber} · ${release.origName} (${release.orig}/${release.origIcao}) → ${release.destName} (${release.dest}/${release.destIcao})
          </h2>
          <div class="muted mono">
            Gate ${release.origGate} → Gate ${release.destGate} · ALTN ${release.altnIcao} · STD ${release.stdUtc}Z (${release.stdLocal}L) · STA ${release.staUtc}Z (${release.staLocal}L) · ${release.distanceNm} NM · ${release.cruise.display} · CI ${release.costIndex}
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <a id="btn-simbrief-launch" href="${simbriefUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Dispatch on SimBrief ↗</a>
          <button id="btn-pull-simbrief" type="button" class="btn">Pull Latest SimBrief OFP</button>
          <button id="btn-copy-mcdu" type="button" class="btn">Copy MCDU Brief</button>
          <button id="btn-open-pirep" type="button" class="btn">${isCompleted ? 'Re-Log Flight' : 'Complete &amp; Log Flight'}</button>
        </div>
      </div>
      ${pulledSbHtml}
    </div>

    <div id="acars-live-panel" class="card" style="margin-bottom:16px;"></div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Pricing &amp; Seasonal Demand Model</h3>
            <div class="muted">Estimated market yield &amp; revenue-managed passenger load</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="dispatch-date-override" type="date" value="${effectiveDate}" class="input mono" style="width:auto;padding:5px 8px;font-size:12px;" title="Override date to test seasonal pricing & load shifts" />
            <button id="btn-resim-market" type="button" class="btn btn-sm">Re-Simulate Market</button>
          </div>
        </div>

        <div class="grid-3" style="gap:10px;margin-bottom:14px;">
          <div class="kpi-card">
            <div class="kpi-label">Est. Economy Fare</div>
            <div class="kpi-val mono">${fmtHkd(demand.estEconomyFareHKD)}</div>
            <div class="muted mono">Ref ${fmtHkd(demand.refEconomyFareHKD)} (${demand.fareIndex}×)</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Est. Business Fare</div>
            <div class="kpi-val mono">${fmtHkd(demand.estBusinessFareHKD)}</div>
            <div class="muted mono">Ref ${fmtHkd(demand.refBusinessFareHKD)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Total Load Factor</div>
            <div class="kpi-val mono">${demand.loadFactorPct}%</div>
            <div class="muted mono">${demand.totalPax} / ${demand.seatsTotal} Pax</div>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span><strong>Business Class (J)</strong> · ${demand.paxJ} / ${demand.seatsJ}</span>
            <span class="mono">${demand.lfJPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill gold" style="width:${demand.lfJPct}%;"></div>
          </div>
        </div>

        <div style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span><strong>Economy Class (Y)</strong> · ${demand.paxY} / ${demand.seatsY}</span>
            <span class="mono">${demand.lfYPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${demand.lfYPct}%;"></div>
          </div>
        </div>

        <div class="status-chip mono" style="width:100%;justify-content:space-between;margin-bottom:12px;">
          <span>Inventory Pressure: ${demand.fareBuckets}</span>
          <span>Bags: ${demand.checkedBagsCount} pcs (${demand.avgBagKg} kg avg)</span>
        </div>

        <div>
          <span class="field-label">Active Market Drivers</span>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${demand.drivers.map((drv) => `<span class="badge badge-neutral">${drv}</span>`).join('')}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Loadsheet &amp; Fuel Planner</h3>
            <div class="muted">Tail &amp; configuration selector + structural protection</div>
          </div>
          <div style="min-width:210px;">
            <select id="dispatch-tail-select" class="select" style="font-size:12px;padding:6px 8px;">${tailOptionsHtml}</select>
          </div>
        </div>

        ${w.payloadRestricted ? `<div class="badge badge-warn" style="margin-bottom:10px;width:100%;padding:6px 10px;">${w.restrictionReason}</div>` : ''}

        <div class="grid-2" style="gap:14px;">
          <div>
            <table class="data-table">
              <thead><tr><th>Mass Item</th><th style="text-align:right;">Weight (kg)</th></tr></thead>
              <tbody class="mono">
                <tr><td>OEW (${release.variant.code})</td><td style="text-align:right;">${w.oewKg.toLocaleString()}</td></tr>
                <tr><td>Passengers (${demand.totalPax} × 84)</td><td style="text-align:right;">${w.paxWeightKg.toLocaleString()}</td></tr>
                <tr><td>Checked Baggage</td><td style="text-align:right;">${w.baggageKg.toLocaleString()}</td></tr>
                <tr><td>Belly Freight (${demand.cargoCommodity.split('&')[0].trim()})</td><td style="text-align:right;">${w.freightKg.toLocaleString()}</td></tr>
                <tr><td><strong>Est. ZFW / MZFW</strong></td><td style="text-align:right;"><strong>${w.zfwKg.toLocaleString()}</strong> / ${w.mzfwKg.toLocaleString()}</td></tr>
                <tr><td><strong>Est. TOW / MTOW</strong></td><td style="text-align:right;"><strong>${w.towKg.toLocaleString()}</strong> / ${w.mtowKg.toLocaleString()}</td></tr>
                <tr><td><strong>Est. LW / MLW</strong></td><td style="text-align:right;"><strong>${w.lwKg.toLocaleString()}</strong> / ${w.mlwKg.toLocaleString()}</td></tr>
                <tr><td>ZFW CG / Stab Trim</td><td style="text-align:right;">${w.zfwMacPct}% MAC / ${w.stabTrim}</td></tr>
              </tbody>
            </table>
          </div>

          <div>
            <table class="data-table">
              <thead><tr><th>Fuel Component</th><th style="text-align:right;">Mass (kg)</th></tr></thead>
              <tbody class="mono">
                <tr><td>Trip Fuel (${release.airMin}m air)</td><td style="text-align:right;">${f.tripFuelKg.toLocaleString()}</td></tr>
                <tr><td>Contingency (5%)</td><td style="text-align:right;">${f.contingencyFuelKg.toLocaleString()}</td></tr>
                <tr><td>Alternate (${release.altnIcao})</td><td style="text-align:right;">${f.alternateFuelKg.toLocaleString()}</td></tr>
                <tr><td>Final Reserve (30m)</td><td style="text-align:right;">${f.finalReserveKg.toLocaleString()}</td></tr>
                <tr><td>Captain Extra Fuel</td><td style="text-align:right;">${f.extraFuelKg.toLocaleString()}</td></tr>
                <tr><td>Taxi Fuel (${release.taxiOutMin}m)</td><td style="text-align:right;">${f.taxiFuelKg.toLocaleString()}</td></tr>
                <tr><td><strong>Total Block Fuel</strong></td><td style="text-align:right;"><strong style="color:var(--jade-text);">${f.blockFuelKg.toLocaleString()}</strong></td></tr>
                <tr><td>Tank Capacity</td><td style="text-align:right;">${f.maxFuelKg.toLocaleString()}</td></tr>
              </tbody>
            </table>

            <div style="margin-top:12px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span class="field-label" style="margin:0;">Captain Extra Fuel (kg)</span>
                <span class="mono" style="font-weight:700;">+${ui.extraFuelKg} kg</span>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" data-extra-fuel="0">0</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="300">+300</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="600">+600</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="1000">+1000</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="1500">+1500</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('dispatch-date-override')?.addEventListener('change', (e) => {
    if (e.target.value) {
      ui.dispatchDateOverride = e.target.value;
      renderDispatchTab();
    }
  });

  document.getElementById('btn-resim-market')?.addEventListener('click', () => {
    ui.rerollSalt += 1;
    renderDispatchTab();
  });

  document.getElementById('dispatch-tail-select')?.addEventListener('change', (e) => {
    ui.overrideTailReg = e.target.value;
    renderDispatchTab();
  });

  root.querySelectorAll('[data-extra-fuel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.extraFuelKg = Number(btn.dataset.extraFuel);
      renderDispatchTab();
    });
  });

  document.getElementById('btn-copy-mcdu')?.addEventListener('click', async () => {
    const txt = formatMcduBriefing(release);
    try {
      await navigator.clipboard.writeText(txt);
      showToast('MCDU / Dispatch summary copied to clipboard.');
    } catch {
      showToast('Clipboard blocked — view brief in SimBrief remarks.');
    }
  });

  document.getElementById('btn-pull-simbrief')?.addEventListener('click', async () => {
    const uname = (state.pilot.simbriefUsername || '').trim();
    const uid = (state.pilot.simbriefPilotId || '').trim();
    if (!uname && !uid) {
      showToast('Set your SimBrief Username or Pilot ID in Fleet & Settings first.');
      return;
    }
    const qs = new URLSearchParams();
    if (uname) qs.set('username', uname);
    else qs.set('userid', uid);
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/simbrief?${qs.toString()}`);
      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || 'SimBrief pull failed');
      ui.pulledSimBrief = data;
      showToast(`Pulled SimBrief OFP for ${data.callsign || release.callsign} (${data.orig} → ${data.dest}).`);
      renderDispatchTab();
    } catch (err) {
      showToast(acars.bridgeOnline ? `SimBrief pull error: ${err.message}` : 'Run local bridge (start-cathay-acars.bat) to pull SimBrief OFPs.');
    }
  });

  document.getElementById('btn-open-pirep')?.addEventListener('click', () => {
    openPirepModal(release);
  });

  renderAcarsPanelContent(release);
}

// ==================== TAB 3: NETWORK & OPEN TIME ====================
function getFilteredRotations() {
  const f = ui.networkFilters;
  const query = f.search.trim().toLowerCase();
  const catalog = getActiveCatalogForDate(state.simDateStr);
  return catalog.filter((rot) => {
    const ap = AIRPORTS[rot.dest];
    if (!ap) return false;
    if (f.region !== 'ALL' && ap.region !== f.region) return false;
    if (f.market !== 'ALL' && rot.marketType !== f.market) return false;
    if (f.duration === 'short' && rot.outBlockMin > 120) return false;
    if (f.duration === 'medium' && (rot.outBlockMin <= 120 || rot.outBlockMin > 190)) return false;
    if (f.duration === 'long' && rot.outBlockMin <= 190) return false;
    if (query) {
      const hay = `${rot.dest} ${ap.icao} ${ap.city} ${ap.country} CX${rot.outFlt} CX${rot.inFlt}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function renderNetworkTableRows() {
  const tbody = document.getElementById('network-table-body');
  const countEl = document.getElementById('network-count-badge');
  if (!tbody) return;
  const filtered = getFilteredRotations();
  if (countEl) countEl.textContent = `${filtered.length} Rotations Shown`;

  tbody.innerHTML = filtered.map((rot) => {
    const ap = AIRPORTS[rot.dest];
    const variant = rot.prefer32P ? '32P' : '32Q';
    const srcBadge = formatScheduleSourceBadge(rot.scheduleSource);
    const gateNote = rot.outGate ? ` · Gate ${rot.outGate}` : '';
    const liveNote = rot.liveStatus && rot.liveStatus !== 'Scheduled' ? ` · ${rot.liveStatus}` : '';
    const demand = estimateSectorDemand({
      rotation: rot,
      direction: 'outbound',
      dateStr: state.simDateStr,
      depLocal: rot.depHkgLocal,
      aircraftVariant: variant
    });
    return `
      <tr>
        <td>
          <strong>${ap.city} (${rot.dest})</strong>
          <div class="muted mono">${ap.icao} · ${REGION_LABELS[ap.region]}</div>
        </td>
        <td class="mono">
          CX${rot.outFlt} / CX${rot.inFlt}
          <span class="badge ${srcBadge.cls}" style="margin-left:4px;">${srcBadge.label}</span>
          <div class="muted">${rot.depHkgLocal}L · ${rot.patternType.toUpperCase()}${gateNote}${liveNote}</div>
        </td>
        <td class="mono">${fmtMins(rot.outBlockMin)}<div class="muted">${rot.prefer32P ? '32P (195)' : '32Q (202)'}</div></td>
        <td class="mono">${fmtHkd(demand.estEconomyFareHKD)}<div class="muted">${demand.fareIndex}× baseline</div></td>
        <td><span class="badge ${getDemandBadgeClass(demand.demandTier)} mono">${demand.loadFactorPct}% · ${demand.demandTier}</span></td>
        <td style="text-align:right;white-space:nowrap;">
          <button type="button" class="btn btn-sm" data-preview-rot="${rot.id}">Preview Dispatch</button>
          <button type="button" class="btn btn-primary btn-sm" data-pickup-rot="${rot.id}">Pick Up Open Time</button>
        </td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="6" class="muted">No rotations match these filters.</td></tr>';

  tbody.querySelectorAll('[data-preview-rot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rot = findRotationById(btn.dataset.previewRot, state.simDateStr);
      if (!rot) return;
      const adhoc = createAdHocPairing({ rotation: rot, dateStr: state.simDateStr, isLayover: false, fleetState: state.fleetState });
      setActiveLeg(adhoc.legs[0]);
      switchTab('dispatch');
    });
  });

  tbody.querySelectorAll('[data-pickup-rot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rot = findRotationById(btn.dataset.pickupRot, state.simDateStr);
      if (!rot) return;
      const isLayover = rot.patternType === 'layover';
      const adhoc = createAdHocPairing({
        rotation: rot,
        dateStr: state.simDateStr,
        isLayover,
        fleetState: state.fleetState,
        seed: Date.now() % 997
      });
      roster = {
        ...roster,
        pairings: [adhoc, ...roster.pairings]
      };
      ui.selectedPairingId = adhoc.id;
      setActiveLeg(adhoc.legs[0]);
      showToast(`Added ${adhoc.id} to top of your active roster.`);
      switchTab('roster');
    });
  });
}

function renderNetworkTab() {
  const root = document.getElementById('view-network');
  const f = ui.networkFilters;
  const catalog = getActiveCatalogForDate(state.simDateStr);
  const outstationCount = getOutstations().length;
  const srcBadge = formatScheduleSourceBadge(catalog[0]?.scheduleSource || ui.liveSchedule.provider);

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">A321neo Route Network &amp; Open Time Board</h2>
          <div class="muted">${outstationCount} A321neo outstations · ${catalog.length} verified rotations · Live pricing &amp; load simulation for ${state.simDateStr}</div>
        </div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <span class="badge ${srcBadge.cls} mono">${srcBadge.label}</span>
          <span id="network-count-badge" class="badge badge-jade mono">${catalog.length} Rotations Shown</span>
          <button id="net-sync-schedule-btn" type="button" class="btn btn-sm">${ui.liveSchedule.status === 'syncing' ? 'Syncing...' : 'Sync Live Upcoming'}</button>
        </div>
      </div>

      <div class="grid-4" style="gap:10px;">
        <div>
          <label for="net-search" class="field-label">Search City / IATA / Flight</label>
          <input id="net-search" type="search" value="${f.search}" placeholder="e.g. KIX, Osaka, CX598" class="input" />
        </div>
        <div>
          <label for="net-region" class="field-label">Region</label>
          <select id="net-region" class="select">
            <option value="ALL" ${f.region === 'ALL' ? 'selected' : ''}>All Regions</option>
            <option value="TW" ${f.region === 'TW' ? 'selected' : ''}>Taiwan</option>
            <option value="JP_KR" ${f.region === 'JP_KR' ? 'selected' : ''}>Japan &amp; Korea</option>
            <option value="SEA" ${f.region === 'SEA' ? 'selected' : ''}>Southeast Asia</option>
            <option value="CN" ${f.region === 'CN' ? 'selected' : ''}>Chinese Mainland</option>
          </select>
        </div>
        <div>
          <label for="net-market" class="field-label">Market Profile</label>
          <select id="net-market" class="select">
            <option value="ALL" ${f.market === 'ALL' ? 'selected' : ''}>All Markets</option>
            <option value="trunk_business" ${f.market === 'trunk_business' ? 'selected' : ''}>Trunk Business</option>
            <option value="regional_mixed" ${f.market === 'regional_mixed' ? 'selected' : ''}>Regional Mixed</option>
            <option value="leisure_resort" ${f.market === 'leisure_resort' ? 'selected' : ''}>Leisure &amp; Resort</option>
            <option value="secondary_mainland" ${f.market === 'secondary_mainland' ? 'selected' : ''}>Secondary Mainland</option>
          </select>
        </div>
        <div>
          <label for="net-duration" class="field-label">Sector Duration</label>
          <select id="net-duration" class="select">
            <option value="ALL" ${f.duration === 'ALL' ? 'selected' : ''}>Any Duration</option>
            <option value="short" ${f.duration === 'short' ? 'selected' : ''}>Short (&le; 2h)</option>
            <option value="medium" ${f.duration === 'medium' ? 'selected' : ''}>Medium (2–3.2h)</option>
            <option value="long" ${f.duration === 'long' ? 'selected' : ''}>Long (&gt; 3.2h)</option>
          </select>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Destination</th>
              <th>Flight Pair &amp; Wave</th>
              <th>Block &amp; Config</th>
              <th>Est. Economy Fare</th>
              <th>Projected Demand</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody id="network-table-body"></tbody>
        </table>
      </div>
    </div>
  `;

  renderNetworkTableRows();

  document.getElementById('net-sync-schedule-btn')?.addEventListener('click', () => {
    syncLiveSchedules({ forceRefresh: true, silent: false });
  });

  document.getElementById('net-search')?.addEventListener('input', (e) => {
    ui.networkFilters.search = e.target.value;
    renderNetworkTableRows();
  });
  document.getElementById('net-region')?.addEventListener('change', (e) => {
    ui.networkFilters.region = e.target.value;
    renderNetworkTableRows();
  });
  document.getElementById('net-market')?.addEventListener('change', (e) => {
    ui.networkFilters.market = e.target.value;
    renderNetworkTableRows();
  });
  document.getElementById('net-duration')?.addEventListener('change', (e) => {
    ui.networkFilters.duration = e.target.value;
    renderNetworkTableRows();
  });
}

// ==================== TAB 4: LOGBOOK & CAREER ====================
function renderLogbookTab() {
  const root = document.getElementById('view-logbook');
  const s = state.careerStats;
  const { current, next, progressPct } = getRankForHours(s.totalHours);
  const outstations = getOutstations();

  const avgLf = s.sectorsFlown > 0 ? Math.round(s.totalLoadFactorSum / s.sectorsFlown) : 0;
  const avgRate = s.sectorsFlown > 0 ? Math.round(s.landingRateSum / s.sectorsFlown) : 0;
  const onTimePct = s.sectorsFlown > 0 ? Math.round((s.onTimeCount / s.sectorsFlown) * 100) : 100;

  const unlockCardsHtml = Object.values(FLEET_REGISTRY).map((fl) => {
    const unlocked = s.totalHours >= fl.unlockHours && fl.active;
    const rankReady = s.totalHours >= fl.unlockHours;
    return `
      <div class="kpi-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${fl.name}</strong>
          <span class="badge ${unlocked ? 'badge-success' : rankReady ? 'badge-gold' : 'badge-neutral'}">
            ${unlocked ? 'ACTIVE' : rankReady ? 'RANK READY' : `AT ${fl.unlockRank} (${fl.unlockHours}h)`}
          </span>
        </div>
        <div class="muted" style="margin-top:4px;">${fl.icaoModel} · ${fl.engine}</div>
      </div>
    `;
  }).join('');

  const stampGroupsHtml = ['TW', 'JP_KR', 'SEA', 'CN'].map((reg) => {
    const aps = outstations.filter((a) => a.region === reg).sort((a, b) => a.iata.localeCompare(b.iata));
    const visitedInReg = aps.filter((a) => state.visitedAirports.includes(a.iata)).length;
    return `
      <div style="margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>${REGION_LABELS[reg]}</strong>
          <span class="mono muted">${visitedInReg} / ${aps.length} Visited</span>
        </div>
        <div class="stamp-grid">
          ${aps.map((a) => {
            const vis = state.visitedAirports.includes(a.iata);
            return `
              <div class="stamp-box ${vis ? 'visited' : ''}">
                <div class="mono" style="font-weight:700;">${a.iata}</div>
                <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${a.city}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }).join('');

  const pirepRows = state.logbook.map((e) => `
    <tr>
      <td class="mono">${e.dateStr}</td>
      <td class="mono"><strong>${e.flightNumber}</strong></td>
      <td class="mono">${e.orig} → ${e.dest}</td>
      <td class="mono">${e.aircraftReg} (${e.variantCode})</td>
      <td class="mono">${fmtMins(e.actualBlockMin)}</td>
      <td class="mono">${e.landingRateFpm} fpm</td>
      <td class="mono">${e.paxCount} pax (${e.loadFactorPct}%)</td>
      <td><span class="badge ${e.onTime ? 'badge-success' : 'badge-warn'}">${e.onTime ? 'ON TIME' : 'DELAYED'}</span></td>
      <td class="muted">${e.remarks || '—'}</td>
    </tr>
  `).join('');

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">${current.code} · ${current.title}</h2>
          <div class="muted">${current.badge} · ${next ? `${(next.minHours - s.totalHours).toFixed(1)} hrs to ${next.title} (${next.code})` : 'Maximum Cathay Flight Crew Rank Achieved'}</div>
        </div>
        <span class="badge badge-jade mono">${s.totalHours.toFixed(1)} Total Hours</span>
      </div>
      <div class="progress-track" style="height:10px;margin-bottom:14px;">
        <div class="progress-fill" style="width:${progressPct}%;"></div>
      </div>
      <div class="grid-3" style="gap:10px;">${unlockCardsHtml}</div>
    </div>

    <div class="grid-4" style="margin-bottom:16px;">
      <div class="kpi-card"><div class="kpi-label">Sectors Flown</div><div class="kpi-val mono">${s.sectorsFlown}</div></div>
      <div class="kpi-card"><div class="kpi-label">Passengers / Freight</div><div class="kpi-val mono">${s.paxCarried.toLocaleString()} / ${(s.cargoKgCarried / 1000).toFixed(1)}t</div></div>
      <div class="kpi-card"><div class="kpi-label">Avg LF / Touchdown</div><div class="kpi-val mono">${avgLf}% / ${avgRate} fpm</div></div>
      <div class="kpi-card"><div class="kpi-label">Network Stamps / OTP</div><div class="kpi-val mono">${state.visitedAirports.length} / ${outstations.length} (${onTimePct}%)</div></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">A321neo Destination Stamp Card</h3>
          <span class="badge badge-jade mono">${state.visitedAirports.length} / ${outstations.length}</span>
        </div>
        ${stampGroupsHtml}
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Completed Flight Logbook (PIREPs)</h3>
          <span class="badge badge-neutral mono">${state.logbook.length} Entries</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Date</th><th>Flight</th><th>Sector</th><th>Tail</th><th>Block</th><th>Rate</th><th>Load</th><th>OTP</th><th>Remarks</th>
              </tr>
            </thead>
            <tbody>${pirepRows || '<tr><td colspan="9" class="muted">No flights logged yet. Open a Dispatch Release and complete a sector!</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// ==================== TAB 5: FLEET & SETTINGS ====================
function renderFleetTab() {
  const root = document.getElementById('view-fleet');

  const fleetRows = state.fleetState.map((ac) => {
    const v = getVariantSpec(ac.variant);
    return `
      <tr>
        <td class="mono"><strong>${ac.reg}</strong></td>
        <td class="mono">${ac.fin}</td>
        <td><span class="badge ${ac.variant === '32P' ? 'badge-gold' : 'badge-jade'} mono">${ac.variant} (${v.businessSeats}J/${v.economySeats}Y)</span></td>
        <td class="mono">${ac.selcal}</td>
        <td class="mono">${ac.currentStation}</td>
        <td class="mono">${ac.deliveredYear}</td>
        <td class="mono">${ac.hours.toFixed(1)} hrs</td>
      </tr>
    `;
  }).join('');

  const stubCards = Object.values(FLEET_REGISTRY).filter((f) => !f.active).map((f) => `
    <div class="kpi-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>${f.code} · ${f.name}</strong>
        <span class="badge badge-neutral">Ready for Fleet Pack</span>
      </div>
      <div class="muted" style="margin-top:4px;">${f.icaoModel} · ${f.engine} · Range ${f.rangeNm.toLocaleString()} NM</div>
      <div class="muted" style="margin-top:4px;">${f.note}</div>
    </div>
  `).join('');

  const feedBadge = formatScheduleSourceBadge(ui.liveSchedule.provider);

  root.innerHTML = `
    <div class="grid-2" style="margin-bottom:16px;">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Pilot Profile &amp; SimBrief Integration</h2>
            <div class="muted">Saved locally in your browser · Optional custom airframe support</div>
          </div>
        </div>
        <form id="settings-form" style="display:grid;gap:12px;">
          <div class="grid-2" style="gap:10px;">
            <div>
              <label for="set-pilot-name" class="field-label">Captain / Pilot Name</label>
              <input id="set-pilot-name" type="text" value="${state.pilot.name}" class="input mono" required />
            </div>
            <div>
              <label for="set-staff-id" class="field-label">Cathay Staff ID</label>
              <input id="set-staff-id" type="text" value="${state.pilot.staffId}" class="input mono" required />
            </div>
            <div>
              <label for="set-sb-username" class="field-label">SimBrief Username / Alias (Optional)</label>
              <input id="set-sb-username" type="text" value="${state.pilot.simbriefUsername || ''}" placeholder="Navigraph alias for OFP pull" class="input mono" />
            </div>
            <div>
              <label for="set-sb-pid" class="field-label">SimBrief Pilot ID (Optional)</label>
              <input id="set-sb-pid" type="text" value="${state.pilot.simbriefPilotId || ''}" placeholder="e.g. 524528" class="input mono" />
            </div>
            <div>
              <label for="set-sb-airframe" class="field-label">Custom SimBrief A321neo ID (Optional)</label>
              <input id="set-sb-airframe" type="text" value="${state.pilot.customSimbriefAirframeId || ''}" placeholder="e.g. 524528_1630222030662" class="input mono" />
            </div>
            <div>
              <label for="set-acars-url" class="field-label">Local ACARS Bridge URL (Optional)</label>
              <input id="set-acars-url" type="text" value="${state.pilot.acarsBridgeUrl || ''}" placeholder="http://127.0.0.1:3210" class="input mono" />
            </div>
          </div>

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-auto-pirep" type="checkbox" ${state.pilot.autoFileAcarsPirep !== false ? 'checked' : ''} />
            <span>Automatically log PIREP when MSFS 2024 engines shut down at the arrival gate</span>
          </label>

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-legacy-kti" type="checkbox" ${state.pilot.useLegacyKti ? 'checked' : ''} />
            <span>Use legacy Phnom Penh ICAO <code class="mono">VDPP</code> instead of Techo Intl <code class="mono">VDTI</code> for older simulator AIRACs</span>
          </label>

          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="submit" class="btn btn-primary">Save Settings</button>
            <button id="btn-export-json" type="button" class="btn">Export Career JSON</button>
            <label class="btn" style="cursor:pointer;">
              Import Career JSON
              <input id="input-import-json" type="file" accept="application/json" class="hidden" />
            </label>
            <button id="btn-reset-career" type="button" class="btn btn-danger">Reset Career</button>
          </div>
        </form>
      </div>

      <div style="display:grid;gap:16px;">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Real-World Schedule Feed</h3>
              <div class="muted">Zero-config HKIA Open Data via <code class="mono">npm start</code> + optional AirLabs API key</div>
            </div>
            <span class="badge ${feedBadge.cls} mono">${feedBadge.label}</span>
          </div>

          <div class="grid-2" style="gap:10px;margin-bottom:10px;">
            <div>
              <label for="set-schedule-scope" class="field-label">Schedule Scope</label>
              <select id="set-schedule-scope" class="select">
                <option value="a21n" ${(state.pilot.liveScheduleScope || 'a21n') === 'a21n' ? 'selected' : ''}>A321neo Fleet Only (32Q / 32P)</option>
                <option value="all_cx" ${state.pilot.liveScheduleScope === 'all_cx' ? 'selected' : ''}>All Live CX Regional (HKIA)</option>
              </select>
            </div>
            <div>
              <label for="set-airlabs-key" class="field-label">AirLabs API Key (Optional)</label>
              <input id="set-airlabs-key" type="password" value="${state.pilot.airlabsApiKey || ''}" placeholder="Free tier adds live A21N aircraft filter" class="input mono" autocomplete="off" />
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
            <span class="muted mono">
              Live days: ${ui.liveSchedule.liveDateCount} · DOW proj: ${ui.liveSchedule.rollingDateCount} · Static NW26: ${ui.liveSchedule.staticDateCount}
            </span>
            <button id="btn-test-live-schedule" type="button" class="btn btn-primary btn-sm">Test &amp; Sync Live Schedule</button>
          </div>
          ${ui.liveSchedule.warnings?.length ? `<div class="muted" style="margin-top:6px;">${ui.liveSchedule.warnings[0]}</div>` : ''}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Extensible Widebody Fleet Roadmap</h3>
              <div class="muted">Modular fleet registry ready for future route packs</div>
            </div>
          </div>
          <div style="display:grid;gap:10px;">${stubCards}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Cathay Pacific Airbus A321neo Fleet (18 Active Airframes)</h3>
          <div class="muted">Live airframe location &amp; hours updated on each logged flight</div>
        </div>
        <span class="badge badge-jade mono">16 × 32Q (202) · 2 × 32P (195)</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Registration</th><th>FIN</th><th>Cabin Config</th><th>SELCAL</th><th>Current Station</th><th>Delivered</th><th>Total Hours</th>
            </tr>
          </thead>
          <tbody>${fleetRows}</tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('settings-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const prevBridgeUrl = state.pilot.acarsBridgeUrl || '';
    const prevScope = state.pilot.liveScheduleScope || 'a21n';
    const prevKey = state.pilot.airlabsApiKey || '';
    state.pilot.name = document.getElementById('set-pilot-name').value.trim().toUpperCase() || 'A. WONG';
    state.pilot.staffId = document.getElementById('set-staff-id').value.trim().toUpperCase() || 'CX84210';
    state.pilot.simbriefUsername = document.getElementById('set-sb-username').value.trim();
    state.pilot.simbriefPilotId = document.getElementById('set-sb-pid').value.trim();
    state.pilot.customSimbriefAirframeId = document.getElementById('set-sb-airframe').value.trim();
    state.pilot.acarsBridgeUrl = document.getElementById('set-acars-url').value.trim();
    state.pilot.liveScheduleScope = document.getElementById('set-schedule-scope')?.value === 'all_cx' ? 'all_cx' : 'a21n';
    state.pilot.airlabsApiKey = (document.getElementById('set-airlabs-key')?.value || '').trim();
    state.pilot.autoFileAcarsPirep = document.getElementById('set-auto-pirep').checked;
    state.pilot.useLegacyKti = document.getElementById('set-legacy-kti').checked;
    persistState();
    updateHeader();
    if (state.pilot.acarsBridgeUrl !== prevBridgeUrl) startAcarsStream(true);
    if (state.pilot.liveScheduleScope !== prevScope || state.pilot.airlabsApiKey !== prevKey) {
      syncLiveSchedules({ forceRefresh: true, silent: false });
    } else {
      showToast('Pilot, SimBrief & ACARS settings saved.');
    }
  });

  document.getElementById('btn-test-live-schedule')?.addEventListener('click', () => {
    state.pilot.liveScheduleScope = document.getElementById('set-schedule-scope')?.value === 'all_cx' ? 'all_cx' : 'a21n';
    state.pilot.airlabsApiKey = (document.getElementById('set-airlabs-key')?.value || '').trim();
    persistState();
    syncLiveSchedules({ forceRefresh: true, silent: false });
  });

  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    const blob = new Blob([exportCareerJson(state)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cathay-crewlink-${state.pilot.staffId}-${state.simDateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Career backup JSON downloaded.');
  });

  document.getElementById('input-import-json')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      state = importCareerJson(text);
      persistState();
      rebuildRoster();
      setActiveLeg(findFirstPendingLeg());
      showToast('Career backup restored successfully.');
      renderCurrentTab();
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
  });

  document.getElementById('btn-reset-career')?.addEventListener('click', () => {
    if (!window.confirm('Reset all logged hours, PIREPs, and visited destination stamps?')) return;
    state = createDefaultCareerState(state.simDateStr);
    persistState();
    rebuildRoster();
    setActiveLeg(findFirstPendingLeg());
    showToast('Career profile reset.');
    renderCurrentTab();
  });
}

// ==================== PIREP MODAL ====================
let modalReleaseCtx = null;

function openPirepModal(release, prefill = null) {
  modalReleaseCtx = release;
  document.getElementById('pirep-flight-summary').innerHTML = `
    <span><strong>${release.flightNumber}</strong> · ${release.orig} → ${release.dest} (${release.aircraft.reg})</span>
    <span>${release.demand.totalPax} Pax · ${release.weights.freightKg} kg</span>
  `;
  document.getElementById('pirep-actual-block').value = prefill?.actualBlockMin ?? release.blockMin;
  document.getElementById('pirep-landing-rate').value = prefill?.landingRateFpm ?? -135;
  document.getElementById('pirep-fuel-rem').value = prefill?.fuelRemainingKg ?? (release.fuel.alternateFuelKg + release.fuel.finalReserveKg + Math.round(release.fuel.contingencyFuelKg * 0.6) + release.fuel.extraFuelKg);
  document.getElementById('pirep-ontime').value = String(prefill?.onTime ?? true);
  document.getElementById('pirep-remarks').value = prefill?.remarks ?? '';
  document.getElementById('pirep-modal').classList.remove('hidden');
}

document.getElementById('pirep-cancel-btn')?.addEventListener('click', () => {
  document.getElementById('pirep-modal').classList.add('hidden');
});

document.getElementById('pirep-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!modalReleaseCtx) return;
  const prevRank = getRankForHours(state.careerStats.totalHours).current.code;

  state = recordCompletedFlight(state, {
    legId: ui.activeLeg?.legId || modalReleaseCtx.releaseId,
    dateStr: modalReleaseCtx.dateStr,
    flightNumber: modalReleaseCtx.flightNumber,
    orig: modalReleaseCtx.orig,
    dest: modalReleaseCtx.dest,
    destIcao: modalReleaseCtx.destIcao,
    aircraftReg: modalReleaseCtx.aircraft.reg,
    variantCode: modalReleaseCtx.variant.code,
    scheduledBlockMin: modalReleaseCtx.blockMin,
    actualBlockMin: Number(document.getElementById('pirep-actual-block').value),
    landingRateFpm: Number(document.getElementById('pirep-landing-rate').value),
    fuelRemainingKg: Number(document.getElementById('pirep-fuel-rem').value),
    paxCount: modalReleaseCtx.demand.totalPax,
    freightKg: modalReleaseCtx.weights.freightKg,
    loadFactorPct: modalReleaseCtx.demand.loadFactorPct,
    onTime: document.getElementById('pirep-ontime').value === 'true',
    remarks: document.getElementById('pirep-remarks').value
  });
  persistState();
  document.getElementById('pirep-modal').classList.add('hidden');

  const newRank = getRankForHours(state.careerStats.totalHours).current;
  if (newRank.code !== prevRank) {
    showToast(`Promoted to ${newRank.title} (${newRank.code})! Sector logged.`);
  } else {
    showToast(`${modalReleaseCtx.flightNumber} logged (${state.careerStats.totalHours.toFixed(1)} total hrs).`);
  }

  const nextLeg = findFirstPendingLeg();
  if (nextLeg) setActiveLeg(nextLeg);
  switchTab('logbook');
});

// ==================== ACARS SSE CLIENT & SERVER SYNC ====================
let acarsEventSource = null;
let acarsRetryTimer = null;

function handleAcarsPayload(payload) {
  if (!payload) return;
  acars.bridgeOnline = true;
  acars.demoActive = Boolean(payload.demoActive);
  if (payload.simStatus) acars.simStatus = payload.simStatus;
  if (payload.tracker) acars.tracker = payload.tracker;
  updateAcarsHeaderPill();
  if (ui.activeTab === 'dispatch') {
    renderAcarsPanelContent();
  }
}

function handleCompletedAcarsPirep(pirep) {
  if (!pirep) return;
  const key = `${pirep.legId}|${pirep.oooi?.inIso || pirep.dateStr}`;
  if (acars.lastHandledPirepKey === key) return;
  acars.lastHandledPirepKey = key;

  if (state.pilot.autoFileAcarsPirep !== false) {
    const prevRank = getRankForHours(state.careerStats.totalHours).current.code;
    state = recordCompletedFlight(state, pirep);
    persistState();
    const newRank = getRankForHours(state.careerStats.totalHours).current;
    const msg = newRank.code !== prevRank
      ? `ACARS Auto-PIREP Logged & Promoted to ${newRank.title}: ${pirep.flightNumber} (${pirep.landingRateFpm} fpm)`
      : `ACARS Auto-PIREP Logged: ${pirep.flightNumber} · ${pirep.landingRateFpm} fpm · ${fmtMins(pirep.actualBlockMin)}`;
    showToast(msg);
    const nextLeg = findFirstPendingLeg();
    if (nextLeg) setActiveLeg(nextLeg);
    renderCurrentTab();
  } else if (currentDispatchRelease) {
    openPirepModal(currentDispatchRelease, pirep);
    showToast(`ACARS detected engine shutdown for ${pirep.flightNumber} — review & submit PIREP.`);
  }
}

async function syncCareerFromServer() {
  try {
    const resp = await fetch(`${getBridgeBaseUrl()}/api/career`);
    if (!resp.ok) return;
    const data = await resp.json();
    if (data.exists && data.state && data.state.logbook?.length >= state.logbook.length) {
      state = importCareerJson(JSON.stringify(data.state));
      saveCareerState(state);
      rebuildRoster();
      setActiveLeg(findFirstPendingLeg());
      renderCurrentTab();
    } else if (state.logbook.length > 0 || !data.exists) {
      persistState();
    }
  } catch {
    // Bridge offline — stay in browser localStorage mode
  }
}

function startAcarsStream(forceReconnect = false) {
  if (typeof EventSource === 'undefined') return;
  if (acarsEventSource && !forceReconnect) return;
  if (acarsEventSource) {
    acarsEventSource.close();
    acarsEventSource = null;
  }
  clearTimeout(acarsRetryTimer);

  try {
    const es = new EventSource(`${getBridgeBaseUrl()}/api/acars/stream`);
    acarsEventSource = es;

    es.addEventListener('state', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const wasOffline = !acars.bridgeOnline;
        handleAcarsPayload(data);
        if (wasOffline) {
          syncCareerFromServer();
          syncLiveSchedules({ silent: true });
        }
      } catch {}
    });

    es.addEventListener('status', (ev) => {
      try { handleAcarsPayload(JSON.parse(ev.data)); } catch {}
    });

    es.addEventListener('pirep', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        handleAcarsPayload(data);
        if (data.completedPirep) handleCompletedAcarsPirep(data.completedPirep);
      } catch {}
    });

    es.onerror = () => {
      es.close();
      if (acarsEventSource === es) acarsEventSource = null;
      acars.bridgeOnline = false;
      acars.demoActive = false;
      updateAcarsHeaderPill();
      if (ui.activeTab === 'dispatch') renderAcarsPanelContent();
      clearTimeout(acarsRetryTimer);
      acarsRetryTimer = setTimeout(() => startAcarsStream(true), 8000);
    };
  } catch {
    acars.bridgeOnline = false;
  }
}

// ==================== GLOBAL EVENTS ====================
document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

document.getElementById('global-sim-date')?.addEventListener('change', (e) => {
  if (!e.target.value) return;
  state.simDateStr = e.target.value;
  persistState();
  rebuildRoster();
  ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id;
  setActiveLeg(findFirstPendingLeg());
  showToast(`Simulation date set to ${state.simDateStr} — updating schedules & demand.`);
  renderCurrentTab();
  syncLiveSchedules({ silent: true });
});

document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
  ui.theme = ui.theme === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', ui.theme);
  document.getElementById('theme-toggle-btn').textContent = ui.theme === 'light' ? 'Dark Mode' : 'Light Mode';
});

renderCurrentTab();
startAcarsStream();
syncLiveSchedules({ silent: true });
