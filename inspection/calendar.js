import { holders,reaches,clocks } from './network.js';
import { count,member,need } from '../repair/rules.js';
import { boundaryDay, cycleSplit, handoversForReach, ownerAt, villageActor } from './handover.js';

const DAY_COUNT = 30;
const MAX_DAY = 730;

function completion(records, cells) {
  const scheduled = cells.filter(row => row.elapsed);
  const observed = scheduled.filter(row => row.result !== 'due');
  return {
    expected:scheduled.length, visited:observed.length, late:scheduled.length-observed.length,
    restricted:observed.filter(row => row.result === 'restricted').length,
    flagged:observed.filter(row => row.result === 'flagged').length, reports:records.length,
  };
}
function chooseLatest(observations, reach) {
  const selected = new Map();
  for (const note of observations) {
    if (note.reach === reach.id) selected.set(note.day,note);
  }
  return selected;
}
function cell(day, currentDay, event) {
  const result = event ? event.outcome === 'clear' ? 'clear'
    : event.outcome === 'restricted' ? 'restricted' : 'flagged' : 'due';
  return {
    day, elapsed:day <= currentDay, result, version:event?.seq ?? null,
    water:event?.measure ?? null, case:event?.case ?? null,
  };
}
function summarizeMonth(rows) {
  return rows.reduce((summary,row) => {
    for (const field of Object.keys(summary)) summary[field] += row.totals[field];
    return summary;
  }, { expected:0,visited:0,late:0,restricted:0,flagged:0,reports:0 });
}

// 横跨交接的月排周期里，旧岗要能回看已交段、新岗要能看到接手后的段，
// 因此只要该岗在周期内曾是责任岗或交接单当事方，就纳入日历行。
function calendarIncludes(state, reach, actor, from, until, through) {
  if (villageActor(reach.village) === actor) return true;
  const windowEnd = Math.min(until, through);
  for (let day = from; day <= windowEnd; day++) {
    if (ownerAt(state, reach.id, day).actor === actor) return true;
  }
  // 分界日所在的那个横跨周期，交接双方都要能看到该设施的分段账。
  return handoversForReach(state, reach.id).some(ho =>
    (ho.from === actor || ho.to === actor)
      && boundaryDay(ho) >= from && boundaryDay(ho) <= until);
}

export function calendar(state, options) {
  const who = member(holders,options.actor,'村级岗位');
  need(who.village,'scope','需要村级岗位选择巡查月',403);
  const version = count(options.version ?? state.revision,'证据版本',0,state.revision);
  const through = version === 0 ? 0 : state.events.find(row => row.seq === version).day;
  const month = count(options.month ?? Math.floor(through/DAY_COUNT),'巡查月',0,Math.floor(MAX_DAY/DAY_COUNT));
  const from = month*DAY_COUNT;
  const until = Math.min(MAX_DAY,from+DAY_COUNT-1);
  const days = Array.from({ length:until-from+1 },(_,i) => i+from);
  const history = state.events.filter(row => row.seq <= version && row.action === 'observe'
    && row.level === 'daily' && row.actor === options.actor && row.day >= from && row.day <= until);
  const rows = reaches.filter(reach => calendarIncludes(state, reach, options.actor, from, until, through)).map(reach => {
    const observed = chooseLatest(history,reach);
    const cells = days.map(day => cell(day,through,observed.get(day)));
    const transfer = handoversForReach(state, reach.id)
      .find(ho => { const boundary = boundaryDay(ho); return boundary >= from && boundary <= until; });
    return { reach:reach.id,name:reach.name,cells, transfer:transfer?.id ?? null,
      totals:completion(history.filter(row => row.reach === reach.id),cells) };
  });
  const splits = Object.values(state.handovers ?? {})
    .filter(ho => { const boundary = boundaryDay(ho); return boundary >= from && boundary <= until; })
    .flatMap(ho => ho.scope.map(reachId => ({ handover: ho.id, ...cycleSplit(state, reachId, ho, through) })));
  return { village:who.village,actor:options.actor,view:clocks.daily.name,
    version,month,from,until,through,days,rows,splits,totals:summarizeMonth(rows) };
}

export function dayDetails(state, options) {
  const period = calendar(state,options);
  const row = period.rows.find(spot => spot.reach === options.reach);
  need(row,'scope','仅能查看本村设施',403);
  const date = count(options.day,'现场日',period.from,period.until);
  const slot = row.cells.find(cell => cell.day === date);
  const record = state.events.find(event => event.seq === slot.version);
  return { version:period.version,month:period.month,village:period.village,reach:row.reach,name:row.name,
    day:date,status:slot.result,elapsed:slot.elapsed,
    evidence:record ? { note:record.note,evidence:record.evidence,reading:record.measure,
      seq:record.seq,case:record.case,actor:record.actor } : null };
}
