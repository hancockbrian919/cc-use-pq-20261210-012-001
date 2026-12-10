import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { start } from '../repair/http.js';
import { build } from './build.js';
import { windowOf } from './capture.js';

const BUDGET = 18 * 1024; // 脚本与业务响应线路传输合计上限

async function post(origin, name, body, key) {
  const response = await fetch(origin + '/api/' + name, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Visit-Request': key },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
async function get(origin, name) {
  const response = await fetch(origin + '/api/' + name);
  return { status: response.status, data: await response.json() };
}

// 叙事账：D02 北田斗渠原属东埂 A1；A1 已首报 C0001、旧派工后提交实修（待镇岗复验）；
// 镇岗发起 H001，交接同时冻结旧抽查册 S001（D02 席位保留东埂归属）；
// 西渠 B1 于第 12 日确认实际接手；第 18 日台账推进，30 日周期横跨分界。
async function seedMain(origin) {
  let revision = 0;
  const step = async (key, body) => {
    const res = await post(origin, 'work', { revision, ...body }, key);
    assert.ok(res.status === 201 || res.status === 200, key + ' -> ' + res.status + ' ' + (res.data.message ?? ''));
    revision = res.data.revision;
    return res.data;
  };
  await step('ho-seed-observe', { action: 'observe', actor: 'A1', level: 'daily', reach: 'D02',
    finding: 'gate', reading: 0, day: 0, evidence: '北田斗渠闸杆卡住', note: '东埂首报北田斗渠故障' });
  await step('ho-seed-assign', { action: 'assign', actor: 'T1', id: 'C0001', person: 'A1',
    deadline: 20, day: 0, note: '派东埂检修北田斗渠' });
  await step('ho-seed-repair', { action: 'repair', actor: 'A1', id: 'C0001', day: 8, reading: 19,
    evidence: '更换闸杆后启闭两次', note: '东埂实修已完成' });
  await step('ho-seed-handover', { action: 'handover', actor: 'T1', from: 'A1', to: 'B1',
    scope: ['D02'], plannedDay: 12, day: 10, note: '换届北田斗渠划给西渠' });
  await step('ho-seed-book', { action: 'sample', actor: 'C1', depth: 2, day: 10,
    note: '确认接手同时保存旧抽查册' });
  await step('ho-seed-takeover', { action: 'takeover', actor: 'B1', handover: 'H001', day: 12,
    note: '西渠确认自第十二日接手' });
  await step('ho-seed-monthly', { action: 'observe', actor: 'T1', level: 'monthly', reach: 'D01',
    finding: 'clear', reading: 20, day: 18, evidence: '镇岗月排复核东埂主闸', note: '月排周期推进' });
  return revision;
}

async function seedPending(origin) {
  let revision = 0;
  const step = async (key, body) => {
    const res = await post(origin, 'work', { revision, ...body }, key);
    assert.equal(res.status, 201, key + ' -> ' + res.status + ' ' + (res.data.message ?? ''));
    revision = res.data.revision;
  };
  await step('hp-observe', { action: 'observe', actor: 'A1', level: 'daily', reach: 'D02',
    finding: 'gate', reading: 0, day: 0, evidence: '北田斗渠闸杆卡住', note: '东埂首报' });
  await step('hp-assign', { action: 'assign', actor: 'T1', id: 'C0001', person: 'A1',
    deadline: 20, day: 0, note: '派东埂检修' });
  await step('hp-repair', { action: 'repair', actor: 'A1', id: 'C0001', day: 8, reading: 19,
    evidence: '更换闸杆后启闭两次', note: '实修已完成' });
  await step('hp-handover', { action: 'handover', actor: 'T1', from: 'A1', to: 'B1',
    scope: ['D02'], plannedDay: 12, day: 10, note: '换届划给西渠待确认' });
  return revision;
}

async function serve(mode) {
  const server = start(resolve('dist', mode));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

async function mainScenario(browser, graph) {
  const { server, origin } = await serve('split');
  const mobileWin = await windowOf(browser, true);
  const deskWin = await windowOf(browser, false);
  const mobile = mobileWin.page;
  const desk = deskWin.page;
  try {
    const revision = await seedMain(origin);
    assert.equal(revision, 7);

    // ---- 业务线路事实核对（API） ----
    const ho = (await get(origin, 'handover?id=H001')).data;
    assert.equal(ho.status, 'confirmed');
    assert.equal(ho.confirmedDay, 12);
    const d02 = ho.scopeDetail.find(row => row.reach === 'D02');
    assert.equal(d02.current.village, '西渠');
    assert.deepEqual([d02.split.old.visited, d02.split.next.visited, d02.split.next.missing], [1, 0, 7]);
    assert.equal(d02.split.next.gap, true);
    assert.equal(d02.cases[0].id, 'C0001');
    assert.equal(d02.cases[0].phase, 'test');
    assert.equal(d02.cases[0].attempts, 1);

    const book = (await get(origin, 'book?id=S001')).data;
    assert.equal(book.sample.find(row => row.reach === 'D02').village, '东埂');
    const evidence = (await get(origin, 'frozen-evidence?id=S001')).data;
    const seat = evidence.details.find(row => row.reach === 'D02');
    assert.equal(seat.ownership.atFreeze.village, '东埂');
    assert.equal(seat.ownership.trace[0].confirmedDay, 12);

    const west = (await get(origin, 'field/B1')).data;
    assert.equal(west.revision, 7);
    assert.ok(west.rows.some(row => row.reach === 'D02'));
    assert.equal(west.handovers[0].id, 'H001');
    assert.equal(west.handovers[0].status, 'confirmed');
    assert.match(west.work.find(row => row.id === 'C0001').next, /复验/);
    const east = (await get(origin, 'field/A1')).data;
    assert.equal(east.rows.some(row => row.reach === 'D02'), false);
    assert.ok(east.work.some(row => row.id === 'C0001' && row.caretaker === 'A1'));
    const cal = (await get(origin, 'calendar?actor=B1&month=0')).data;
    assert.ok(cal.rows.some(row => row.reach === 'D02' && row.transfer === 'H001'));
    assert.equal(cal.splits[0].next.missing, 7);

    // 已完成的实修不能重复提交。
    const dup = await post(origin, 'work', { action: 'repair', actor: 'A1', id: 'C0001',
      day: 18, revision: 7, evidence: '试图重复提交', note: '重复实修' }, 'ho-dup-repair');
    assert.equal(dup.status, 409);
    assert.equal(dup.data.code, 'phase');

    // ---- 390px 新岗普通手机入口冷开：范围与本案下一动作均可用 ----
    await mobileWin.phase('新岗手机冷开', async () => {
      await mobile.goto(origin + '/field/B1');
      await mobile.locator('.patrol[data-revision="7"]').waitFor();
      await mobile.getByRole('table', { name: '设施巡查情况' }).waitFor();
      await mobile.locator('[data-handover="H001"][data-handover-status="confirmed"]').waitFor();
      const next = mobile.locator('[data-case-next="C0001"]');
      await next.waitFor();
      assert.match(await next.innerText(), /复验/);
      const link = mobile.getByRole('link', { name: '查看案卷、旧派工与复验记录' });
      await link.waitFor();
      assert.ok(await link.isEnabled());
      assert.equal(await mobile.getByRole('button', { name: '提交实修' }).count(), 0);
    }, true);

    await mobileWin.phase('新岗打开本案案卷', async () => {
      await mobile.getByRole('link', { name: '查看案卷、旧派工与复验记录' }).click();
      await mobile.getByRole('table', { name: '实际修复和复验' }).waitFor();
      await mobile.getByText('更换闸杆后启闭两次').waitFor();
      await mobile.getByText('待核').first().waitFor();
    });

    // ---- 镇岗桌面：首页入口、交接台账列表与协作页 ----
    await deskWin.phase('交接台账首页与协作页', async () => {
      await desk.goto(origin + '/');
      await desk.getByRole('link', { name: '进入责任区交接台账' }).waitFor();
      await desk.goto(origin + '/handover');
      await desk.getByRole('table', { name: '责任区交接台账' }).waitFor();
      await desk.getByLabel('交岗（原管护）').waitFor();
      assert.equal(await desk.locator('.checks input[name="scope"]').count(), 8);
      await desk.goto(origin + '/coordination');
      await desk.getByRole('table', { name: '交接单' }).waitFor();
      await desk.getByText('东埂 → 西渠').first().waitFor();
    }, true);

    // ---- 镇岗桌面：交接台账与周期拆分 ----
    await deskWin.phase('交接台账与周期拆分', async () => {
      await desk.goto(origin + '/handover?id=H001');
      await desk.locator('[data-handover-detail="H001"]').waitFor();
      await desk.getByRole('table', { name: '横跨交接的 30 日周期拆分' }).waitFor();
      await desk.getByText('7（缺口）').waitFor();
      await desk.getByRole('table', { name: '交接范围内案卷（旧派工与实修继续可查）' }).waitFor();
      await desk.getByText('实修已完成 · 待镇岗独立复验（不可重复提交）').waitFor();
      await desk.getByText('新巡查安排按此时点生效').waitFor();
    }, true);

    // ---- 复验人员从已冻席位回查交接之前的设施归属 ----
    await deskWin.phase('冻席回查交接前归属', async () => {
      await desk.goto(origin + '/audit?id=S001');
      await desk.getByRole('table', { name: '抽查席位' }).waitFor();
      await desk.getByRole('button', { name: '展开冻结证据' }).click();
      await desk.getByRole('table', { name: '冻结版本前的设施原据' }).waitFor();
      const trace = desk.locator('[data-ownership-trace="D02"]');
      await trace.waitFor();
      const text = await trace.innerText();
      assert.match(text, /交接前设施归属：东埂/);
      assert.match(text, /H001/);
      assert.match(text, /第 12 日已接手/);
      await desk.getByText('C0001 · 北田斗渠闸杆卡住').waitFor();
    });

    // ---- 镇岗在交接后完成独立复验 ----
    await deskWin.phase('交接后镇岗独立复验', async () => {
      await desk.goto(origin + '/town');
      await desk.locator('[data-town-revision="7"]').waitFor();
      await desk.locator('summary').filter({ hasText: 'C0001' }).click();
      await desk.getByLabel('复验依据').fill('下游连续出水');
      await desk.getByLabel('复验说明').fill('镇岗到场确认');
      await desk.getByRole('button', { name: '确认复验' }).click();
      await desk.locator('[data-town-revision="8"]').waitFor();
    }, true);
    const closed = (await get(origin, 'case?id=C0001')).data;
    assert.equal(closed.item.phase, 'closed');
    assert.equal(closed.item.attempts.length, 1);
    assert.equal(closed.item.handover, 'H001');

    const mobileReport = await mobileWin.report();
    const deskReport = await deskWin.report();
    assert.deepEqual(mobileReport.errors, []);
    assert.deepEqual(deskReport.errors, []);
    assert.ok(mobileReport.phases.every(row => !row.overflow));

    const cold = mobileReport.phases[0];
    const wireTotal = cold.script.wire + cold.api.wire;
    const budget = { scriptWire: cold.script.wire, apiWire: cold.api.wire,
      totalWire: wireTotal, limit: BUDGET, headroom: BUDGET - wireTotal };
    assert.ok(wireTotal <= BUDGET, '冷开脚本+业务响应线路传输 ' + wireTotal + ' 超过 18 KiB');
    assert.deepEqual(cold.script.values.map(row => row.path), [graph.entry]);
    assert.deepEqual(cold.api.values.map(row => row.path), ['/api/field/B1']);
    return { budget, mobile: mobileReport, desk: deskReport, ho, book };
  } finally {
    await Promise.all([mobileWin.close(), deskWin.close()]);
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

async function pendingScenario(browser) {
  const { server, origin } = await serve('split');
  const win = await windowOf(browser, true);
  const deskWin = await windowOf(browser, false);
  const page = win.page;
  const desk = deskWin.page;
  try {
    const revision = await seedPending(origin);
    assert.equal(revision, 4);
    // 待确认期间新岗不能登记 D02。
    const denied = await post(origin, 'work', { action: 'observe', actor: 'B1', level: 'daily',
      reach: 'D02', finding: 'gate', reading: 0, day: 10, revision: 4,
      evidence: '待确认期间越权登记', note: '西渠提前登记' }, 'hp-b1-denied');
    assert.equal(denied.status, 403);
    assert.equal(denied.data.code, 'scope');

    // 交接待确认时，镇岗在交接单上同时保存旧抽查册（冻结时点保留东埂归属）。
    await deskWin.phase('交接单同时保存旧抽查册', async () => {
      await desk.goto(origin + '/handover?id=H001');
      await desk.locator('[data-handover-detail="H001"][data-handover-status="pending"]').waitFor();
      await desk.getByLabel('抽查说明').fill('交接同时保存旧抽查册');
      await desk.getByRole('button', { name: '冻结交接前旧抽查册' }).click();
      await desk.waitForURL(/\/audit\?id=S001/);
      await desk.getByRole('table', { name: '抽查席位' }).waitFor();
      const seat = (await get(origin, 'book?id=S001')).data.sample.find(row => row.reach === 'D02');
      assert.equal(seat.village, '东埂');
    }, true);

    // 旧册冻结后台账到第 5 版；新岗手机确认接手后到第 6 版。
    await win.phase('待确认新岗手机确认接手', async () => {
      await page.goto(origin + '/field/B1');
      await page.locator('.patrol[data-revision="5"]').waitFor();
      await page.locator('[data-handover="H001"][data-handover-status="pending"]').waitFor();
      await page.getByRole('button', { name: '确认接手', exact: true }).click();
      await page.getByLabel('实际接手日').fill('12');
      await page.getByLabel('接手说明').fill('西渠手机确认第十二日接手');
      await page.getByRole('button', { name: '确认接手', exact: true }).click();
      await page.locator('.patrol[data-revision="6"]').waitFor();
      await page.locator('[data-handover="H001"][data-handover-status="confirmed"]').waitFor();
      await page.getByRole('table', { name: '设施巡查情况' }).getByRole('row')
        .filter({ hasText: '北田斗渠' }).first().waitFor();
    }, true);
    const ho = (await get(origin, 'handover?id=H001')).data;
    assert.equal(ho.status, 'confirmed');
    assert.equal(ho.confirmedDay, 12);
    const report = await win.report();
    const deskReport = await deskWin.report();
    assert.deepEqual(report.errors, []);
    assert.deepEqual(deskReport.errors, []);
    assert.ok(report.phases.every(row => !row.overflow));
    return { phases: report.phases.map(row => ({ name: row.name, overflow: row.overflow,
      cls: row.cls, long: row.long, scriptWire: row.script.wire, apiWire: row.api.wire })),
      deskPhases: deskReport.phases.map(row => ({ name: row.name, overflow: row.overflow })) };
  } finally {
    await Promise.all([win.close(), deskWin.close()]);
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  await build(resolve('dist'));
  const graph = JSON.parse(await readFile(resolve('dist/split/manifest.json'), 'utf8'));
  const main = await mainScenario(browser, graph);
  const pending = await pendingScenario(browser);
  console.log(JSON.stringify({ chromium: browser.version(), budget: main.budget, pending,
    mainPhases: main.mobile.phases.map(row => ({ name: row.name, ms: row.ms, overflow: row.overflow,
      cls: row.cls, long: row.long, script: row.script, api: row.api })),
    deskPhases: main.desk.phases.map(row => ({ name: row.name, ms: row.ms, overflow: row.overflow,
      cls: row.cls, long: row.long })) }, null, 2));
} finally {
  await browser.close();
}
