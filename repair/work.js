import { clocks, holders, indexed, issues, journalLabels, reaches } from '../inspection/network.js';
import { keyFor, restrictions } from '../inspection/status.js';
import { closeBook, decision } from '../inspection/quarter.js';
import { draw } from '../inspection/audit.js';
import { ownerAt } from '../inspection/handover.js';
import { count, member, memo, need, requireVersion } from './rules.js';

export function blank() {
  return { revision: 0, day: 0, nextCase: 1, nextSample: 1, nextHandover: 1,
    observations: {}, cases: {}, samples: {}, inspections: {}, handovers: {}, events: [] };
}
function authorization(actor, expected) {
  need(actor === expected, 'scope', '该岗位不能办理此动作', 403);
}
function phase(work, expected) {
  need(work.phase === expected, 'phase', '案卷状态已改变，请回读', 409, { phase: work.phase });
}
function evidence(raw) {
  return memo(raw.evidence, '现场依据');
}

function observe(state, raw) {
  const reach = member(indexed, raw.reach, '设施');
  member(clocks, raw.level, '巡查周期');
  if (raw.level === 'daily') {
    // 交接确认前仍归旧岗；确认后只认实际接手日之后的新岗。
    need(ownerAt(state, reach.id, raw.day).actor === raw.actor, 'scope',
      '该设施在该日不由本岗管护，责任交接按实际接手时点生效', 403,
      { owner: ownerAt(state, reach.id, raw.day) });
  } else authorization(raw.actor, 'T1');
  const pressure = count(raw.reading, '水位（厘米）', 0, 300);
  const found = raw.finding;
  const entry = { reach: reach.id, level: raw.level, actor: raw.actor, day: raw.day,
    seq: state.revision + 1, evidence: evidence(raw), reading: pressure, finding: found, case: null };
  const scope = keyFor(reach.id, raw.level);
  const prior = state.observations[scope];
  const block = restrictions(state, reach.id);
  need(!prior || prior.day <= raw.day, 'date', '不能覆盖较新的现场观察', 409);
  if (found === 'clear') {
    need(block.length === 0 && pressure >= 10, 'water', '设施供水受限，不能登记正常', 409, { blockers: block });
  } else if (found === 'restricted') {
    need(block.length > 0, 'cause', '没有影响当前设施的在办故障', 409);
  } else {
    member(issues, found, '现象');
    const open = Object.values(state.cases).find(work => work.reach === reach.id && work.phase !== 'closed');
    if (open) {
      need(open.issue === found, 'case', '同处已有在办的另一现象，请先核实', 409, { id: open.id });
      entry.case = open.id;
    } else {
      const id = 'C' + String(state.nextCase++).padStart(4,'0');
      state.cases[id] = {
        id, reach: reach.id, issue: found, phase: 'new', opened: raw.day,
        openedBy: raw.actor, firstEvidence: entry.evidence, caretaker: null, deadline: null,
        attempts: [], verified: null,
      };
      entry.case = id;
    }
  }
  state.observations[scope] = entry;
  return { reach: reach.id, level:raw.level, case: entry.case, measure: pressure, evidence: entry.evidence, outcome: found };
}

function assign(state, raw) {
  authorization(raw.actor, 'T1');
  const work = member(state.cases, raw.id, '案卷');
  phase(work, 'new');
  const keeper = member(holders, raw.person, '维修岗');
  const owner = ownerAt(state, work.reach, raw.day);
  need(keeper.village === owner.village, 'scope', '请选择该设施当前管护村的维修岗', 403,
    { ownerVillage: owner.village, handover: owner.handover });
  work.caretaker = raw.person;
  work.deadline = count(raw.deadline, '计划完修日', raw.day, raw.day + 30);
  work.phase = 'assigned';
  return { case: work.id, reach: work.reach, deadline: work.deadline, owner: work.caretaker };
}

function repair(state, raw) {
  const work = member(state.cases, raw.id, '案卷');
  phase(work, 'assigned');
  authorization(raw.actor, work.caretaker);
  const attempt = { day: raw.day, actor: raw.actor, evidence: evidence(raw),
    reading: count(raw.reading, '实修读数', 0, 300), inspect: null };
  work.attempts.push(attempt);
  work.phase = 'test';
  return { case: work.id, reach: work.reach, attempt: work.attempts.length, evidence: attempt.evidence };
}

