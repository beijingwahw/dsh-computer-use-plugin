import { unsafePanelText } from './browserPanelAction.js';
const literal = (v) => typeof v === 'string' && v.length <= 64 &&
    !/[>›"「」“”]/u.test(v) && !unsafePanelText(v) && !unsafePanelText(v.normalize('NFKC'));
export function validMenu(q, label) {
    return !!q && typeof q === 'object' && !Array.isArray(q) &&
        Object.keys(q).every(k => k === 'items' || k === 'opener' || k === 'radial') && Object.hasOwn(q, 'items') &&
        (!Object.hasOwn(q, 'opener') || literal(q.opener)) &&
        Array.isArray(q.items) && q.items.length >= 1 && q.items.length <= 5 &&
        (Object.hasOwn(q, 'radial') ? q.radial === true && Object.hasOwn(q, 'opener') &&
            q.opener === 'Expand radial menu' && q.items.length === 1 : q.radial === undefined) &&
        Array.from(q.items).every(literal) && q.items.at(-1) === label;
}
export function parseMenu(goal) {
    if (typeof goal !== 'string' || goal.length > 420 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const radial = /^(?:Expand|Open) (?:the )?(?:pie|radial) menu(?: below)?(?:,? then| and) (?:click (?:on )?(?:the item labeled )?|select )"([^"]+)"\.?$/iu.exec(goal)
        ?? /^请?展开(?:下方的?)?(?:环形|径向|饼形)菜单，?(?:然后|并)?(?:选择|点击)「([^」]+)」。?$/u.exec(goal);
    if (radial) {
        const label = radial[1], menu = { opener: 'Expand radial menu', radial: true, items: [label] };
        return validMenu(menu, label) ? { role: 'button', label, menu } : null;
    }
    const open = /^Click the "([^"]+)" button, and then find and click on the item labeled "([^"]+)"\.?$/iu.exec(goal);
    const en = /^(?:Open menu "([^"]+)", then select|Select from menu) ("[^"]+"(?: *> *"[^"]+")*)\.?$/iu.exec(goal);
    const zh = /^请?(?:打开「([^」]+)」菜单，然后选择|从菜单选择)(「[^」]+」(?: *> *「[^」]+」)*)。?$/u.exec(goal);
    // An unquoted shorthand must name at least two levels. It never implies
    // opening a trigger or searching other menus for a matching leaf.
    const short = /^Select ([\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*(?:>[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*){1,4})\.?$/iu.exec(goal);
    const explicit = en ?? zh;
    if (!open && !explicit && !short)
        return null;
    const opener = open?.[1] ?? explicit?.[1];
    const items = open ? [open[2]] : explicit ? explicit[2].split(/ *> */u).map(s => s.slice(1, -1)) : short[1].split('>');
    if (explicit && items.length !== [...explicit[2].matchAll(en ? /"[^"]+"/g : /「[^」]+」/g)].length)
        return null;
    const menu = { ...(opener ? { opener } : {}), items };
    const label = items.at(-1);
    return validMenu(menu, label) ? { role: 'button', label, menu } : null;
}
export const menuSteps = (q) => q.items.length + Number(!!q.opener);
export const menuStage = (q, i) => !i && q.opener ? 'open' : i === menuSteps(q) - 1 ? 'select' : 'hover';
// Count the requested name, never elect the first normalized match.
// The caller must provide only the visible siblings at this level. A
// spelling variant can veto an exact label but cannot authorize a click.
export const menuMatchSource = String.raw `(labels,wanted)=>{
  const key=s=>s.normalize('NFKC').toLowerCase();
  const target=key(wanted);
  let found=-1;
  for(let i=0;i<labels.length;i++){
    if(key(labels[i])!==target)continue;
    if(found!==-1)return 'ambiguous';
    found=i;
  }
  return found!==-1&&labels[found]===wanted?found:'absent';
}`;
