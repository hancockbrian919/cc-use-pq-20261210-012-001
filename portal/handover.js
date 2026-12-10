import { action, choose, entry, field, formAction, grid, jump, node, notice, panel, quantity } from './widgets.js';
import { encode, load, write } from './client.js';

const statusText = { pending: '待确认接手', confirmed: '已正式接手' };
const outcomeText = { clear: '通水正常', restricted: '受限', flagged: '异常',
  silt: '淤堵', gate: '闸门故障', erosion: '护坡破损' };

function splitGrid(split) {
  const records = rows => rows.length
    ? rows.map(row => '第 ' + row.day + ' 日 ' + (outcomeText[row.outcome] ?? row.outcome)).join('；')
    : '本段尚无登记';
  return grid('横跨交接的 30 日周期拆分',
    ['周期段落', '责任岗', '到期天', '已巡天', '缺口天', '已交原据'],
    [
      ['旧岗段 第 ' + split.from + '–' + (split.boundary - 1) + ' 日',
        split.old.actor + ' · ' + split.old.village, split.old.days, split.old.visited,
        split.old.missing, records(split.old.records)],
      ['新岗段 第 ' + split.boundary + '–' + split.until + ' 日',
        split.next.actor + ' · ' + split.next.village, split.next.days, split.next.visited,
        split.next.missing + (split.next.gap ? '（缺口）' : ''), records(split.next.records)],
    ]);
}

function detailPanel(data, signal) {
  const box = node('div');
  const head = node('h1', {}, '责任区正式交接 · ' + data.id);
  const status = node('p', { class: 'quiet', 'data-handover-detail': data.id,
    'data-handover-status': data.status },
    statusText[data.status] + ' · 发起第 ' + data.opened + ' 日 · 拟接手第 ' + data.plannedDay + ' 日'
      + (data.confirmedDay != null ? ' · 实际接手第 ' + data.confirmedDay + ' 日（' + data.confirmedBy + '）' : ''));
  const rulesTitle = data.status === 'confirmed'
    ? '已生效事项、随接手变更与继续可查的边界'
    : '交接待确认期间，双方可继续办理的事项';
  const rules = panel(node('h2', {}, rulesTitle),
    node('ul', { 'data-handover-rules': data.id }, ...data.rules.map(text => node('li', {}, text))));
  const scopes = data.scopeDetail.map(spot => panel(
    node('h2', {}, spot.name + '（' + spot.reach + ' · ' + spot.kind + '）'),
    node('p', {}, '基础归属：' + spot.baselineVillage + '；第 ' + data.day + ' 日当前归属：'
      + spot.current.village + '（' + spot.current.actor + (spot.current.handover ? ' · ' + spot.current.handover : '）') + '）'),
    splitGrid(spot.split),
    spot.cases.length ? grid('交接范围内案卷（旧派工与实修继续可查）',
      ['案卷', '状态', '现象', '原维修岗', '实修次数', '下一动作'],
      spot.cases.map(item => [jump(item.id, '/case?id=' + item.id), item.label, item.issue,
        item.caretaker ? item.caretaker + ' ' + (item.caretakerName ?? '') : '未派工',
        String(item.attempts), item.next]))
      : notice('交接范围内暂无案卷。'),
    spot.books.length ? grid('已冻抽查册中的该设施席位',
      ['册号', '冻结日', '席位冻结归属', '抽查原因', '回查'],
      spot.books.map(book => [jump(book.id, '/audit?id=' + book.id), '第 ' + book.day + ' 日',
        book.frozenVillage + '（' + (book.frozenActor ?? '—') + '）', book.reason,
        jump('从冻席回查归属', '/audit?id=' + book.id)]))
      : notice('交接范围内尚未冻结抽查册。')));

  const actions = node('div', { class: 'actions' });
  if (data.status === 'pending') {
    actions.append(jump('新岗普通手机入口确认接手（' + data.to + '）', '/field/' + data.to));
    const feedback = node('div', { 'aria-live': 'polite' });
    const go = action('冻结交接前旧抽查册', 'submit');
    const form = node('form', {},
      field('每村席位', quantity('depth', 2, 1, 4)),
      field('抽查说明', entry('note', '', { maxlength: 120, placeholder: '保存交接前旧抽查册' })), go, feedback);
    formAction(form, go, async values => {
      try {
        const receipt = await write({ action: 'sample', actor: 'C1', depth: Number(values.depth),
          day: data.day, revision: data.revision, note: values.note || '交接同时保存旧抽查册' });
        if (signal.aborted) return;
        feedback.replaceChildren(notice('旧抽查册已冻结：' + receipt.sample + '，正在打开'));
        location.assign('/audit?id=' + receipt.sample);
      } catch (error) {
        if (!signal.aborted) feedback.replaceChildren(notice(error.message, true));
      }
    });
    actions.append(panel(node('h2', {}, '保存交接前旧抽查册'),
      node('p', { class: 'quiet' }, '冻结时点保留各席位当时的村别、月排结论与受限案卷，交接后不改写。'), form));
  } else {
    actions.append(jump('打开新岗手机管护范围（' + data.to + '）', '/field/' + data.to),
      jump('打开旧岗手机记录（' + data.from + '）', '/field/' + data.from));
  }
  box.replaceChildren(head, status, rules, ...scopes, panel(node('h2', {}, '交接办理'), actions),
    node('div', { class: 'actions' }, jump('返回交接台账', '/handover'), jump('返回工作台', '/town')));
  return box;
}

