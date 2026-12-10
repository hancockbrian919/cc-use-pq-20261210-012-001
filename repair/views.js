import { chain, clocks, holders, indexed, issues, verdicts } from '../inspection/network.js';
import { agenda } from '../inspection/agenda.js';
import { quarter } from '../inspection/quarter.js';
import { breakdown, overview, overviewForActor, restrictions } from '../inspection/status.js';
import { caseNextAction, handoverCatalog, ownershipTrace, ownerAt, phoneHandoverBriefs } from '../inspection/handover.js';
import { count, member, need } from './rules.js';

function caseCard(state, work, day) {
  const owner = ownerAt(state, work.reach, day);
  return { ...work, name: indexed[work.reach].name,
    originVillage: indexed[work.reach].village, village: owner.village,
    ownerActor: owner.actor, handover: owner.handover,
    caretakerName: holders[work.caretaker]?.name ?? null,
    issueLabel: issues[work.issue].label, checklist: issues[work.issue].needs, status: verdicts[work.phase],
    late: work.phase !== 'closed' && work.deadline !== null && day > work.deadline };
}

export function patrol(state, actor, day = state.day) {
  const { village, name } = member(holders, actor, '巡查人');
  need(village, 'scope', '请选择村级巡查人', 403);
  count(day, '查看日期', state.day, 730);
  const rows = overviewForActor(state, actor, 'daily', day);
  const needsWork = Object.values(state.cases).filter(work =>
    ownerAt(state, work.reach, day).actor === actor || work.caretaker === actor);
  return {
    revision: state.revision, day, village, name, actor, level: clocks.daily.name,
    rows: rows.map(row => ({ reach: row.id, name: row.name, kind: row.kind, state: row.state,
      handover: row.owner.handover,
      current: row.current && { day: row.current.day, finding: row.current.finding, reading: row.current.reading },
      blockers: row.blockers.map(b => indexed[b.reach].name) })),
    totals: breakdown(rows), agenda:agenda(state,actor,day),
    work: needsWork.map(work => ({ id: work.id, phase: work.phase, label: verdicts[work.phase],
      name: indexed[work.reach].name, scope: work.caretaker === actor && work.phase === 'assigned',
      caretaker: work.caretaker, next: caseNextAction(work), checklist: issues[work.issue].needs })),
    handovers: phoneHandoverBriefs(state, actor, day),
  };
}

export function town(state, day = state.day) {
  count(day, '查看日期', state.day, 730);
  const coverage = overview(state, null, 'monthly', day);
  const cases = Object.values(state.cases).map(work => caseCard(state, work, day));
  const catalog = handoverCatalog(state);
  return {
    revision: state.revision, day, coverage, totals: breakdown(coverage), cases,
    roster: Object.entries(holders).filter(([,user]) => user.village)
      .map(([id, user]) => ({ id, ...user })),
    handovers: catalog.handovers.map(ho => ({ id: ho.id, status: ho.status,
      fromVillage: ho.from.village, toVillage: ho.to.village, scope: ho.scope.map(row => row.reach),
      plannedDay: ho.plannedDay, confirmedDay: ho.confirmedDay })),
  };
}

export function caseDetails(state, id) {
  const item = caseCard(state, member(state.cases, id, '案卷'), state.day);
  const live = restrictions(state, item.reach).filter(b => b.id !== id);
  const affected = overview(state, null, 'daily', state.day).filter(row =>
    row.id === item.reach || (issues[item.issue].interrupts && chain(row.id).includes(item.reach)));
  return { revision: state.revision, day: state.day, item, live, affected,
    events: state.events.filter(e => e.case === id) };
}

export function manifest(state, id, detailed = false) {
  const book = member(state.samples, id, '抽查册');
  if (!detailed) return { ...book, review:quarter(state,book) };
  const details = book.sample.map(spot => {
    const observation = spot.observed && state.events.find(event => event.seq === spot.observed);
    const blocked = spot.basis.map(id => state.events.find(event => event.case === id && event.action === 'observe'));
    return { ...spot, observation, blocked, ownership: ownershipTrace(state, spot.reach, book.day) };
  });
  return { ...book, details, review:quarter(state,book) };
}

export function catalogs(state) {
  return Object.values(state.samples).reverse().map(({ id, day, depth, revision, checksum, sample, population }) =>
    ({ id, day, depth, revision, checksum, count: sample.length, population: population.length }));
}

export function events(state, options) {
  const version = count(options.version ?? state.revision, '证据版本', 0, state.revision);
  const cursor = count(options.after ?? 0, '起始记录', 0, version);
  const take = count(options.take ?? 16, '每页条数', 1, 60);
  const id = options.reach ? member(indexed, options.reach, '设施').id : null;
  const records = state.events.filter(row => row.seq > cursor && row.seq <= version && (!id || row.reach === id));
  const page = records.slice(0, take);
  return { version, reach: id, page, next: records.length > take ? page.at(-1).seq : null };
}

function cell(value) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"','""') + '"';
}

export function download(state, id) {
  const book = manifest(state, id, true);
  const rows = [
    ['册号',book.id,'冻结版本',book.revision,'母体',book.population.join(' '),'摘要',book.checksum],
    ['设施','村','抽查原因','月排状态','原观察版本','受限案卷','现场依据'],
    ...book.details.map(spot => [spot.name,spot.village,spot.reason,spot.coverage,spot.observed,
      spot.basis.join(' '),spot.observation?.evidence ?? '']),
  ];
  return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function fieldHistory(state,options) {
  const actor = options.actor;
  const { village } = member(holders,actor,'巡查岗');
  const reach = member(indexed,options.reach,'设施');
  need(village,'scope','仅村级巡查岗可读取设施原据',403);
  const version = count(options.version ?? state.revision,'证据版本',0,state.revision);
  const pinnedEvent = state.events.find(row => row.seq === version);
  const pinnedDay = version === 0 ? 0 : (pinnedEvent?.day ?? state.day);
  const heldAtPin = ownerAt(state, reach.id, pinnedDay).actor === actor;
  const partyToHandover = Object.values(state.handovers ?? {})
    .some(ho => ho.scope.includes(reach.id) && (ho.from === actor || ho.to === actor));
  need(heldAtPin || partyToHandover,'scope','仅能读取本岗管护或交接范围内的设施原据',403);
  const page = state.events.filter(row => row.seq <= version && row.actor === actor
    && row.reach === reach.id && row.action === 'observe').slice(-8).reverse();
  return { version,reach:reach.id,page };
}
