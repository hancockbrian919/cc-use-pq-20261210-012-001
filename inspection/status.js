import { chain, clocks, issues, reaches } from './network.js';
import { ownerAt } from './handover.js';

export function restrictions(state, id) {
  const ids = new Set([id, ...chain(id)]);
  return Object.values(state.cases)
    .filter(work => ids.has(work.reach) && work.phase !== 'closed' && issues[work.issue].interrupts)
    .map(work => ({ id: work.id, reach: work.reach, phase: work.phase }));
}

export function keyFor(reach, level) {
  return level + ':' + reach;
}

export function cadence(state, reach, level, day) {
  const record = state.observations[keyFor(reach.id, level)];
  const span = clocks[level].interval;
  const period = Math.floor(day / span);
  const inPeriod = record && Math.floor(record.day / span) === period;
  if (!inPeriod) return { state: 'due', period, since: period * span, current: null };
  if (record.finding === 'restricted') {
    return { state: 'restricted', period, since: period * span, current: record };
  }
  return { state: record.finding === 'clear' ? 'clear' : 'flagged', period, since: period * span, current: record };
}

export function overview(state, village, level, day) {
  return reaches.filter(reach => !village || reach.village === village).map(reach => ({
    ...reach, ...cadence(state, reach, level, day), blockers: restrictions(state, reach.id),
  }));
}

// 村级岗位在某演练日的实际管护范围：交接确认后按实际接手日叠加，未交接时与基础村别一致。
export function overviewForActor(state, actor, level, day) {
  return reaches
    .filter(reach => ownerAt(state, reach.id, day).actor === actor)
    .map(reach => ({ ...reach, ...cadence(state, reach, level, day),
      blockers: restrictions(state, reach.id), owner: ownerAt(state, reach.id, day) }));
}

export function breakdown(rows) {
  return rows.reduce((totals, row) => {
    totals[row.state]++;
    if (row.blockers.length) totals.interrupted++;
    return totals;
  }, { due: 0, restricted: 0, flagged: 0, clear: 0, interrupted: 0 });
}
