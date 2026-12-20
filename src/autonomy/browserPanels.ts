/** A host-authorized search is confined to one panel group. The browser keeps
 * all object references private. Only currently displayed panels may be read. */
export interface PanelRoute {
  kind: 'tabs' | 'sections';
  within?: string;
}

export const panelSource = String.raw`(route, clean, hit) => {
  const tabs = route.kind === 'tabs';
  const visible = el => el.getClientRects().length > 0 &&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
  const get = (el,key) => el.getAttribute('aria-'+key);
  const id = name => {
    if (!name || name.length>256 || /\s/.test(name)) return null;
    const els=document.querySelectorAll('#'+CSS.escape(name));
    return els.length===1 ? els[0] : null;
  };
  const collect = () => {
    const groups=[];
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      if (!visible(list)) continue;
      const headers=[...list.querySelectorAll('[role="tab"]')].filter(h=>h.closest('[role="tablist"]')===list);
      if (!headers.length || headers.length>8) return null;
      const inside=headers.map(h=>list.contains(id(get(h,'controls'))));
      if (inside.some(Boolean) && !inside.every(Boolean)) return null;
      if (tabs !== inside[0]) groups.push({list,headers,modern:false});
    }
    if (!tabs) {
      const sets=new Map();
      for (const h of document.querySelectorAll('button[aria-expanded][aria-controls],[role="button"][aria-expanded][aria-controls]')) {
        const heading=h.parentElement;
        if (!heading?.matches('h1,h2,h3,h4,h5,h6,[role="heading"]') || !visible(h)) continue;
        const list=heading.parentElement;
        if (!list || list===document.body) return null;
        if (!sets.has(list)) sets.set(list,[]);
        sets.get(list).push(h);
      }
      for (const [list,headers] of sets) groups.push({list,headers,modern:true});
    }
    if (groups.length!==1) return null;
    const {list,headers,modern}=groups[0];
    if (!headers.length || headers.length>8 || list.closest('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"]')) return null;
    const rows=[];
    for (const h of headers) {
      const panel=id(get(h,'controls'));
      if (!(h instanceof HTMLElement) || !(panel instanceof HTMLElement) ||
          !visible(h) || panel.contains(h) || h.contains(panel) ||
          (!modern && panel.getAttribute('role')!=='tabpanel') ||
          (modern && (panel.parentElement!==list || !h.id || id(get(panel,'labelledby'))!==h))) return null;
      const btns=h.querySelectorAll('a[href],button,input,select,textarea,[role="button"],[role="link"],[contenteditable]');
      let el=h;
      if (btns.length) {
        if (!tabs || h.localName!=='li' || btns.length!==1 || btns[0].localName!=='a' ||
            btns[0].getAttribute('role')!=='presentation') return null;
        el=btns[0];
      }
      if (!['a','span','div','button','li','h1','h2','h3','h4','h5','h6'].includes(el.localName) ||
          el.form || el.hasAttribute('popovertarget') || el.hasAttribute('commandfor') ||
          el.hasAttribute('download') || el.hasAttribute('target') || el.hasAttribute('ping') ||
          (el.localName==='a' && (el.getAttribute('href')!=='#'+panel.id ||
            el.href!==location.href.split('#')[0]+'#'+panel.id || document.querySelector('base[target]'))) ||
          h.parentElement?.closest('button,a[href],label,summary,[role="button"],[role="link"],[contenteditable]')) return null;
      const name=clean(h.innerText);
      const titled=id(get(h,'labelledby'));
      if (!name || name.length>128 || /[\p{Cc}\p{Cf}]/u.test(name) || clean(el.innerText)!==name ||
          (get(h,'labelledby')!==null && titled!==el) ||
          [h,el].some(n=>get(n,'label')!==null && clean(get(n,'label'))!==name) ||
          rows.some(r=>r.name===name || r.panel===panel)) return null;
      const raw=get(h,modern?'expanded':'selected');
      const active=raw==='true';
      if (!['true','false'].includes(raw) || (!modern && get(h,'expanded')!==null && get(h,'expanded')!==raw) ||
          (get(panel,'hidden')!==null && get(panel,'hidden')!==String(!active)) ||
          visible(panel)!==active || (active && panel.closest('[inert],[hidden],[aria-hidden="true"]'))) return null;
      const busy=active && !!panel.closest('[aria-busy="true"]');
      if (busy && route.within!==name) return null;
      rows.push({panel,h,el,name,active,busy,key:panel.id});
    }
    if (!modern && rows.filter(r=>r.active).length>1 || tabs && !rows.some(r=>r.active)) return null;
    if (route.within && !rows.some(r=>r.name===route.within)) return null;
    return {list,rows,modern};
  };
  const base=collect();
  if (!base) throw Error('No stable panel group');
  let current=base;
  const visited=new Set();
  const mark = group => group.rows.forEach((r,i)=>{ if (r.active) visited.add(i); });
  mark(base);
  const read = () => {
    const next=collect();
    if (!next || next.list!==base.list || base.modern!==next.modern || next.rows.length!==base.rows.length ||
        next.rows.some((r,i)=>['panel','h','el','name','key'].some(k=>r[k]!==base.rows[i][k]))) return null;
    return next;
  };
  const eligible = r => !route.within || r.name===route.within;
  return {
    base,read,
    owns(panel) {
      const live=read();
      return !!live && live.rows.every((r,i)=>r.active===current.rows[i].active) &&
        live.rows.some(r=>r.active && !r.busy && eligible(r) && r.panel===panel);
    },
    choose(find) {
      const live=read();
      if (!live || live.rows.some((r,i)=>r.active!==current.rows[i].active)) return null;
      let selected;
      for (const [index,r] of live.rows.entries()) {
        if (!r.active || !eligible(r)) continue;
        if (r.busy) return undefined;
        const match=find(r.panel);
        if (match===null || match && selected) return null;
        if (match) selected={...match,panel:r.panel,index};
      }
      if (selected) return selected;
      const index=live.rows.findIndex((r,i)=>eligible(r) && !visited.has(i));
      if (index<0) return undefined;
      const {el,h,name,panel}=live.rows[index];
      if (h.matches(':disabled') || h.closest('[disabled],[aria-disabled="true"]') || !visible(el)) return null;
      const target=hit(el,tabs?'tab':'section');
      if (!target) return null;
      target.proof.navigation={name,index,count:live.rows.length};
      return {...target,panel,index};
    },
    confirm(index) {
      const next=read();
      if (!next || !next.rows[index].active || next.rows[index].busy ||
          next.rows.some((r,i)=>i!==index && !current.rows[i].active && r.active)) return null;
      const panel=next.rows[index].panel;
      const box=panel.getBoundingClientRect();
      if (box.width<1 || box.height<1 || box.bottom<=0 || box.right<=0 || box.top>=innerHeight || box.left>=innerWidth) return null;
      return {next,signature:JSON.stringify([next.rows.map(r=>r.active),box.x,box.y,box.width,box.height,
        panel.scrollHeight,panel.scrollWidth,panel.childElementCount])};
    },
    accept(state) { current=state.next; mark(current); }
  };
}`;
