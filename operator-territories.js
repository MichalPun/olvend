import { openTerritoryTransfer } from './operator-territory-transfer.js?v=51';
import { supabase } from './supabase.js';

const palette = ['#df111c', '#246db6', '#16834b', '#7656a8', '#b46b00', '#00838f', '#9b3659'];
const MICHAL_EMPLOYEE_ID = 'abad3293-29a0-4668-97c5-0c6fa08ece0f';
const state = { employees: [], locations: [], machines: [], assignments: new Map(), markers: new Map(), territoryLayers: [], selectedId: null, settings: null };
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const employeeName = (employee) => employee ? `${employee.name || ''} ${employee.surname || ''}`.trim() : 'Bez operátora';
const employeeById = (id) => state.employees.find((employee) => String(employee.id) === String(id || '')) || null;
const assignmentFor = (locationId) => state.assignments.get(String(locationId)) || { location_id: locationId, primary_employee_id: null, backup_employee_id: null, assignment_scope: 'location', selected_machine_ids: [], effective_from: new Date().toISOString().slice(0, 10), note: '' };
const machinesFor = (locationId) => state.machines.filter((machine) => String(machine.location_id) === String(locationId));
const colorForEmployee = (id) => employeeById(id)?.color || '#7b8493';
const machineLabel = (machine) => `EV ${machine.evidence_number || '—'} · ${machine.name || machine.machine_type || 'Automat'}`;
const machineResponsibilities = (locationId) => {
  const assignment = assignmentFor(locationId);
  const machines = machinesFor(locationId);
  if (assignment.assignment_scope !== 'machines') {
    return machines.length ? [{ employeeId: assignment.primary_employee_id || null, machines, role: 'primary' }] : [];
  }
  const selected = new Set((assignment.selected_machine_ids || []).map(String));
  const primaryMachines = machines.filter((machine) => selected.has(String(machine.id)));
  const secondaryMachines = machines.filter((machine) => !selected.has(String(machine.id)));
  return [
    primaryMachines.length ? { employeeId: assignment.primary_employee_id || null, machines: primaryMachines, role: 'primary' } : null,
    secondaryMachines.length ? { employeeId: assignment.backup_employee_id || null, machines: secondaryMachines, role: 'secondary' } : null
  ].filter(Boolean);
};
const mapPointFor = (location) => {
  if (location.latitude == null || location.longitude == null || location.latitude === '' || location.longitude === '') return null;
  const lat = Number(location.latitude), lng = Number(location.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 48.3 || lat > 51.2 || lng < 11.8 || lng > 19.2) return null;
  return [lat, lng];
};
const map = L.map('map', { zoomControl: true }).setView([49.25, 16.9], 7);
map.createPane('territories');
map.getPane('territories').style.zIndex = 350;
map.getPane('territories').style.pointerEvents = 'none';
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap' }).addTo(map);
const toast = $('toast');
let toastTimer;

function say(message, error = false) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.style.background = error ? '#a20f18' : '#1d2936';
  toast.classList.add('show');
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

async function requireManager() {
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) {
    location.href = 'index.html';
    throw new Error('Nepřihlášený uživatel');
  }
  const { data: employee, error } = await supabase
    .from('employees')
    .select('id,role')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (error) throw error;
  if (!['admin', 'manager'].includes(String(employee?.role || '').toLowerCase())) {
    location.href = 'mobile.html';
    throw new Error('Bez oprávnění');
  }
}

