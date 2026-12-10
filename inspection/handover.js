import { clocks, holders, indexed, reaches, verdicts } from './network.js';
import { member } from '../repair/rules.js';

// 责任区正式交接：交接单是追加式事实，设施的静态村别是换届前的基础归属，
// 实际管护归属按“已确认交接单的实际接手日”做时间叠加。
const CYCLE_DAYS = clocks.monthly.interval; // 30 日一个月排周期
const MAX_DAY = 730;

export function villageActor(village) {
  const found = Object.entries(holders).find(([, user]) => user.village === village);
  return found ? found[0] : null;
}

export function handoversForReach(state, reachId) {
  return Object.values(state.handovers ?? {})
    .filter(ho => Array.isArray(ho.scope) && ho.scope.includes(reachId))
    .sort((a, b) => a.opened - b.opened || a.id.localeCompare(b.id));
}

// 待确认单看拟接手日，已确认单只认实际接手日。
export function boundaryDay(ho) {
  return ho.status === 'confirmed' ? ho.confirmedDay : ho.plannedDay;
}

export function ownerAt(state, reachId, day) {
  const reach = indexed[reachId];
  const base = { village: reach.village, actor: villageActor(reach.village),
    handover: null, effectiveDay: null };
  const switched = handoversForReach(state, reachId)
    .filter(ho => ho.status === 'confirmed'
      && Number.isInteger(ho.confirmedDay) && ho.confirmedDay <= day)
    .sort((a, b) => b.confirmedDay - a.confirmedDay || b.id.localeCompare(a.id))[0];
  if (!switched) return base;
  return { village: switched.toVillage, actor: switched.to,
    handover: switched.id, effectiveDay: switched.confirmedDay };
}

export function caseNextAction(work) {
  if (work.phase === 'closed') return '已恢复，案卷关闭';
  if (work.phase === 'new') return '待镇岗派工';
  if (work.phase === 'assigned') {
    return work.caretaker ? '原维修岗 ' + work.caretaker + ' 待提交实修' : '待派维修岗';
  }
  if (work.phase === 'test') return '实修已完成 · 待镇岗独立复验（不可重复提交）';
  return verdicts[work.phase] ?? work.phase;
}

function dayCoverage(events, actor, reachId, from, to) {
  const days = new Set();
  const records = [];
  if (from > to) return { visited: 0, records };
  for (const event of events) {
    if (event.action !== 'observe' || event.level !== 'daily'
      || event.reach !== reachId || event.actor !== actor) continue;
    if (event.day < from || event.day > to) continue;
    days.add(event.day);
    records.push({ seq: event.seq, day: event.day, outcome: event.outcome,
      evidence: event.evidence ?? null });
  }
  records.sort((a, b) => a.seq - b.seq);
  return { visited: days.size, records };
}

// 把横跨实际接手时点的 30 日周期切成旧岗段与新岗段，分别统计到期天、已巡天、缺口与原据。
export function cycleSplit(state, reachId, ho, through = state.day) {
  const boundary = boundaryDay(ho);
  const month = Math.floor(boundary / CYCLE_DAYS);
  const from = month * CYCLE_DAYS;
  const until = Math.min(MAX_DAY, from + CYCLE_DAYS - 1);
  const view = Math.max(from, Math.min(through, until));
  const oldFrom = from;
  const oldTo = Math.min(boundary - 1, view);
  const newFrom = boundary;
  const newTo = Math.min(until, view);
  const oldDays = oldTo >= oldFrom ? oldTo - oldFrom + 1 : 0;
  const newDays = newTo >= newFrom ? newTo - newFrom + 1 : 0;
  const old = dayCoverage(state.events, ho.from, reachId, oldFrom, oldTo);
  const next = dayCoverage(state.events, ho.to, reachId, newFrom, newTo);
  return {
    reach: reachId, name: indexed[reachId].name, month, from, until, boundary, through: view,
    old: { actor: ho.from, village: ho.fromVillage, days: oldDays, visited: old.visited,
      missing: Math.max(0, oldDays - old.visited), records: old.records },
    next: { actor: ho.to, village: ho.toVillage, days: newDays, visited: next.visited,
      missing: Math.max(0, newDays - next.visited), gap: next.visited < newDays, records: next.records },
  };
}

export function ownershipTrace(state, reachId, freezeDay) {
  const reach = member(indexed, reachId, '设施');
  const atFreeze = ownerAt(state, reach.id, freezeDay);
  const actorName = holders[atFreeze.actor]?.name ?? null;
  const trace = handoversForReach(state, reach.id).map(ho => ({
    id: ho.id, status: ho.status, from: ho.from, fromVillage: ho.fromVillage, fromName: ho.fromName,
    to: ho.to, toVillage: ho.toVillage, toName: ho.toName,
    opened: ho.opened, plannedDay: ho.plannedDay, confirmedDay: ho.confirmedDay,
    boundary: boundaryDay(ho),
  }));
  return { reach: reach.id, name: reach.name, baselineVillage: reach.village,
    frozenDay: freezeDay, atFreeze: { ...atFreeze, name: actorName }, trace };
}

