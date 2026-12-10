import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, blank } from '../repair/work.js';
import { caseDetails, manifest, patrol } from '../repair/views.js';
import { calendar } from '../inspection/calendar.js';
import { agenda } from '../inspection/agenda.js';
import { cycleSplit, handoverDetail, ownerAt, ownershipTrace } from '../inspection/handover.js';

const defaults = { action: 'observe', actor: 'A1', level: 'daily', reach: 'D02',
  finding: 'gate', reading: 0, day: 0, revision: 0, evidence: '北田斗渠闸杆卡住', note: '东埂首报' };
function write(state, fields = {}) {
  return apply(state, { ...defaults, day: state.day, revision: state.revision, ...fields }).state;
}
// 叙事基线：D02 北田斗渠原归东埂 A1；A1 已首报 C0001、被派工并提交实修，镇岗尚未复验；
// 镇岗发起 H001（拟第 12 日划给西渠 B1），交接处于待确认。
function pendingNarrative() {
  let state = blank();
  state = write(state, {});
  state = write(state, { action: 'assign', actor: 'T1', id: 'C0001', person: 'A1',
    deadline: 20, day: 0, note: '派东埂检修北田斗渠' });
  state = write(state, { action: 'repair', actor: 'A1', id: 'C0001', day: 8, reading: 19,
    evidence: '更换闸杆后启闭两次', note: '东埂实修已完成' });
  state = write(state, { action: 'handover', actor: 'T1', from: 'A1', to: 'B1',
    scope: ['D02'], plannedDay: 12, day: 10, note: '换届北田斗渠划给西渠' });
  return state;
}
function confirmAt(state, day = 12, actor = 'B1') {
  return apply(state, { action: 'takeover', actor, handover: 'H001', day,
    revision: state.revision, note: '西渠确认实际接手' }).state;
}

test('交接单只能由镇岗发起，范围、双方和重复交接都受校验', () => {
  const state = pendingNarrative();
  assert.equal(state.handovers.H001.status, 'pending');
  assert.equal(state.handovers.H001.plannedDay, 12);
  assert.throws(() => write(blank(), { action: 'handover', actor: 'B1', from: 'A1', to: 'B1',
    scope: ['D02'], plannedDay: 12, note: '越权发起' }), { code: 'scope' });
  assert.throws(() => write(blank(), { action: 'handover', actor: 'T1', from: 'B1', to: 'A1',
    scope: ['D02'], plannedDay: 12, note: '交岗不是当前责任岗' }), { code: 'scope' });
  assert.throws(() => write(state, { action: 'handover', actor: 'T1', from: 'A1', to: 'B1',
    scope: ['D02'], plannedDay: 13, day: 10, revision: state.revision, note: '重复发起' }),
    error => error.code === 'handover' && error.facts.handover === 'H001');
  assert.throws(() => write(blank(), { action: 'handover', actor: 'T1', from: 'A1', to: 'A1',
    scope: ['D02'], plannedDay: 12, note: '同岗交接' }), { code: 'scope' });
  assert.throws(() => write(blank(), { action: 'handover', actor: 'T1', from: 'A1', to: 'B1',
    scope: [], plannedDay: 12, note: '空范围' }), { code: 'scope-list' });
});

test('待确认期间归属不变，双方仍按原边界继续办理', () => {
  const state = pendingNarrative();
  assert.equal(ownerAt(state, 'D02', 10).actor, 'A1');
  assert.equal(patrol(state, 'A1', 10).rows.some(row => row.reach === 'D02'), true);
  assert.equal(patrol(state, 'B1', 10).rows.some(row => row.reach === 'D02'), false);
  assert.throws(() => write(state, { actor: 'B1', reach: 'D02', finding: 'gate',
    day: 10, revision: state.revision, evidence: '西渠提前登记' }), { code: 'scope' });
  const continued = write(state, { actor: 'A1', reach: 'D02', finding: 'gate', day: 10,
    revision: state.revision, evidence: '交接待确认期间东埂继续巡护' });
  assert.equal(continued.revision, state.revision + 1);
  // 已提交的实修停在待复验，不能再次提交。
  assert.throws(() => write(state, { action: 'repair', actor: 'A1', id: 'C0001', day: 10,
    revision: state.revision, evidence: '再修一次', note: '重复实修' }),
    error => error.code === 'phase' && error.facts.phase === 'test');
  const hand = agenda(state, 'A1', 10);
  const item = hand.toCheck.find(row => row.case === 'C0001');
  assert.match(item.next, /复验/);
  assert.equal(item.current, false);
});

test('新岗确认接手后按实际接手日切换巡查责任，历史日仍可按旧归属回看', () => {
  let state = confirmAt(pendingNarrative(), 12);
  assert.equal(state.handovers.H001.status, 'confirmed');
  assert.equal(state.handovers.H001.confirmedDay, 12);
  assert.equal(state.handovers.H001.confirmedBy, 'B1');
  assert.equal(ownerAt(state, 'D02', 11).actor, 'A1');
  assert.equal(ownerAt(state, 'D02', 12).actor, 'B1');
  assert.equal(ownerAt(state, 'D02', 30).handover, 'H001');
  assert.throws(() => confirmAt(state, 12), { code: 'phase' });
  // 接手当日起新岗可登记 D02（现象登记穿过上游/案卷校验后落到同一案卷）。
  const byNew = write(state, { actor: 'B1', reach: 'D02', finding: 'gate', day: 12,
    revision: state.revision, evidence: '西渠接手当日核对闸杆' });
  assert.equal(byNew.events.at(-1).actor, 'B1');
  assert.equal(byNew.observations['daily:D02'].actor, 'B1');
  assert.throws(() => write(byNew, { actor: 'A1', reach: 'D02', finding: 'gate', day: 13,
    revision: byNew.revision, evidence: '旧岗接手后再登记' }), { code: 'scope' });
  const west = patrol(state, 'B1', 12);
  assert.ok(west.rows.some(row => row.reach === 'D02' && row.handover === 'H001'));
  assert.equal(west.handovers[0].status, 'confirmed');
  const nextCase = west.work.find(row => row.id === 'C0001');
  assert.equal(nextCase.scope, false);
  assert.match(nextCase.next, /不可重复提交/);
  const east = patrol(state, 'A1', 12);
  assert.equal(east.rows.some(row => row.reach === 'D02'), false);
  assert.ok(east.work.some(row => row.id === 'C0001' && row.caretaker === 'A1'));
});