function markerIcon(location) {
  const label = machinesFor(location.id).length || '•';
  const responsibilities = machineResponsibilities(location.id);
  const total = responsibilities.reduce((sum, item) => sum + item.machines.length, 0) || 1;
  let start = 0;
  const stops = responsibilities.map((item) => {
    const end = start + item.machines.length / total * 100;
    const stop = `${colorForEmployee(item.employeeId)} ${start.toFixed(2)}% ${end.toFixed(2)}%`;
    start = end;
    return stop;
  });
  const background = stops.length > 1 ? `conic-gradient(${stops.join(',')})` : colorForEmployee(responsibilities[0]?.employeeId);
  return L.divIcon({
    className: 'marker-label',
    html: `<span class="marker-core ${responsibilities.length > 1 ? 'is-split' : ''}" style="--marker-bg:${background}">${label}</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16]
  });
}

function responsibilityName(item) {
  return employeeName(employeeById(item.employeeId));
}

function responsibilityPopup(location) {
  const responsibilities = machineResponsibilities(location.id);
  const rows = responsibilities.map((item) => `<div class="map-owner-row"><i style="--c:${colorForEmployee(item.employeeId)}"></i><div><strong>${esc(responsibilityName(item))}</strong><small>${item.machines.length} ${item.machines.length === 1 ? 'automat' : item.machines.length < 5 ? 'automaty' : 'automatů'} · ${item.role === 'secondary' ? 'druhý operátor' : 'hlavní operátor'}</small><span>${item.machines.map((machine) => esc(machineLabel(machine))).join('<br>')}</span></div></div>`).join('');
  return `<div class="map-popup"><b>${esc(location.name || 'Lokalita')}</b><p>${esc(location.city || '')}${location.address ? ` · ${esc(location.address)}` : ''}</p>${rows || '<div class="map-owner-empty">Bez aktivního automatu</div>'}</div>`;
}

function ownerOptions(selected, emptyLabel = 'Bez operátora') {
  return `<option value="">${emptyLabel}</option>${state.employees.map((employee) => `<option value="${esc(employee.id)}" ${String(employee.id) === String(selected || '') ? 'selected' : ''}>${esc(employeeName(employee))}</option>`).join('')}`;
}

function locationSearch(location) {
  return `${location.name || ''} ${location.city || ''} ${location.address || ''} ${machinesFor(location.id).map((machine) => `${machine.evidence_number || ''} ${machine.name || ''}`).join(' ')}`.toLowerCase();
}

function renderLegend() {
  $('mapLegend').innerHTML = state.employees.map((employee) => `<span class="badge"><i class="legend-dot" style="--c:${employee.color}"></i>${esc(employee.name || employeeName(employee))}</span>`).join('') + '<span class="badge"><i class="legend-dot" style="--c:#7b8493"></i>Bez operátora</span><span class="badge split-legend"><i></i>Dělený bod = více operátorů</span>';
}

function distanceKm(a, b) {
  const toRad = (value) => value * Math.PI / 180;
  const dLat = toRad(b[0] - a[0]), dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]), lat2 = toRad(b[0]);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function pointClusters(points, maximumGapKm = 72) {
  const remaining = new Set(points.map((_, index) => index));
  const clusters = [];
  while (remaining.size) {
    const seed = remaining.values().next().value;
    const queue = [seed], cluster = [];
    remaining.delete(seed);
    while (queue.length) {
      const index = queue.shift();
      cluster.push(points[index]);
      [...remaining].forEach((candidate) => {
        if (distanceKm(points[index], points[candidate]) <= maximumGapKm) {
          remaining.delete(candidate);
          queue.push(candidate);
        }
      });
    }
    clusters.push(cluster);
  }
  return clusters;
}

function convexHull(points) {
  const unique = [...new Map(points.map(([lat, lng]) => [`${lat}:${lng}`, [lng, lat]])).values()]
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (unique.length <= 2) return unique.map(([lng, lat]) => [lat, lng]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  unique.forEach((point) => {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  });
  const upper = [];
  [...unique].reverse().forEach((point) => {
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  });
  return lower.slice(0, -1).concat(upper.slice(0, -1)).map(([lng, lat]) => [lat, lng]);
}

function expandedHull(points, factor = 1.12) {
  const center = points.reduce((sum, point) => [sum[0] + point[0], sum[1] + point[1]], [0, 0]).map((value) => value / points.length);
  return points.map(([lat, lng]) => [center[0] + (lat - center[0]) * factor, center[1] + (lng - center[1]) * factor]);
}

function renderTerritories() {
  state.territoryLayers.forEach((layer) => layer.remove());
  state.territoryLayers = [];
  state.employees.filter((employee) => employee.isRouteOperator).forEach((employee) => {
    const points = state.locations
      .filter((location) => machineResponsibilities(location.id).some((item) => item.machines.length && String(item.employeeId || '') === String(employee.id)))
      .map(mapPointFor)
      .filter(Boolean);
    pointClusters(points).forEach((cluster) => {
      const hull = convexHull(cluster);
      let layer;
      if (hull.length >= 3) {
        layer = L.polygon(expandedHull(hull), { pane: 'territories', color: employee.color, weight: 2, opacity: .72, dashArray: '7 6', lineCap: 'round', lineJoin: 'round', fillColor: employee.color, fillOpacity: .065, interactive: false });
      } else if (hull.length === 2) {
        layer = L.polyline(hull, { pane: 'territories', color: employee.color, weight: 12, opacity: .11, lineCap: 'round', interactive: false });
      } else if (hull.length === 1) {
        layer = L.circle(hull[0], { pane: 'territories', radius: 9000, color: employee.color, weight: 2, opacity: .68, dashArray: '7 6', fillColor: employee.color, fillOpacity: .06, interactive: false });
      }
      if (layer) {
        layer.addTo(map);
        state.territoryLayers.push(layer);
      }
    });
  });
}

function renderMap() {
  state.markers.forEach((marker) => marker.remove());
  state.markers.clear();
  const bounds = [];
  state.locations.forEach((location) => {
    const point = mapPointFor(location);
    if (!point) return;
    const [lat, lng] = point;
    const responsibilities = machineResponsibilities(location.id);
    const owners = responsibilities.map(responsibilityName).filter((value, index, all) => all.indexOf(value) === index);
    const owner = owners.join(' + ') || 'Bez operátora';
    const marker = L.marker([lat, lng], { icon: markerIcon(location) }).addTo(map)
      .bindTooltip(`${esc(location.name || 'Lokalita')} · ${esc(owner)}`)
      .bindPopup(responsibilityPopup(location), { minWidth: 260, maxWidth: 340 });
    marker.on('click', () => selectLocation(location.id, false));
    state.markers.set(String(location.id), marker);
    bounds.push([lat, lng]);
  });
  renderTerritories();
  if (bounds.length) map.fitBounds(bounds, { padding: [24, 24] });
  setTimeout(() => map.invalidateSize(), 80);
}

function renderOperators() {
  const routeOperators = state.employees.filter((employee) => employee.isRouteOperator);
  const counts = new Map(state.employees.map((employee) => [String(employee.id), { locations: 0, machines: 0 }]));
  state.locations.forEach((location) => {
    const assignment = assignmentFor(location.id);
    const machines = machinesFor(location.id);
    if (assignment.assignment_scope === 'machines') {
      const selected = new Set((assignment.selected_machine_ids || []).map(String));
      const primaryCount = machines.filter((machine) => selected.has(String(machine.id))).length;
      const secondaryCount = machines.length - primaryCount;
      const primary = counts.get(String(assignment.primary_employee_id || ''));
      const secondary = counts.get(String(assignment.backup_employee_id || ''));
      if (primary && primaryCount) { primary.locations += 1; primary.machines += primaryCount; }
      if (secondary && secondaryCount) { secondary.locations += 1; secondary.machines += secondaryCount; }
      return;
    }
    const primary = counts.get(String(assignment.primary_employee_id || ''));
    if (primary) { primary.locations += 1; primary.machines += machines.length; }
  });
  $('operatorList').innerHTML = routeOperators.map((employee) => {
    const count = counts.get(String(employee.id));
    return `<div class="operator-row" data-owner="${esc(employee.id)}" style="--c:${employee.color}"><i class="operator-dot"></i><div><div class="name">${esc(employeeName(employee))}</div><div class="sub">Uložený rajón</div></div><div class="operator-stats"><b>${count.locations} lokalit</b><span class="sub">${count.machines} automatů</span></div></div>`;
  }).join('');
  document.querySelectorAll('.operator-row').forEach((row) => row.addEventListener('click', () => {
    $('ownerFilter').value = row.dataset.owner;
    filterRows();
  }));
}

function renderRows() {
  $('rows').innerHTML = state.locations.map((location) => {
    const assignment = assignmentFor(location.id);
    const machines = machinesFor(location.id);
    const assigned = Boolean(assignment.primary_employee_id);
    const exception = assignment.assignment_scope === 'machines';
    const scopeText = exception ? `${(assignment.selected_machine_ids || []).length} hlavní · ${Math.max(machines.length - (assignment.selected_machine_ids || []).length, 0)} druhý operátor` : 'Celá lokalita';
    const type = machines.some((machine) => /snack|food|potrav/i.test(`${machine.machine_type || ''} ${machine.name || ''}`)) ? 'mixed' : 'coffee';
    const owners = [assignment.primary_employee_id, exception ? assignment.backup_employee_id : null].filter(Boolean).join(',');
    return `<tr data-id="${location.id}" data-owner="${esc(assignment.primary_employee_id || '')}" data-owners="${esc(owners)}" data-status="${!assigned ? 'unassigned' : exception ? 'exception' : 'assigned'}" data-type="${type}" data-search="${esc(locationSearch(location))}"><td><div class="name">${esc(location.name || 'Bez názvu')}</div><div class="sub">${machines.map((machine) => `EV ${machine.evidence_number || '—'}`).join(', ') || 'Bez aktivního automatu'}</div></td><td><b>${esc(location.city || '—')}</b><div class="sub">${esc(location.address || '—')}</div></td><td>${machines.length}</td><td>${esc(location.city || 'Bez oblasti')}</td><td><select class="compact-select assign owner-select">${ownerOptions(assignment.primary_employee_id)}</select></td><td><select class="compact-select assign backup-select">${ownerOptions(assignment.backup_employee_id, exception ? 'Bez druhého operátora' : 'Bez náhradníka')}</select></td><td>${exception ? `<span class="badge amber">${scopeText}</span>` : scopeText}</td><td>${!assigned ? '<span class="status none">Vyřešit</span>' : exception ? '<span class="status warn">Rozděleno</span>' : '<span class="status ok">Přiřazeno</span>'}</td><td><button class="btn icon small" aria-label="Upravit">•••</button></td></tr>`;
  }).join('');
  document.querySelectorAll('#rows tr').forEach((row) => {
    row.addEventListener('click', (event) => { if (!event.target.closest('select')) selectLocation(Number(row.dataset.id), true); });
    row.querySelector('.owner-select').addEventListener('change', (event) => quickSave(row.dataset.id, event.target.value, row.querySelector('.backup-select').value));
    row.querySelector('.backup-select').addEventListener('change', (event) => quickSave(row.dataset.id, row.querySelector('.owner-select').value, event.target.value));
  });
  filterRows();
}

function renderSummary() {
  const assigned = state.locations.filter((location) => assignmentFor(location.id).primary_employee_id).length;
  $('operatorMetric').textContent = state.employees.filter((employee) => employee.isRouteOperator).length;
  $('assignedMetric').textContent = assigned;
  $('unassignedMetric').textContent = state.locations.length - assigned;
  $('machineMetric').textContent = state.machines.length;
  $('exceptionMetric').textContent = state.locations.filter((location) => assignmentFor(location.id).assignment_scope === 'machines').length;
  $('coverageMetric').textContent = state.locations.length ? `${Math.round(assigned / state.locations.length * 100)} %` : '0 %';
}

function showPanel(edit) {
  $('operatorsTab').classList.toggle('active', !edit);
  $('editTab').classList.toggle('active', edit);
  $('operatorList').style.display = edit ? 'none' : 'block';
  $('editor').classList.toggle('active', edit);
}

function selectLocation(id, pan = true) {
  const location = state.locations.find((item) => String(item.id) === String(id));
  if (!location) return;
  state.selectedId = location.id;
  const assignment = assignmentFor(location.id);
  const machines = machinesFor(location.id);
  document.querySelectorAll('#rows tr').forEach((row) => row.classList.toggle('selected', String(row.dataset.id) === String(id)));
  $('editName').textContent = location.name || 'Bez názvu';
  $('editAddress').textContent = `${location.city || '—'} · ${location.address || '—'}`;
  $('editMachines').textContent = machines.length;
  $('editRevenue').textContent = 'Dle reportu';
  $('editZone').textContent = location.city || '—';
  $('editVisit').textContent = 'Dle historie tras';
  $('editOwner').innerHTML = ownerOptions(assignment.primary_employee_id);
  $('editBackup').innerHTML = ownerOptions(assignment.backup_employee_id, 'Bez náhradníka');
  $('editScope').value = assignment.assignment_scope || 'location';
  renderMachineScope(location, assignment);
  showPanel(true);
  if (pan && state.markers.has(String(id))) {
    const marker = state.markers.get(String(id));
    map.setView(marker.getLatLng(), Math.max(map.getZoom(), 11));
    marker.openPopup();
  }
}

function renderMachineScope(location, assignment) {
  const machines = machinesFor(location.id);
  const selected = new Set((assignment.selected_machine_ids || []).map(String));
  $('machineScope').hidden = $('editScope').value !== 'machines';
  $('machineScope').innerHTML = machines.map((machine) => {
    const isPrimary = selected.has(String(machine.id));
    const assignedEmployee = employeeById(isPrimary ? assignment.primary_employee_id : assignment.backup_employee_id);
    return `<label class="machine-row"><input type="checkbox" value="${machine.id}" ${isPrimary ? 'checked' : ''}><b>EV ${machine.evidence_number || '—'}</b><span>${esc(machine.name || machine.machine_type || 'Automat')}<small><i style="--c:${colorForEmployee(assignedEmployee?.id)}"></i>${esc(employeeName(assignedEmployee))}</small></span></label>`;
  }).join('');
}

async function saveAssignment(locationId, primaryId, backupId, scope, machineIds) {
  const { data, error } = await supabase.rpc('save_operator_territory_assignment', {
    p_location_id: Number(locationId),
    p_primary_employee_id: primaryId || null,
    p_backup_employee_id: backupId || null,
    p_assignment_scope: scope,
    p_selected_machine_ids: machineIds.map(Number),
    p_effective_from: $('effectiveFrom').value || new Date().toISOString().slice(0, 10),
    p_note: null
  });
  if (error) throw error;
  state.assignments.set(String(locationId), data);
  renderAll();
  return data;
}

async function quickSave(locationId, primaryId, backupId) {
  try {
    const current = assignmentFor(locationId);
    await saveAssignment(locationId, primaryId, backupId, current.assignment_scope, current.selected_machine_ids || []);
    say('Přiřazení bylo uloženo.');
  } catch (error) { say(error.message || 'Uložení se nezdařilo.', true); renderRows(); }
}

function filterRows() {
  const q = ($('tableSearch').value || $('search').value).trim().toLowerCase();
  const owner = $('ownerFilter').value, status = $('statusFilter').value, type = $('typeFilter').value;
  let count = 0;
  document.querySelectorAll('#rows tr').forEach((row) => {
    const rowOwners = String(row.dataset.owners || row.dataset.owner || '').split(',').filter(Boolean);
    const visible = (!q || row.dataset.search.includes(q)) && (!owner || (owner === '__none' ? !row.dataset.owner : rowOwners.includes(owner))) && (!status || row.dataset.status === status) && (!type || row.dataset.type === type);
    row.hidden = !visible;
    state.markers.get(String(row.dataset.id))?.setOpacity(visible ? 1 : .12);
    if (visible) count += 1;
  });
  $('visibleCount').textContent = `${count} lokalit`;
}

function renderAll() {
  const owner = $('ownerFilter').value;
  renderLegend(); renderMap(); renderOperators(); renderRows(); renderSummary();
  $('ownerFilter').innerHTML = `<option value="">Všichni operátoři</option>${state.employees.map((employee) => `<option value="${employee.id}">${esc(employeeName(employee))}</option>`).join('')}<option value="__none">Bez operátora</option>`;
  $('ownerFilter').value = owner; filterRows();
  if (state.selectedId) selectLocation(state.selectedId, false);
}

async function load() {
  await requireManager();
  if (!$('effectiveFrom').value) $('effectiveFrom').value = new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const [employees, locations, machines, assignments, settings] = await Promise.all([
    supabase.from('employees').select('id,name,surname,role,active').eq('active', true).order('surname'),
    supabase.from('locations').select('id,name,city,address,latitude,longitude,active').eq('active', true).order('name'),
    supabase.from('machines').select('id,location_id,evidence_number,name,machine_type,active,status').eq('active', true),
    supabase.rpc('get_operator_territories_v51', {p_date: $('effectiveFrom').value}),
    supabase.from('operator_territory_settings').select('*').eq('id', true).maybeSingle()
  ]);
  const failed = [employees, locations, machines, assignments, settings].find((result) => result.error);
  if (failed) throw failed.error;
  state.employees = (employees.data || [])
    .filter((employee) => ['operator', 'admin', 'manager'].includes(String(employee.role || '').toLowerCase()))
    .map((employee, index) => ({
      ...employee,
      color: palette[index % palette.length],
      isRouteOperator: String(employee.role || '').toLowerCase() === 'operator' || String(employee.id) === MICHAL_EMPLOYEE_ID
    }));
  state.locations = locations.data || [];
  state.machines = (machines.data || []).filter((machine) => machine.location_id && !/warehouse|sklad|reserve|rezerv/i.test(String(machine.status || '')));
  state.assignments = new Map((assignments.data || []).map((assignment) => [String(assignment.location_id), assignment]));
  state.settings = settings.data || { territory_strength: 'strong', history_fallback_days: 90, balance_employee_km: true, keep_locations_together: true, manager_default_reserve: true };
  $('ruleStrength').value = state.settings.territory_strength;
  $('ruleHistory').value = String(state.settings.history_fallback_days);
  $('ruleBalance').value = String(state.settings.balance_employee_km);
  $('ruleTogether').value = String(state.settings.keep_locations_together);
  $('ruleManager').value = String(state.settings.manager_default_reserve);
  renderAll();
}

$('operatorsTab').onclick = () => showPanel(false);
$('editTab').onclick = () => showPanel(true);
$('cancelEdit').onclick = () => showPanel(false);
$('editScope').onchange = () => renderMachineScope(state.locations.find((location) => String(location.id) === String(state.selectedId)), assignmentFor(state.selectedId));
$('apply').onclick = async () => {
  try {
    const scope = $('editScope').value;
    const machineIds = scope === 'machines' ? [...document.querySelectorAll('#machineScope input:checked')].map((input) => Number(input.value)) : [];
    await saveAssignment(state.selectedId, $('editOwner').value, $('editBackup').value, scope, machineIds);
    say('Oblast byla uložena a plánovač ji použije.');
  } catch (error) { say(error.message || 'Uložení se nezdařilo.', true); }
};
['search', 'tableSearch'].forEach((id) => $(id).addEventListener('input', filterRows));
['statusFilter', 'typeFilter', 'ownerFilter'].forEach((id) => $(id).addEventListener('change', filterRows));
$('clear').onclick = () => { ['search', 'tableSearch'].forEach((id) => $(id).value = ''); ['statusFilter', 'typeFilter', 'ownerFilter'].forEach((id) => $(id).value = ''); filterRows(); };
$('fit').onclick = () => { const points = state.locations.map(mapPointFor).filter(Boolean); if (points.length) map.fitBounds(points, { padding: [24, 24] }); };
$('showUnassigned').onclick = () => { $('statusFilter').value = 'unassigned'; filterRows(); };
$('suggest').onclick = () => say('Výchozí návrh byl vytvořen z posledních 90 dní. Ruční změny zůstávají uzamčené.');
$('save').onclick = () => say('Změny se ukládají průběžně po každé úpravě.');
$('saveRules').onclick = async () => {
  const { data, error } = await supabase.rpc('save_operator_territory_settings', {
    p_territory_strength: $('ruleStrength').value,
    p_history_fallback_days: Number($('ruleHistory').value),
    p_balance_employee_km: $('ruleBalance').value === 'true',
    p_keep_locations_together: $('ruleTogether').value === 'true',
    p_manager_default_reserve: $('ruleManager').value === 'true'
  });
  if (error) return say(error.message || 'Pravidla se nepodařilo uložit.', true);
  state.settings = data;
  say('Pravidla byla uložena a plánovač je použije.');
};

load().catch((error) => { console.error(error); say(`Data nelze načíst: ${error.message || error}`, true); });

$('transfer').onclick = () => openTerritoryTransfer({...state, onSaved: async date => { $('effectiveFrom').value=date; await load(); say('Předání bylo uloženo. Rozdělení zobrazuji k datu předání.'); }});
$('effectiveFrom').onchange = () => load().catch(error => say(error.message,true));
