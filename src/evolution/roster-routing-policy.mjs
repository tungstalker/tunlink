// src/evolution/roster-routing-policy.mjs
// Pure routing-policy helpers for the evolution swarm. No external deps.

export function normalizeRoster(roster) {
  if (!Array.isArray(roster)) return [];
  return roster
    .filter((w) => w && typeof w === 'object' && w.id !== undefined && w.id !== null && String(w.id).trim().length > 0)
    .map((w) => ({
      id: String(w.id),
      skills: Array.isArray(w.skills) ? w.skills.map(String) : [],
      capacity: Number.isFinite(w.capacity) ? w.capacity : 0,
    }));
}

export function selectWorker(roster, requiredSkill, currentLoad = {}) {
  if (!Array.isArray(roster)) return null;
  if (typeof requiredSkill !== 'string' || requiredSkill.trim().length === 0) return null;
  const normalized = normalizeRoster(roster);
  const candidates = normalized.filter(
    (w) => w.skills.includes(requiredSkill) && Number.isFinite(w.capacity) && w.capacity > 0
  );
    if (candidates.length === 0) return null;
    const safeLoad = (currentLoad && typeof currentLoad === 'object' && !Array.isArray(currentLoad)) ? currentLoad : {};
    candidates.sort((a, b) => {
    const loadA = safeLoad[a.id] ?? 0;
    const loadB = safeLoad[b.id] ?? 0;
    if (loadA !== loadB) return loadA - loadB;
    return a.id.localeCompare(b.id);
  });
  return candidates[0].id;
}

export function summarizeRoster(roster) {
  const normalized = normalizeRoster(roster);
  const skillSet = new Set();
  let totalCapacity = 0;
  for (const w of normalized) {
    totalCapacity += w.capacity;
    for (const s of w.skills) skillSet.add(s);
  }
  return {
    workerCount: normalized.length,
    totalCapacity,
    uniqueSkills: [...skillSet].sort(),
  };
}