export function handoverRules(ho) {
  if (ho.status === 'confirmed') {
    return [
      '自第 ' + ho.confirmedDay + ' 日实际接手时点起，交接范围的村级巡查与登记责任归 '
        + ho.toVillage + '（' + ho.to + ' ' + ho.toName + '），新巡查安排按此时点生效。',
      '交接前 ' + ho.fromVillage + '（' + ho.from + ' ' + ho.fromName + '）的观察、旧派工、实修与复验记录原样保留，继续可查。',
      '已完成的实修不能重复提交；在办案卷仍由镇管护岗独立复验，原派工关系与证据版本不变。',
    ];
  }
  return [
    '待确认期间责任归属不变：' + ho.fromVillage + '（' + ho.from + ' ' + ho.fromName + '）仍负责交接范围的日巡登记、异常首报和已派工实修。',
    ho.toVillage + '（' + ho.to + ' ' + ho.toName + '）可查看交接范围、旧派工、案卷与旧抽查册；新巡查登记自确认时填写的实际接手日起开放。',
    '镇管护岗的派工与独立复验、市抽查岗的冻结抽查与席位核查在交接期间照常办理，不受待确认影响。',
  ];
}

export function handoverBrief(state, ho, actor = null, day = state.day) {
  return {
    id: ho.id, status: ho.status, note: ho.note,
    scope: ho.scope.map(id => ({ reach: id, name: indexed[id].name })),
    from: { actor: ho.from, village: ho.fromVillage, name: ho.fromName },
    to: { actor: ho.to, village: ho.toVillage, name: ho.toName },
    opened: ho.opened, plannedDay: ho.plannedDay, confirmedDay: ho.confirmedDay,
    boundary: boundaryDay(ho),
    role: actor === ho.to ? 'incoming' : actor === ho.from ? 'outgoing' : 'observer',
    splits: ho.scope.map(id => cycleSplit(state, id, ho, day)),
  };
}

// 手机冷开载荷要小：扁平字段 + 分段计数，不带姓名、说明与原据明细。
export function phoneHandoverBriefs(state, actor, day) {
  return Object.values(state.handovers ?? {})
    .filter(ho => ho.from === actor || ho.to === actor)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(ho => ({
      id: ho.id, status: ho.status,
      role: actor === ho.to ? 'incoming' : 'outgoing',
      from: ho.from, fromVillage: ho.fromVillage,
      to: ho.to, toVillage: ho.toVillage,
      opened: ho.opened, plannedDay: ho.plannedDay, confirmedDay: ho.confirmedDay,
      boundary: boundaryDay(ho),
      scope: ho.scope.map(id => ({ reach: id, name: indexed[id].name })),
      splits: ho.scope.map(id => {
        const s = cycleSplit(state, id, ho, day);
        return { boundary: s.boundary, from: s.from, until: s.until,
          old: { days: s.old.days, visited: s.old.visited, missing: s.old.missing },
          next: { days: s.next.days, visited: s.next.visited, missing: s.next.missing, gap: s.next.gap } };
      }),
    }));
}

export function handoverCatalog(state) {
  return {
    revision: state.revision, day: state.day,
    posts: Object.entries(holders).filter(([, user]) => user.village)
      .map(([id, user]) => ({ id, ...user })),
    reaches: reaches.map(row => ({ id: row.id, name: row.name, village: row.village, kind: row.kind })),
    handovers: Object.values(state.handovers ?? {}).sort((a, b) => a.id.localeCompare(b.id))
      .map(ho => handoverBrief(state, ho, null, state.day)),
  };
}

export function handoverDetail(state, id, day = state.day) {
  const ho = member(state.handovers ?? {}, id, '交接单');
  const scopeDetail = ho.scope.map(reachId => {
    const reach = member(indexed, reachId, '设施');
    const current = ownerAt(state, reach.id, day);
    const split = cycleSplit(state, reach.id, ho, day);
    const cases = Object.values(state.cases).filter(work => work.reach === reach.id)
      .map(work => ({
        id: work.id, phase: work.phase, label: verdicts[work.phase], issue: work.issue,
        opened: work.opened, deadline: work.deadline, caretaker: work.caretaker,
        caretakerName: holders[work.caretaker]?.name ?? null,
        attempts: work.attempts.length,
        lastAttempt: work.attempts.at(-1) ? {
          day: work.attempts.at(-1).day, actor: work.attempts.at(-1).actor,
          inspect: work.attempts.at(-1).inspect ? {
            pass: work.attempts.at(-1).inspect.pass, day: work.attempts.at(-1).inspect.day,
          } : null,
        } : null,
        next: caseNextAction(work),
      }));
    const books = Object.values(state.samples)
      .filter(book => book.sample.some(spot => spot.reach === reach.id))
      .map(book => {
        const spot = book.sample.find(row => row.reach === reach.id);
        return { id: book.id, day: book.day, revision: book.revision,
          frozenVillage: spot.village, frozenActor: spot.heldBy ?? null,
          coverage: spot.coverage, reason: spot.reason };
      });
    return { reach: reach.id, name: reach.name, kind: reach.kind,
      baselineVillage: reach.village, current, split, cases, books };
  });
  return { ...ho, revision: state.revision, day, scopeDetail, rules: handoverRules(ho) };
}