function verify(state, raw) {
  authorization(raw.actor, 'T1');
  const work = member(state.cases, raw.id, '案卷');
  phase(work, 'test');
  const attempt = work.attempts.at(-1);
  const reading = count(raw.reading, '复验水位', 0, 300);
  const obstruction = restrictions(state, work.reach).filter(row => row.id !== work.id);
  if (raw.pass === true) {
    need(reading >= 10, 'water', '复验水位不足，不能恢复', 409);
    need(!obstruction.length, 'upstream', '上游仍有受限案卷', 409, { blockers: obstruction });
  } else need(raw.pass === false, 'result', '应选择是否通过复验');
  attempt.inspect = { actor: raw.actor, day: raw.day, reading, evidence: evidence(raw), pass: raw.pass };
  work.phase = raw.pass ? 'closed' : 'assigned';
  if (raw.pass) work.verified = raw.day;
  return { case: work.id, reach: work.reach, phase: work.phase, evidence: attempt.inspect.evidence, reading };
}

function sample(state, raw) {
  authorization(raw.actor, 'C1');
  const manifest = draw(state, raw);
  state.samples[manifest.id] = manifest;
  state.nextSample++;
  return { sample: manifest.id, checksum: manifest.checksum, spots: manifest.sample.length };
}

function handoverScope(raw) {
  const scope = raw.scope ?? raw.reaches ?? raw.reach ?? [];
  const list = Array.isArray(scope) ? scope : [scope];
  return [...new Set(list.filter(id => typeof id === 'string' && id))];
}

// 镇岗发起责任区正式交接：指定范围、交岗/接岗与拟接手日，生成待确认交接单。
function createHandover(state, raw) {
  authorization(raw.actor, 'T1');
  const fromId = raw.from ?? raw.fromActor ?? raw.old;
  const toId = raw.to ?? raw.toActor ?? raw.new;
  const fromUser = member(holders, fromId, '交岗');
  const toUser = member(holders, toId, '接岗');
  need(fromUser.village && toUser.village, 'scope', '交接双方都必须是村级管护岗位', 403);
  need(fromId !== toId, 'scope', '交岗与接岗不能是同一岗位', 422);
  need(toUser.village !== fromUser.village, 'scope', '责任区交接应划给另一个村的管护岗', 422);
  const scope = handoverScope(raw);
  need(scope.length >= 1 && scope.length <= reaches.length, 'scope-list', '请选择至少一处交接设施');
  const targets = scope.map(id => member(indexed, id, '设施'));
  const plannedDay = count(raw.plannedDay ?? raw.effectiveDay ?? raw.planDay, '拟接手日', raw.day, 730);
  for (const reach of targets) {
    const owner = ownerAt(state, reach.id, raw.day);
    need(owner.actor === fromId, 'scope', reach.name + ' 在该日不由所选交岗管护', 409,
      { reach: reach.id, owner: owner.actor });
    const pending = Object.values(state.handovers)
      .find(ho => ho.status === 'pending' && ho.scope.includes(reach.id));
    need(!pending, 'handover', reach.name + ' 已有待确认交接单，请先确认或等待', 409,
      pending ? { handover: pending.id } : undefined);
  }
  const id = 'H' + String(state.nextHandover++).padStart(3, '0');
  const ho = {
    id, scope, from: fromId, fromVillage: fromUser.village, fromName: fromUser.name,
    to: toId, toVillage: toUser.village, toName: toUser.name,
    createdBy: 'T1', opened: raw.day, plannedDay, status: 'pending',
    note: memo(raw.note, '交接说明'), confirmedBy: null, confirmedDay: null,
  };
  state.handovers[id] = ho;
  return { handover: id, status: 'pending', scope, plannedDay };
}

// 新岗确认接手：实际接手日以确认办理的现场日为准，之后巡查安排按此时点生效。
function confirmHandover(state, raw) {
  const id = raw.handover ?? raw.id ?? raw.handoverId;
  const ho = member(state.handovers, id, '交接单');
  need(ho.status === 'pending', 'phase', '该交接单已确认，不能重复接手', 409, { status: ho.status });
  authorization(raw.actor, ho.to);
  const effectiveDay = count(raw.day, '实际接手日', ho.opened, 730);
  ho.status = 'confirmed';
  ho.confirmedBy = raw.actor;
  ho.confirmedDay = effectiveDay;
  return { handover: ho.id, status: 'confirmed', effectiveDay, scope: ho.scope };
}

const commands = {
  observe, assign, repair, verify, sample, check: decision, end: closeBook,
  handover: createHandover, transfer: createHandover,
  takeover: confirmHandover, 'handover-confirm': confirmHandover, 'confirm-handover': confirmHandover,
};

export function apply(input, raw) {
  requireVersion(raw, input);
  member(holders, raw.actor, '办理岗位');
  const day = count(raw.day, '现场日', input.day, 730);
  const command = member(commands, raw.action, '工作动作');
  const note = memo(raw.note, '办理说明');
  const state = structuredClone(input);
  const result = command(state, raw);
  state.day = day;
  state.revision++;
  state.events.push({ seq: state.revision, actor: raw.actor, day, action: raw.action,
    label: journalLabels[raw.action], note, ...result });
  return { state, receipt: { revision: state.revision, action: raw.action, ...result } };
}