test('横跨 30 日周期的拆分区分旧岗已交工作与新岗接手后缺口', () => {
  let state = confirmAt(pendingNarrative(), 12);
  state = write(state, { actor: 'T1', level: 'monthly', reach: 'D01', finding: 'clear',
    reading: 20, day: 18, revision: state.revision, evidence: '镇岗月排复核主闸', note: '月排登记' });
  const split = cycleSplit(state, 'D02', state.handovers.H001, 18);
  assert.equal(split.month, 0);
  assert.deepEqual([split.from, split.until, split.boundary], [0, 29, 12]);
  assert.equal(split.old.days, 12);
  assert.equal(split.old.visited, 1);
  assert.equal(split.old.records[0].day, 0);
  assert.equal(split.old.records[0].evidence, '北田斗渠闸杆卡住');
  assert.equal(split.next.days, 7);
  assert.equal(split.next.visited, 0);
  assert.equal(split.next.missing, 7);
  assert.equal(split.next.gap, true);
  const westCal = calendar(state, { actor: 'B1', month: 0 });
  assert.ok(westCal.rows.some(row => row.reach === 'D02' && row.transfer === 'H001'));
  assert.equal(westCal.splits.length, 1);
  assert.equal(westCal.splits[0].next.missing, 7);
  const eastCal = calendar(state, { actor: 'A1', month: 0 });
  const d02 = eastCal.rows.find(row => row.reach === 'D02');
  assert.ok(d02);
  assert.equal(d02.totals.reports, 1);
  const detail = handoverDetail(state, 'H001', 18);
  const spot = detail.scopeDetail.find(row => row.reach === 'D02');
  assert.equal(spot.current.village, '西渠');
  assert.equal(spot.cases[0].id, 'C0001');
  assert.equal(spot.cases[0].attempts, 1);
  assert.equal(spot.cases[0].lastAttempt.inspect, null);
  assert.match(spot.cases[0].next, /独立复验/);
  assert.ok(detail.rules.length >= 3);
});

test('确认同时保存的旧抽查册冻结交接前归属，冻席可回查交接轨迹', () => {
  let state = pendingNarrative();
  state = write(state, { actor: 'C1', action: 'sample', depth: 2, day: 10,
    revision: state.revision, note: '交接同时保存旧抽查册' });
  assert.equal(state.samples.S001.sample.find(row => row.reach === 'D02').village, '东埂');
  assert.equal(state.samples.S001.sample.find(row => row.reach === 'D02').heldBy, 'A1');
  state = confirmAt(state, 12);
  const book = manifest(state, 'S001', true);
  const seat = book.details.find(row => row.reach === 'D02');
  assert.equal(seat.village, '东埂');
  assert.equal(seat.ownership.atFreeze.village, '东埂');
  assert.equal(seat.ownership.atFreeze.actor, 'A1');
  assert.equal(seat.ownership.frozenDay, 10);
  assert.equal(seat.ownership.trace[0].id, 'H001');
  assert.equal(seat.ownership.trace[0].confirmedDay, 12);
  assert.equal(ownershipTrace(state, 'D02', 10).atFreeze.village, '东埂');
  assert.equal(ownershipTrace(state, 'D02', 12).atFreeze.village, '西渠');
  const brief = manifest(state, 'S001');
  assert.equal(brief.details, undefined);
  assert.equal(brief.sample.find(row => row.reach === 'D02').village, '东埂');
});

test('交接后镇岗独立复验闭环，旧派工与案卷归属全程可查', () => {
  let state = pendingNarrative();
  state = confirmAt(state, 12);
  state = apply(state, { action: 'verify', actor: 'T1', id: 'C0001', pass: true,
    reading: 20, evidence: '下游连续出水', note: '镇岗到场独立复验', day: 12,
    revision: state.revision }).state;
  assert.equal(state.cases.C0001.phase, 'closed');
  assert.equal(state.cases.C0001.attempts.length, 1);
  assert.equal(state.cases.C0001.attempts[0].inspect.pass, true);
  assert.throws(() => apply(state, { action: 'repair', actor: 'A1', id: 'C0001',
    evidence: '重复', reading: 10, day: 12, revision: state.revision, note: '重复提交' }),
    { code: 'phase' });
  const detail = caseDetails(state, 'C0001');
  assert.equal(detail.item.originVillage, '东埂');
  assert.equal(detail.item.village, '西渠');
  assert.equal(detail.item.handover, 'H001');
  assert.deepEqual(detail.events.map(event => event.action),
    ['observe', 'assign', 'repair', 'verify']);
  assert.deepEqual(state.events.map(event => event.action).slice(-2), ['takeover', 'verify']);
});
