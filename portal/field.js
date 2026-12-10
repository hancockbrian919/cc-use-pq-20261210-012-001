import { action, counts, entry, field, formAction, jump, node, notice, panel, quantity } from './widgets.js';
import { facilityLog } from './field-check.js';
import { agendaView } from './agenda-view.js';
import { api, write } from './client.js';
import { coverageTable, reportForm } from './observation.js';

function repairs(model, send) {
  if (!model.work.length) return notice('本村没有在办案卷。');
  return model.work.map(row => {
    const detail = node('p', {}, row.id + ' · ' + row.label + ' · ' + row.checklist);
    const next = node('p', { class: 'quiet', 'data-case-next': row.id }, '下一动作：' + row.next);
    const recordLink = node('p', {}, jump('查看案卷、旧派工与复验记录', '/case?id=' + row.id));
    if (row.phase !== 'assigned' || !row.scope) return panel(node('h3', {},row.name),detail,next,recordLink);
    const go = action('提交实修','submit');
    const form = node('form', {}, field('实修日',quantity('day',model.day,model.day,730)),
      field('实修读数',quantity('reading',20,0,300)),
      field('实修依据',entry('evidence','',{ maxlength:120 })),
      field('实修说明',entry('note','',{ maxlength:120 })),go);
    formAction(form,go,data => send({ ...data, action:'repair', actor:model.actor, id:row.id,
      revision:model.revision, day:Number(data.day), reading:Number(data.reading) }));
    return panel(node('h3',{},row.name),detail,next,form);
  });
}

// 冷开入口内的轻量交接条：状态、实际接手日与台账链接；确认表单按需懒加载。
function handoverBanner(model, send) {
  const list = model.handovers;
  if (!Array.isArray(list) || !list.length) return null;
  const cards = list.map(ho => {
    const card = node('div', { class: 'handover-card', 'data-handover': ho.id,
      'data-handover-status': ho.status },
      node('h3', {}, ho.id + ' · ' + ho.scope.map(row => row.name).join('、')),
      node('p', { class: 'quiet' }, ho.fromVillage + '（' + ho.from + '）→ '
        + ho.toVillage + '（' + ho.to + '） · '
        + (ho.status === 'confirmed' ? '第 ' + ho.confirmedDay + ' 日实际接手已生效'
          : '待 ' + ho.toVillage + ' 确认（拟第 ' + ho.plannedDay + ' 日）')),
      node('div', { class: 'actions' },
        jump('交接单与周期拆分', '/handover?id=' + ho.id),
        jump('巡查月历', '/calendar?actor=' + model.actor + '&month=' + Math.floor(ho.boundary / 30))));
    if (ho.status === 'pending' && ho.role === 'incoming') {
      const slot = node('div');
      const toggle = action('确认接手');
      toggle.addEventListener('click', async () => {
        toggle.hidden = true;
        try {
          const chunk = await import('./handover-confirm.js');
          chunk.mountConfirm(slot, model, ho, send);
        } catch (error) {
          toggle.hidden = false;
          slot.replaceChildren(notice(error.message, true));
        }
      });
      card.append(toggle, slot);
    }
    return card;
  });
  return panel(node('h2', {}, '责任区交接'), ...cards);
}

export async function showField(main, actor, signal) {
  const title = node('h1', {},'村级日巡');
  const version = node('p', { class:'quiet' });
  const content = node('div');
  const feedback = node('div',{ 'aria-live':'polite' });
  const refresh = action('读取当前日巡');
  const shell = node('div',{ class:'patrol' }, title,version,feedback,content,
    node('div',{ class:'actions' },refresh,jump('本岗巡查日历','/calendar?actor='+actor),jump('换巡查岗','/')));
  main.replaceChildren(shell);
  let tag;
  let pending;
  let busy = false;

  async function read(force = false) {
    const { result, etag } = await api('field/' + actor,
      { signal, headers: !force && tag ? { 'If-None-Match':tag } : {} });
    if (signal.aborted || !result) return;
    tag = etag;
    title.textContent = result.village + ' · 村级日巡';
    version.textContent = result.name + ' · 现场第 ' + result.day + ' 日';
    shell.dataset.revision = String(result.revision);
    content.replaceChildren(...[
      counts(result.totals), handoverBanner(result, commit), agendaView(result.agenda),
      panel(coverageTable(result.rows)),
      panel(node('h2',{}, '巡查登记'), reportForm(result,result.rows,result.actor,'daily',commit)),
      panel(node('h2',{}, '田间维修'),repairs(result,commit)),facilityLog(result,signal),
    ].filter(Boolean));
  }

  function failure(error) {
    if (signal.aborted) return;
    const retryable = pending && error instanceof TypeError;
    if (!retryable) pending = undefined;
    const retry = action('重试原登记');
    retry.addEventListener('click', transmit);
    feedback.replaceChildren(notice(retryable ? '连接中断，原登记尚待确认。' : error.message,true),
      ...(retryable ? [retry] : []));
  }

  async function transmit() {
    if (busy || !pending) return;
    busy = true;
    try {
      const receipt = await write(pending.body,pending.id);
      pending = undefined;
      if (signal.aborted) return;
      feedback.replaceChildren(notice('现场登记已确认 · 第 ' + receipt.revision + ' 版'
        + (receipt.case ? ' · ' + receipt.case : '')));
      await read(true);
    } catch (error) { failure(error); }
    finally { busy = false; }
  }

  function commit(body) {
    if (pending || busy) return;
    pending = { id:crypto.randomUUID(),body };
    return transmit();
  }

  refresh.addEventListener('click', async () => {
    if (busy) return;
    refresh.disabled = true;
    try { await read(); }
    catch (error) {
      if (!signal.aborted) feedback.prepend(notice('无法读取当前日巡，请检查连接。',true));
    } finally { refresh.disabled = false; }
  });
  await read();
}
