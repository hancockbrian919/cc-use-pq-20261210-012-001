import { action, entry, field, formAction, node, notice, quantity } from './widgets.js';

// 新岗在手机端确认接手的表单，仅在点击“确认接手”后按需加载。
export function mountConfirm(slot, model, ho, send) {
  const feedback = node('div', { 'aria-live': 'polite' });
  const go = action('确认接手', 'submit');
  const form = node('form', {},
    field('实际接手日', quantity('day', model.day, model.day, 730)),
    field('接手说明', entry('note', '', { maxlength: 120, placeholder: '确认实际接手时点' })),
    go, feedback);
  formAction(form, go, values => send({
    action: 'takeover', actor: model.actor, handover: ho.id,
    revision: model.revision, day: Number(values.day), note: values.note,
  }));
  slot.replaceChildren(notice('确认后新巡查安排按填写的实际接手日生效。'), form);
}
