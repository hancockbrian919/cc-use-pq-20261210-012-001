import { action, choose, field, grid, jump, node, notice, panel, coverageLabels } from './widgets.js';
import { load } from './client.js';

function villageSummary(data) {
  return grid('各村本期工作量',['村','设施','月排待查','供水受限','在办维修','超期','可复验'],
    data.villages.map(row => [row.village,row.facilities,row.missingMonthly,row.constrained,
      row.unresolved,row.overdue,row.readyForReview]));
}
function ownership(data) {
  if (!data.maintainers.length) return notice('当前没有已分配的维修。');
  return grid('维修岗任务',['岗位编号','维修中','待复验','超期'],
    data.maintainers.map(row => [row.actor,row.inRepair,row.waiting,row.past]));
}
function villageCell(row) {
  return row.currentVillage && row.currentVillage !== row.village
    ? row.village + ' → ' + row.currentVillage + (row.handover ? '（' + row.handover + '）' : '')
    : row.village;
}
function handoverPanel(data) {
  if (!data.handovers?.length) return null;
  return panel(node('h2', {}, '责任区交接'),
    grid('交接单', ['交接单', '状态', '范围', '交 → 接', '实际接手'],
      data.handovers.map(ho => [jump(ho.id, '/handover?id=' + ho.id),
        ho.status === 'confirmed' ? '已接手' : '待确认', ho.scope.join('、'),
        ho.fromVillage + ' → ' + ho.toVillage,
        ho.confirmedDay == null ? '待确认（拟第 ' + ho.plannedDay + ' 日）' : '第 ' + ho.confirmedDay + ' 日'])),
    node('p', { class: 'actions' }, jump('进入正式交接台', '/handover')));
}
function reachTable(data,village) {
  return grid('渠系状态',['村（含交接）','设施','日巡','月排','当前受限案卷'],
    data.reaches.filter(row => !village || row.village === village || row.currentVillage === village).map(row => [
      villageCell(row),row.name,coverageLabels[row.daily],coverageLabels[row.monthly],
      row.blockers.length ? row.blockers.map(work => jump(work.id,'/case?id='+work.id)) : '无',
    ]));
}

export async function show(main,signal) {
  const data = await load('coordination',signal);
  if (signal.aborted) return;
  const village = choose('village',[['','全部村'],...data.villages.map(row => [row.village,row.village])]);
  const chart = node('canvas',{ width:900,height:300,role:'img','aria-label':'渠系关系与受限路径图' });
  const trigger = action('打开渠系图');
  const visual = node('div');
  const listing = node('div',{},reachTable(data,''));
  const notes = node('p',{},'着色表示在办故障及其下游受限范围；村别列在交接生效后显示新旧归属。');
  let painter;
  function selectVillage() {
    listing.replaceChildren(reachTable(data,village.value));
    if (painter) painter(chart,data.reaches,village.value);
  }
  village.addEventListener('change',selectVillage);
  trigger.addEventListener('click',async () => {
    trigger.disabled = true;
    try {
      const chunk = await import('./network.js');
      if (signal.aborted) return;
      painter = chunk.network;
      selectVillage();
      visual.replaceChildren(notes,chart);
      trigger.hidden = true;
    } catch (error) {
      if (!signal.aborted) visual.replaceChildren(notice(error.message,true));
    } finally { trigger.disabled = false; }
  });
  main.replaceChildren(...[
    node('h1',{},'镇级管护协作'),node('p',{},'第 ' + data.day + ' 日 · 台账 ' + data.revision + ' 版'),
    panel(villageSummary(data)),panel(ownership(data)),handoverPanel(data),
    panel(field('查看村',village),listing,trigger,visual),jump('返回月排和派工','/town'),
  ].filter(Boolean));
}
