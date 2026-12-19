(() => {
  'use strict';
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
  const districts = {
    MUCURI: [['Itabatã','ITABATAN?'],['Aroeira','AROEIRA|ARUEIRA']],
    CARAVELAS: [['Juerana'],['Rancho Alegre'],['Taquari'],['Santo Antônio / Barcelona','(?:(?:SANTO|STO|S) ANTONIO )?BARCELONA'],['Ponta de Areia'],['Barra de Caravelas']],
    'MEDEIROS NETO': [['Nova Lídice','(?:NOVA|N) LIDICE'],['Juracitaba'],['Itupeva']],
    ALCOBACA: [['São José','SAO JOSE(?: DE ALCOBACA)?'],['Canta Galo','CANTA ?GALO']],
    'NOVA VICOSA': [['Posto da Mata','POSTO (?:DA )?MATA'],['Argolo'],['Helvécia']],
    PRADO: [['Guarani','GUARANI|GUARANY'],['Cumuruxatiba'],['Guaratiba']],
    ITANHEM: [['Ibirajá']]
  };
  for (const rules of Object.values(districts)) for (const rule of rules) {
    rule[1] = new RegExp('\\b(?:' + (rule[1] || norm(rule[0])) + ')\\b');
  }
  function split(city, label) {
    const name = norm(city), raw = norm(label);
    const hits = (districts[name] || []).filter(([,re]) => re.test(raw));
    if (hits.length > 1) return ['',''];
    const [district, pattern] = hits[0] || [''];
    const rest = district ? raw.replace(pattern,' ').trim().replace(/^(?:DISTRITO|POVOADO|BAIRRO)(?: DE| DA| DO)?(?: |$)| (?:DO|DA|DE)$/g,'').trim() : raw;
    if (!rest || rest === name || rest.length > 48 || /^(?:SEM BAIRRO|RUA|R|AV|AVENIDA|TRAVESSA|ESTRADA|RODOVIA|NAO SEI|NULL|VAZIO|DISTRITO|BAIRRO|CEP GERAL|ZONA RURAL)\b|\d{5}/.test(rest)) return [district,''];
    return [district,district ? rest.toLowerCase().replace(/\b[a-z]/g,c=>c.toUpperCase()) : label.trim()];
  }
  function point(cep, lat, lon) {
    const y = Number(String(lat).replace(',','.')), x = Number(String(lon).replace(',','.'));
    if (!(y >= -19 && y <= -16 && x >= -41.5 && x <= -38)) return null;
    const p={ cell: [cep,Math.floor(y*111195/160),Math.floor(x*106000/160)].join(':'),
      id: y.toFixed(5) + ',' + x.toFixed(5) };
    p.token=tokenOf(p);
    return p;
  }
  // Only the grid cell can travel with a package. Point IDs and learning tokens stay local.
  function areaCode(cell,cep) {
    if(typeof cell!=='string' || !/^(?:\d{8})?:-\d{5}:-\d{5}$/.test(cell)) return undefined;
    const [prefix,y,x]=cell.split(':');
    if(prefix!==cep || +y<Math.floor(-19*111195/160) || +y>Math.floor(-16*111195/160) ||
        +x<Math.floor(-41.5*106000/160) || +x>Math.floor(-38*106000/160)) return undefined;
    return cell;
  }
  // Different BRs at one coordinate count once. Never add today's counts to yesterday's.
  function train(rows) {
    const groups = new Map();
    for (const r of rows) {
      if (!r.point || !r.city || !r.label) continue;
      const { cell, id } = r.point;
      if (!groups.has(cell)) groups.set(cell, [new Map(),new Map(),new Map()]);
      const fields = groups.get(cell);
      [r.city,...split(r.city,r.label)].forEach((text,i) => {
        if (!text) return;
        const k = norm(text);
        if (!fields[i].has(k)) fields[i].set(k,{ text, points:new Set() });
        fields[i].get(k).points.add(id);
      });
    }
    const model = {};
    for (const [cell,fields] of groups) {
      const result = fields.map(tags => {
        if (tags.size > 1) return false;
        const item = tags.values().next().value;
        return item?.points.size >= 3 ? [item.text,item.points.size] : null;
      });
      if (result[0] && (result[1] || result[2])) model[cell] = result;
    }
    return model;
  }
  function suggest(model,r) {
    const hit = model[r.point?.cell];
    if (!hit || (r.city && norm(hit[0][0]) !== norm(r.city))) return null;
    const [district,bairro] = split(r.city,r.label);
    if (district && hit[1] && norm(district) !== norm(hit[1][0])) return null;
    const d = !district && hit[1], b = !bairro && hit[2];
    if (!d && !b) return null;
    return {city:hit[0][0],district:d?.[0] || '',bairro:b?.[0] || '',count:Math.min(d?.[1] || Infinity,b?.[1] || Infinity)};
  }
  // Identificador de deduplicação local à área. Não é uma contagem de pacotes.
  function tokenOf(p) {
    let hash=2166136261;
    for (const c of p.cell+'|'+p.id) hash=Math.imul(hash^c.charCodeAt(0),16777619);
    return (hash>>>0).toString(16).padStart(8,'0');
  }
  function seedRecords(data) {
    return Object.entries(data.cells).map(([area,[city,d,b]])=>({
      area,municipio:city[0],distrito:d?.[0]||'',bairro:b?.[0]||'',
      evidencia:'s:' + (d?.[1]||0) + ':' + (b?.[1]||0)
    }));
  }
  function ledger(shared) {
    const entries=new Map();
    function add({area,municipio,distrito,bairro,evidencia}) {
      if (!shared.has(area.slice(0,8)) || (!distrito && !bairro)) return;
      const key=JSON.stringify([area,municipio,distrito,bairro]);
      let e=entries.get(key);
      if (!e) {
        e={fields:{area,municipio,distrito,bairro},seeds:new Set(),points:new Set()};
        entries.set(key,e);
      }
      if (evidencia.startsWith('s:')) e.seeds.add(evidencia);
      else for(let i=2;i<evidencia.length;i+=8) e.points.add(evidencia.slice(i,i+8));
    }
    function diff(remote) {
      const records=[];
      for (const [key,e] of entries) {
        const prior=remote?.entries.get(key);
        for (const evidencia of e.seeds) if (!prior?.seeds.has(evidencia)) records.push({...e.fields,evidencia});
        const fresh=[...e.points].filter(p=>!prior?.points.has(p)).sort();
        for(let i=0;i<fresh.length;i+=32) records.push({...e.fields,evidencia:'p:'+fresh.slice(i,i+32).join('')});
      }
      return records;
    }
    function model() {
      const areas=new Map(),cells={},conflicts=new Set(),covered=new Set();
      for (const e of entries.values()) {
        const {area,municipio,distrito,bairro}=e.fields;
        if (!areas.has(area)) areas.set(area,[new Map(),new Map(),new Map()]);
        const fields=areas.get(area);
        const seed=[0,0,0];
        for (const item of e.seeds) {
          const [,d,b]=item.split(':').map(Number);
          seed[0]=Math.max(seed[0],d,b);
          seed[1]=Math.max(seed[1],d);
          seed[2]=Math.max(seed[2],b);
        }
        [municipio,distrito,bairro].forEach((text,i)=>{
          if (!text) return;
          const k=norm(text), tags=fields[i];
          if (!tags.has(k)) tags.set(k,{text,points:new Set(),minimum:0});
          const label=tags.get(k);
          // A base antiga não contém IDs: nunca somar seu total aos mesmos pontos.
          label.minimum=Math.max(label.minimum,seed[i]);
          for (const p of e.points) label.points.add(p);
        });
      }
      for(const [area,fields] of areas) {
        const result=fields.map((tags,i)=>{
          if (tags.size>1) conflicts.add(area);
          let winner=null;
          for (const label of tags.values()) {
            const count=Math.max(label.points.size,label.minimum);
            if (count>=3) {
              if(i && (label.minimum>=3 || (tags.size===1 && fields[0].size===1))) covered.add(area);
              winner=[label.text,count];
            }
          }
          return tags.size===1 ? winner : null;
        });
        if(result[0] && (result[1]||result[2])) cells[area]=result;
      }
      return {cells,conflicts,covered};
    }
    return {entries,add,diff,model};
  }

  function mount({state,sharedCeps,raw,cepOf,trackingLocationKey,html,number,owner,store,client,deadline}) {
    const el = name => document.getElementById('geo'+name);
    if (!el('Panel')) return;
    let base = null, account = '', rows = [], filtered = [], page = 0, revision = 0, notice = '';
    let session=null;
    const table='dashboard_geo_references';
    const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
    const active=s=>s===session && account===owner() && !!account;
    function status(s,text) {
      if (active(s)) el('Sync').textContent=text;
    }
    async function learn(s,source,registry) {
      for(let i=0;i<source.length;i++) {
        if (i%800===0) { await pause(); if(!active(s)) return; }
        const row=source[i],p=row.__geoPoint;
        if(!p?.token || !sharedCeps.has(p.cell.slice(0,8))) continue;
        const x=registry[trackingLocationKey(row.tracking)];
        if(!x?.city || !x?.bairro || !/^[\p{L} .'-]{2,64}$/u.test(x.city)) continue;
        const [d,b]=split(x.city,x.bairro);
        const safe=b && /^[\p{L}0-9 .'-]{2,48}$/u.test(b) && !/\d{4}|^BR\d/i.test(b) ? b : '';
        if(!d && !safe) continue;
        s.local.add({area:p.cell,municipio:x.city,distrito:d,bairro:safe,evidencia:'p:'+p.token});
      }
    }
    async function persist(s) {
      if(!active(s)) return;
      base=s.local.model();
      if (document.querySelector('#cities.active')) refresh();
      try {
        await store(s.key,'put',s.local.diff());
        s.failedLocal=false;
      } catch { s.failedLocal=true; }
    }
    async function cloud(s) {
      if (!active(s) || s.running) return;
      s.running=true;
      try {
        status(s,'Sincronizando referências…');
        // Releitura com sobreposição para inserções concorrentes; a carga inicial é completa.
        let cursor=Math.max(0,s.cursor-500), changed=false;
        while(active(s)) {
          const {data,error}=await deadline(signal=>client.from(table)
            .select('id,area,municipio,distrito,bairro,evidencia').gt('id',cursor)
            .order('id').limit(500).abortSignal(signal));
          if(error) throw error;
          if(!active(s)) return;
          if(!data.length) break;
          for(const record of data) {
            s.remote.add(record);
            s.local.add(record);
            if(record.id>s.cursor) changed=true;
          }
          const last=Number(data[data.length-1].id);
          if(last<=cursor) throw Error('Paginação inválida');
          cursor=last;
        }
        if(!active(s)) return;
        if(changed) { await persist(s); s.cursor=cursor; }
        const changes=s.local.diff(s.remote);
        for(let i=0;i<changes.length;i+=200) {
          if(!active(s)) return;
          const part=changes.slice(i,i+200);
          status(s,'Sincronizando '+number(i)+' de '+number(changes.length)+' registros…');
          const {error}=await deadline(signal=>client.from(table).upsert(part,{
            onConflict:'area,municipio,distrito,bairro,evidencia',ignoreDuplicates:true
          }).abortSignal(signal));
          if(error) throw error;
          part.forEach(s.remote.add);
        }
        s.retry=0;
        status(s,s.failedLocal?'Nuvem sincronizada. Cache local indisponível.':'Referências sincronizadas.');
      } catch(error) {
        if(!active(s)) return;
        status(s,(s.failedLocal?'Sem cópia local. Não feche a aba. ':'Sincronização pendente. ')+
          (/PGRST205|42P01/.test(error?.code)?'Execute o SQL geográfico no Supabase.':'Tente sincronizar novamente.'));
        if(s.retry<3) s.timer=setTimeout(()=>cloud(s),[5000,15000,60000][s.retry++]);
      } finally {
        s.running=false;
        if(active(s) && s.again) { s.again=false; cloud(s); }
      }
    }
    function start() {
      if(!owner()) return;
      if(account===owner() && session) return session;
      reset();
      account=owner();
      const s=session={key:'geo-ledger-v1:'+account,local:ledger(sharedCeps),remote:ledger(sharedCeps),cursor:0,retry:0};
      const legacy='geo-160-v1:'+account;
      s.queue=(async()=>{
        try {
          const [previous,saved]=await Promise.all([store(legacy,'get'),store(s.key,'get')]);
          if(!active(s)) return;
          if(valid(previous)) seedRecords(previous).forEach(s.local.add);
          if(Array.isArray(saved)) saved.forEach(s.local.add);
        } catch { s.failedLocal=true; }
        if(!active(s)) return;
        await persist(s);
        if(active(s)) cloud(s);
      })();
      return s;
    }
    function update(seed) {
      const s=start();
      if(!s) return;
      status(s,'Conferindo novas referências…');
      const source=state.rows,registry=state.trackingLocationRegistry;
      s.queue=s.queue.then(async()=>{
        if(!active(s)) return;
        status(s,'Conferindo novas referências…');
        if(seed) seedRecords(seed).forEach(s.local.add);
        else await learn(s,source,registry);
        await persist(s);
        if(!active(s)) return;
        clearTimeout(s.timer);
        if(s.running) s.again=true;
        else cloud(s);
      }).catch(()=>status(s,'Falha na conferência geográfica. Tente sincronizar novamente.'));
    }
    window.addEventListener('online',()=>{if(session) cloud(session);});
    const sessionKey = 'txf-geo-grid-tab-v1';
    // Bind a coarse cell to the existing random row ID, not to a tracking number.
    function rememberAreas() {
      if (!owner()) return;
      try {
        sessionStorage.removeItem(sessionKey);
        const cells = {};
        for (const row of state.rows) {
          if (row.__geoPoint && /^txf-\d+-\d+-[a-z0-9]+$/.test(row.__txfRowId)) {
            cells[row.__txfRowId] = [row.__geoPoint.cell,row.__geoPoint.token];
          }
        }
        sessionStorage.setItem(sessionKey, JSON.stringify({owner:owner(),at:state.importedAt,cells}));
      } catch { console.warn('Cache de áreas indisponível. Aguarde a confirmação da nuvem.'); }
    }
    function recallAreas() {
      let local=null;
      try {
        const saved=JSON.parse(sessionStorage.getItem(sessionKey)||'null');
        if (saved && saved.owner===owner() && saved.at===state.importedAt) local=saved.cells;
      } catch {}
      for (const row of state.rows) {
        const item=local?.[row.__txfRowId];
        const [cached,token]=Array.isArray(item)?item:[item];
        const cep=cepOf(row);
        const cell=areaCode(row.geo160,cep) || areaCode(cached,cep);
        row.__geoPoint=cell ? {cell,token:cached===cell ? token : undefined} : null;
      }
    }
    const valid = data => {
      if (data?.format !== 'txf-geo-160-v1' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !data.cells) return false;
      const cells = Object.entries(data.cells);
      return cells.length && cells.length <= 30000 && cells.every(([k,fields]) =>
        /^\d{8}:-\d{5}:-\d{5}$/.test(k) && sharedCeps.has(k.slice(0,8)) &&
        Array.isArray(fields) && fields.length === 3 && fields[0] && (fields[1] || fields[2]) &&
        fields.every(f => f === false || f === null || (Array.isArray(f) && f.length === 2 &&
          typeof f[0] === 'string' && f[0].length <= 64 && Number.isSafeInteger(f[1]) && f[1]>=3)));
    };
    function clearRows() {
      revision++;
      rows = []; filtered = []; page = 0;
      el('Rows').textContent = el('Message').textContent = el('Total').textContent = el('Page').textContent = '';
      el('Search').value = '';
      el('Filter').value = 'all';
    }
    function reset(logout=false) {
      clearTimeout(session?.timer);
      session=null;
      el('Sync').textContent='';
      if (logout) {
        try { sessionStorage.removeItem(sessionKey); } catch {}
      }
      clearRows();
      account = notice = '';
      base = null;
      el('Base').textContent = '';
    }
    function draw() {
      const start = page*50;
      const result = filtered.slice(start,start+50);
      el('Rows').innerHTML = result.map(r => {
        const g = r.guess;
        const evidence = r.conflict ? 'Revisar divergência' : g ? number(g.count)+' pontos' : r.label ? 'Informado' : r.point ? 'Sem consenso' : 'Sem coordenadas';
        return '<tr>'+[r.br,r.cep.slice(0,5)+'-'+r.cep.slice(5),r.city || g?.city,r.label,g?.district,g?.bairro,evidence]
          .map(v=>'<td>'+html(v || '–')+'</td>').join('')+'</tr>';
      }).join('') || '<tr><td colspan="7">Nenhuma BR nesta seleção.</td></tr>';
      el('Page').textContent = number(filtered.length)+' BRs · Página '+(page+1)+' de '+Math.max(1,Math.ceil(filtered.length/50));
      el('Prev').disabled = !page;
      el('Next').disabled = start+50>=filtered.length;
    }
    function filter() {
      const kind = el('Filter').value, q = norm(el('Search').value).replaceAll(' ','');
      filtered = rows.filter(r => (kind==='all' || (kind==='direct' ? r.label : r.kind===kind)) && r.search.includes(q));
      page=0;
      draw();
    }
    async function refresh() {
      if (!owner()) return;
      start();
      const token = ++revision;
      const active = () => token === revision && account === owner();
      if (!active()) return;
      const cells = [...(base?.covered || [])];
      const mapped=new Set(cells.map(k=>k.slice(0,8))).size;
      const next = [];
      let guesses=0, points=0;
      const model=base?.cells || {};
      for (let i=0;i<state.rows.length;i++) {
        if (i && i%1500===0) {
          await new Promise(resolve=>setTimeout(resolve,0));
          if (!active()) return;
        }
        const row = state.rows[i], cep = cepOf(row);
        if (!sharedCeps.has(cep)) continue;
        const br = trackingLocationKey(raw(row,'tracking'));
        const xpt = state.trackingLocationRegistry[br];
        const clean = v => /^(?:SEM BAIRRO|SEM CIDADE|VAZIO|NULL)$/.test(norm(v)) ? '' : v || '';
        const r = { br,cep,point:row.__geoPoint?.cell?.startsWith(cep+':') ? row.__geoPoint : null,
          city:clean(xpt?.city)||clean(raw(row,'city')),label:clean(xpt?.bairro)||clean(raw(row,'bairro')) };
        if (r.point) points++;
        r.conflict=base?.conflicts.has(r.point?.cell);
        r.guess = suggest(model,r);
        if (r.guess) guesses++;
        r.kind = r.conflict ? 'conflict' : r.guess ? 'guess' : r.label ? 'direct' : r.point ? 'missing' : 'invalid';
        r.search = norm([br,cep,r.city,r.label,r.guess?.city,r.guess?.district,r.guess?.bairro].join(' ')).replaceAll(' ','');
        next.push(r);
      }
      rows=next;
      el('Base').textContent = number(cells.length)+' áreas · '+mapped+' de '+sharedCeps.size+
        ' CEPs com referência · '+(sharedCeps.size-mapped)+' pendentes · '+number(base?.conflicts.size || 0)+' áreas divergentes';
      el('Progress').value=mapped;
      el('Total').textContent = number(guesses)+' com sugestão · '+number(points)+' com área identificada · '+number(rows.length)+' BRs';
      el('Message').textContent = notice || (rows.length && !points ?
        'Esta expectativa não tem áreas salvas. Importe o ZIP com latitude e longitude e aguarde a confirmação da nuvem.' :
        'Estimativas para conferência. Não alteram endereços, rotas ou indicadores.');
      filter();
    }
    function include(data) {
      if (!account || account!==owner()) return;
      if (!valid(data)) {
        el('Message').textContent='Referência inválida ou sem áreas com consenso. A base anterior foi mantida.';
        return;
      }
      update(data);
    }
    el('Load').onclick=()=>el('File').click();
    el('File').onchange=async event=>{
      const file=event.target.files[0],user=account;
      event.target.value='';
      if (!file) return;
      try {
        if (file.size>3000000) throw Error();
        const data=JSON.parse(await file.text());
        if (user===owner()) include(data);
      } catch { el('Message').textContent='Arquivo inválido. Escolha a referência geográfica em JSON.'; }
    };
    el('Learn').onclick=()=>update();
    el('Filter').onchange=el('Search').oninput=filter;
    el('Prev').onclick=()=>{if(page){page--;draw();}};
    el('Next').onclick=()=>{if((page+1)*50<filtered.length){page++;draw();}};
    return {reset,clearRows,refresh,rememberAreas,recallAreas,start,update};
  }
  window.TxfGeo = { point, areaCode, split, train, suggest, norm, mount, ledger, seedRecords };
})();