function indexPage(catalog, signal) {
  const feedback = node('div', { 'aria-live': 'polite' });
  const from = choose('from', catalog.posts.map(post => [post.id, post.id + ' · ' + post.village + ' ' + post.name]), 'A1');
  const to = choose('to', catalog.posts.map(post => [post.id, post.id + ' · ' + post.village + ' ' + post.name]), 'B1');
  const checks = catalog.reaches.map(reach => node('label', { class: 'checkline' },
    node('input', { type: 'checkbox', name: 'scope', value: reach.id,
      checked: reach.id === 'D02' ? true : undefined }),
    reach.id + ' ' + reach.name + '（' + reach.village + ' · ' + reach.kind + '）'));
  const go = action('发起正式交接', 'submit');
  const form = node('form', {},
    node('div', { class: 'fields' }, field('交岗（原管护）', from), field('接岗（新管护）', to),
      field('拟接手日', quantity('plannedDay', catalog.day + 1, catalog.day, 730))),
    field('交接范围（可多选）', node('div', { class: 'checks' }, ...checks)),
    field('交接说明', entry('note', '', { maxlength: 120, placeholder: '如：换届时北田斗渠划给西渠' })), go, feedback);
  formAction(form, go, async () => {
    const scope = [...form.querySelectorAll('input[name="scope"]:checked')].map(input => input.value);
    if (!scope.length) { feedback.replaceChildren(notice('请至少选择一处交接设施', true)); return; }
    try {
      const values = Object.fromEntries(new FormData(form));
      const receipt = await write({ action: 'handover', actor: 'T1', from: from.value, to: to.value,
        scope, plannedDay: Number(values.plannedDay), day: catalog.day,
        revision: catalog.revision, note: values.note });
      if (!signal.aborted) location.assign('/handover?id=' + receipt.handover);
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(notice(error.message, true));
    }
  });
  const list = catalog.handovers.length
    ? grid('责任区交接台账', ['交接单', '状态', '范围', '交岗 → 接岗', '发起日', '拟接手', '实际接手', '详情'],
      catalog.handovers.map(ho => [jump(ho.id, '/handover?id=' + ho.id), statusText[ho.status],
        ho.scope.map(row => row.name).join('、'),
        ho.from.village + '→' + ho.to.village, '第 ' + ho.opened + ' 日', '第 ' + ho.plannedDay + ' 日',
        ho.confirmedDay == null ? '待确认' : '第 ' + ho.confirmedDay + ' 日',
        jump('打开交接单', '/handover?id=' + ho.id)]))
    : notice('尚未登记责任区交接。');
  return node('div', {}, node('h1', {}, '责任区正式交接'),
    node('p', { class: 'quiet' }, '镇级岗登记换届划界；新岗在普通手机入口确认接手，新巡查安排按实际接手日生效。'),
    panel(node('h2', {}, '发起交接'), form),
    panel(node('h2', {}, '交接台账'), list),
    node('div', { class: 'actions' }, jump('返回镇级月排', '/town'), jump('市级抽查', '/audit')));
}

export async function show(main, signal) {
  const id = new URLSearchParams(location.search).get('id');
  if (id) {
    const data = await load('handover?' + encode({ id }), signal);
    if (signal.aborted) return;
    main.replaceChildren(detailPanel(data, signal));
    return;
  }
  const catalog = await load('handovers', signal);
  if (signal.aborted) return;
  main.replaceChildren(indexPage(catalog, signal));
}
