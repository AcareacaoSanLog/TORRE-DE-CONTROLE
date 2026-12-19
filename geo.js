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
  // Only unambiguous aliases used by the TXF postal map, never substring matches.
  const aliases=new Map([
    ['ITABATA',['Mucuri','Itabatã']],['ITABATAN',['Mucuri','Itabatã']],
    ['POSTO DA MATA',['Nova Viçosa','Posto da Mata']],['HELVECIA',['Nova Viçosa','Helvécia']],
    ['ARGOLO',['Nova Viçosa','Argolo']],['JUERANA',['Caravelas','Juerana']],
    ['BARCELONA',['Caravelas','Santo Antônio / Barcelona']],['GUARANI',['Prado','Guarani']]
  ]);
  function separate(city='',label='',postalCity='') {
    const alias=aliases.get(norm(city)),postal=aliases.get(norm(postalCity));
    const municipio=alias?.[0] || city;
    const [explicit,bairro]=split(municipio,label);
    const fallback=alias || postal;
    const district=explicit || (fallback && norm(fallback[0])===norm(municipio) ? fallback[1] : '');
    return {city:municipio,district,bairro};
  }
  function predict(mapped,shared,cell,fine) {
    const postal=separate(mapped?.cidade,shared?'':mapped?.bairro);
    const ref=fine || cell;
    const city=ref?.[0]?.[0] || postal.city;
    const same=norm(city)===norm(postal.city);
    return {city,district:ref?.[1]?.[0] || (same?postal.district:''),
      bairro:ref?.[2]?.[0] || (same?postal.bairro:'')};
  }
  function point(cep, lat, lon) {
    const y = Number(String(lat).replace(',','.')), x = Number(String(lon).replace(',','.'));
    if (!(y >= -19 && y <= -16 && x >= -41.5 && x <= -38)) return null;
    const p={ cell: [cep,Math.floor(y*111195/160),Math.floor(x*106000/160)].join(':'),
      id: y.toFixed(5) + ',' + x.toFixed(5) };
    p.quadrant=(Math.floor(y*111195/80)&1)*2+(Math.floor(x*106000/80)&1);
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
  // Compare aliases only in the model. Keep the imported and synced labels intact.
  function canonical(text,city) {
    const key=norm(text).replace(/^BAIRRO (?:D[AO] )?/, '')
      .replace(/^JD /,'JARDIM ').replace(/^RES /,'RESIDENCIAL ')
      .replace(/^STO /,'SANTO ').replace(/^STA /,'SANTA ')
      .replace(/([A-Z])0?(\d+)$/, '$1 $2')
      .replace(/ (I|II|III|IV|V)$/,(_,n)=>' '+['','I','II','III','IV','V'].indexOf(n))
      .replace(/ 0+(\d+)$/, ' $1');
    const place=norm(city);
    if(place==='PRADO' && key==='SAO BRAZ') return 'SAO BRAS';
    if(place==='TEIXEIRA DE FREITAS' && key==='ESTANCIA BIQUINE') return 'ESTANCIA BIQUINI';
    if(place==='MUCURI' && key==='ITABATAN') return 'ITABATA';
    return key;
  }
  function consensus(tags) {
    // A disputed point counts once in the denominator and supports neither side.
    const votes=new Map();
    for(const label of tags.values()) {
      if(label.minimum>label.points.size) return null;
      for(const point of label.points) votes.set(point,votes.has(point)?null:label);
    }
    const counts=new Map();
    for(const label of votes.values()) if(label) counts.set(label,(counts.get(label)||0)+1);
    for(const [label,count] of counts) {
      const percent=Math.floor(100*count/votes.size);
      if(count>=3 && percent>=70) return {text:label.text,count,total:votes.size,percent,
        tier:percent>=95?'high':percent>=85?'check':'review'};
    }
    return null;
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
      const areas=new Map(),cells={},conflicts=new Set(),covered=new Set(),ratings=new Map(),disputed=new Map();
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
          const k=i ? canonical(text,municipio) : norm(text), tags=fields[i];
          if (!tags.has(k)) tags.set(k,{text,points:new Set(),minimum:0});
          const label=tags.get(k);
          if(norm(text)===k) label.text=text;
          // A base antiga não contém IDs: nunca somar seu total aos mesmos pontos.
          label.minimum=Math.max(label.minimum,seed[i]);
          for (const p of e.points) label.points.add(p);
        });
      }
      for(const [area,fields] of areas) {
        if(fields.some(tags=>tags.size>1)) disputed.set(area,fields.map(tags=>tags.size>1));
        if(fields[0].size===1 && fields[1].size<=1 && fields[2].size>1) {
          const rating=consensus(fields[2]);
          if(rating) ratings.set(area,{...rating,city:fields[0].keys().next().value,district:fields[1].keys().next().value});
        }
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
      return {cells,conflicts,covered,ratings,disputed};
    }
    return {entries,add,diff,model};
  }

  function safeLabel(label) {
    return !/\b(RUA|AVENIDA|TRAVESSA|ESTRADA|RODOVIA|CASA|APTO|BLOCO|QUADRA|LOTE|NUMERO|FRENTE|ATRAS|PERTO|PROXIM[OA]|DEPOIS|ESQUINA|LADO|FUNDOS|TELEFONE|CONTATO|CLIENTE|ENTREGAR|CPF|REFERENCIA|MORADOR|DESTINATARIO)\b/.test(norm(label));
  }
  function observation(p,x,area=p.cell) {
    if(!x?.city || !x?.bairro || !/^[\p{L} .'-]{2,64}$/u.test(x.city)) return;
    const {city,district:d,bairro:b}=separate(x.city,x.bairro);
    const safe=b && /^[\p{L}0-9 .'-]{2,48}$/u.test(b) && !/\d{4}|^BR\d/i.test(b) && safeLabel(b) ? b : '';
    if(d || safe) return {area,municipio:city,distrito:d,bairro:safe,evidencia:'p:'+p.token};
  }
  const quadrant=q=>Number.isInteger(q) && q>=0 && q<4 ? q : undefined;
  // Old 160 m evidence never implies a quadrant. Only an original ZIP can teach one.
  function fineGrid(base,history) {
    const groups=new Map();
    function register(parent,key) {
      if(!groups.has(parent)) groups.set(parent,new Set());
      groups.get(parent).add(key);
    }
    for(const {fields:{area}} of history.entries.values()) {
      const parent=area.slice(0,-2);
      if(base?.conflicts.has(parent)) register(parent,area);
    }
    function add(p) {
      if(!base?.conflicts.has(p?.cell)) return;
      const key=quadrant(p.quadrant)===undefined ? null : p.cell+':'+p.quadrant;
      register(p.cell,key);
      return key;
    }
    function evaluate() {
      const model=history.model(),hits=new Map();
      let complete=0,partial=0,mixed=0,insufficient=0;
      for(const [parent,keys] of groups) {
        if(keys.size===1 && keys.has(null)) continue;
        const fields=base.disputed.get(parent);
        let ok=0,conflict=false;
        for(const key of keys) {
          if(!key) continue;
          const cell=model.cells[key];
          if(model.conflicts.has(key)) { conflict=true; continue; }
          if(!cell || fields.some((needed,i)=>needed && !cell[i])) continue;
          hits.set(key,cell);
          ok++;
        }
        if(ok===keys.size && ok>=2 && fields.some((needed,i)=>needed &&
          new Set([...keys].map(k=>canonical(hits.get(k)[i][0],hits.get(k)[0][0]))).size>1)) complete++;
        else if(ok) partial++;
        if(conflict) mixed++;
        else if(ok<keys.size) insufficient++;
      }
      return {hits,complete,partial,mixed,insufficient};
    }
    return {add,evaluate};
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
        const record=observation(p,x);
        if(record) s.local.add(record);
      }
    }
    async function persist(s) {
      if(!active(s)) return;
      base=s.local.model();
      // Recheck after remote merges: another station can reveal a new conflict.
      for(const row of state.rows) {
        const p=row.__geoPoint;
        if(!p?.token || quadrant(p.quadrant)===undefined || !base.conflicts.has(p.cell)) continue;
        const record=observation(p,state.trackingLocationRegistry[trackingLocationKey(row.tracking)],p.cell+':'+p.quadrant);
        if(record) s.fine.local.add(record);
      }
      if (document.querySelector('#cities.active')) refresh();
      try {
        await Promise.all([s,s.fine].map(layer=>store(layer.key,'put',layer.local.diff())));
        s.failedLocal=false;
      } catch { s.failedLocal=true; }
    }
    async function syncLayer(s,layer) {
        // Releitura com sobreposição para inserções concorrentes; a carga inicial é completa.
        let cursor=Math.max(0,layer.cursor-500), changed=false;
        while(active(s)) {
          const {data,error}=await deadline(signal=>client.from(layer.table)
            .select('id,area,municipio,distrito,bairro,evidencia').gt('id',cursor)
            .order('id').limit(500).abortSignal(signal));
          if(error) throw error;
          if(!active(s)) return;
          if(!data.length) break;
          for(const record of data) {
            layer.remote.add(record);
            layer.local.add(record);
            if(record.id>layer.cursor) changed=true;
          }
          const last=Number(data[data.length-1].id);
          if(last<=cursor) throw Error('Paginação inválida');
          cursor=last;
        }
        if(!active(s)) return;
        if(changed) { await persist(s); layer.cursor=cursor; }
        const changes=layer.local.diff(layer.remote);
        for(let i=0;i<changes.length;i+=200) {
          if(!active(s)) return;
          const part=changes.slice(i,i+200);
          status(s,'Sincronizando '+number(i)+' de '+number(changes.length)+' registros…');
          const {error}=await deadline(signal=>client.from(layer.table).upsert(part,{
            onConflict:'area,municipio,distrito,bairro,evidencia',ignoreDuplicates:true
          }).abortSignal(signal));
          if(error) throw error;
          part.forEach(layer.remote.add);
        }
    }
    async function cloud(s) {
      if (!active(s) || s.running) return;
      s.running=true;
      try {
        status(s,'Sincronizando referências…');
        await syncLayer(s,s);
        if(!active(s)) return;
        await syncLayer(s,s.fine);
        if(!active(s)) return;
        s.retry=0;
        status(s,s.failedLocal?'Nuvem sincronizada. Cache local indisponível.':'Referências sincronizadas.');
      } catch(error) {
        if(!active(s)) return;
        status(s,(s.failedLocal?'Sem cópia local. Não feche a aba. ':'Sincronização pendente. ')+
          (/PGRST205|42P01/.test(error?.code)?'Confira as tabelas de 160 m e 80 m no Supabase.':'Tente sincronizar novamente.'));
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
      const layer=(table,key)=>({table,key:key+account,local:ledger(sharedCeps),remote:ledger(sharedCeps),cursor:0});
      const s=session={...layer(table,'geo-ledger-v1:'),fine:layer(table+'_80','geo-ledger-80-v1:'),retry:0};
      const legacy='geo-160-v1:'+account;
      s.queue=(async()=>{
        try {
          const [previous,saved,fine]=await Promise.all([store(legacy,'get'),store(s.key,'get'),store(s.fine.key,'get')]);
          if(!active(s)) return;
          if(valid(previous)) seedRecords(previous).forEach(s.local.add);
          if(Array.isArray(saved)) saved.forEach(s.local.add);
          if(Array.isArray(fine)) fine.forEach(s.fine.local.add);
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
        if(seed?.format==='txf-history-v1') {
          seed.coarse.forEach(s.local.add);
          seed.fine.forEach(s.fine.local.add);
        } else if(seed) seedRecords(seed).forEach(s.local.add);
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
            cells[row.__txfRowId] = [row.__geoPoint.cell,row.__geoPoint.token,row.__geoPoint.quadrant];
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
        const [cached,token,q]=Array.isArray(item)?item:[item];
        const cep=cepOf(row);
        const cell=areaCode(row.geo160,cep) || areaCode(cached,cep);
        row.__geoPoint=cell ? {cell,token:cached===cell?token:undefined,
          quadrant:quadrant(row.geo80) ?? (cached===cell?quadrant(q):undefined)} : null;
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
      el('Fine').textContent='';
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
      const forecast=el('Filter').value==='forecast';
      const titles=el('Rows').closest('table').tHead.rows[0].cells;
      titles[2].textContent=forecast?'Município previsto':'Município';
      titles[3].textContent=forecast?'Distrito previsto':'Distrito informado';
      titles[4].textContent=forecast?'Bairro previsto':'Bairro informado';
      titles[5].textContent=forecast?'Município XPT':'Distrito sugerido';
      titles[6].textContent=forecast?'Distrito / bairro XPT':'Bairro sugerido';
      el('Rows').innerHTML = result.map(r => {
        if(forecast) {
          const x=r.xpt,p=r.forecast;
          return '<tr>'+[r.br,r.cep.slice(0,5)+'-'+r.cep.slice(5),p.city,p.district,p.bairro,x.city,
            [x.district,x.bairro].filter(Boolean).join(' / '),r.origin]
            .map(v=>'<td>'+html(v || '–')+'</td>').join('')+'</tr>';
        }
        const g = r.guess;
        const fine=el('Filter').value==='fine' && r.fine;
        const score=r.rating;
        const evidence = fine ? '80 m · '+fine.count+' pontos' : score ? ({high:'Alta confiança',check:'Conferir',review:'Revisar'}[score.tier]+
          ' · '+score.percent+'% ('+score.count+'/'+score.total+' pontos)') :
          r.conflict ? 'Revisar divergência' : g ? number(g.count)+' pontos' : r.label ? 'Informado' : r.point ? 'Sem consenso' : 'Sem coordenadas';
        return '<tr>'+[r.br,r.cep.slice(0,5)+'-'+r.cep.slice(5),r.city || g?.city || fine?.city,r.district,r.label,fine?fine.district:g?.district,fine?fine.bairro:score?.text || g?.bairro,evidence]
          .map(v=>'<td>'+html(v || '–')+'</td>').join('')+'</tr>';
      }).join('') || '<tr><td colspan="8">Nenhuma BR nesta seleção.</td></tr>';
      el('Page').textContent = number(filtered.length)+' BRs · Página '+(page+1)+' de '+Math.max(1,Math.ceil(filtered.length/50));
      el('Prev').disabled = !page;
      el('Next').disabled = start+50>=filtered.length;
    }
    function filter() {
      const kind = el('Filter').value, q = norm(el('Search').value).replaceAll(' ','');
      filtered = rows.filter(r => (kind==='all' || kind==='forecast' || (kind==='direct' ? r.label || r.district : kind==='guess' ? r.guess || r.rating :
        kind==='fine' ? r.fine : kind==='pending' ? r.conflict && !r.rating : r.kind===kind || r.rating?.tier===kind)) && r.search.includes(q));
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
      const grid=fineGrid(base,session.fine.local);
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
        const original=clean(xpt?.bairro)||clean(raw(row,'bairro'));
        const loc=separate(clean(xpt?.city)||clean(raw(row,'city')),original);
        const r = { br,cep,point:row.__geoPoint?.cell?.startsWith(cep+':') ? row.__geoPoint : null,
          city:loc.city,district:loc.district,label:loc.district?loc.bairro:original,
          xpt:separate(clean(xpt?.city),clean(xpt?.bairro)) };
        if (r.point) points++;
        r.conflict=base?.conflicts.has(r.point?.cell);
        if(r.conflict) r.key80=grid.add(r.point);
        r.guess = suggest(model,{...r,label:original});
        r.rating=base?.ratings.get(r.point?.cell);
        if(r.rating) {
          const district=r.district;
          if((r.city && norm(r.city)!==r.rating.city) || (district && canonical(district,r.city)!==r.rating.district)) r.rating=null;
        }
        if (r.guess || r.rating) guesses++;
        r.kind = r.conflict ? 'conflict' : r.guess ? 'guess' : r.label ? 'direct' : r.point ? 'missing' : 'invalid';
        r.search = norm([br,cep,r.city,r.district,r.label,r.guess?.city,r.guess?.district,r.guess?.bairro,r.rating?.text].join(' ')).replaceAll(' ','');
        next.push(r);
      }
      const result=grid.evaluate();
      for(const r of next) {
        const cell=result.hits.get(r.key80);
        const coarse=model[r.point?.cell];
        r.forecast=predict(window.TXF_CEP_MAP?.[r.cep],true,coarse,cell);
        r.origin=cell?'80 m + CEP':coarse?'160 m + CEP':'CEP';
        r.search+=norm([r.forecast.city,r.forecast.district,r.forecast.bairro].join(' ')).replaceAll(' ','');
        if(!cell || (r.city && norm(r.city)!==norm(cell[0][0]))) continue;
        const district=r.district;
        if(district && cell[1] && norm(district)!==norm(cell[1][0])) continue;
        r.fine={city:cell[0][0],district:cell[1]?.[0],bairro:cell[2]?.[0],
          count:Math.min(cell[1]?.[1]||Infinity,cell[2]?.[1]||Infinity)};
      }
      el('Fine').textContent = result.hits.size || result.mixed || result.insufficient ?
        'Histórico de 80 m · '+result.complete+' áreas resolvidas · '+result.partial+' parciais · '+result.hits.size+' subdivisões com consenso' :
        base?.conflicts.size ? 'Sem dados de 80 m. Importe o ZIP original e o rastreio com bairros.' : '';
      rows=next;
      el('Base').textContent = number(cells.length)+' áreas · '+mapped+' de '+sharedCeps.size+
        ' CEPs com referência · '+(sharedCeps.size-mapped)+' pendentes · '+number(base?.conflicts.size || 0)+' áreas divergentes ('+
        number(base?.ratings.size || 0)+' com bairro predominante)';
      el('Progress').value=mapped;
      el('Total').textContent = number(guesses)+' com sugestão · '+number(points)+' com área identificada · '+number(rows.length)+' BRs';
      el('Message').textContent = notice || (rows.length && !points ?
        'Esta expectativa não tem áreas salvas. Importe o ZIP com latitude e longitude e aguarde a confirmação da nuvem.' :
        'Estimativas para conferência. Não alteram endereços, rotas ou indicadores.');
      filter();
    }
    function include(data) {
      if (!account || account!==owner()) return;
      if(data?.format==='txf-history-v1') {
        const ok=(list,fine)=>Array.isArray(list) && list.length>0 && list.length<=25000 && list.every(row=>{
          if(!row || typeof row.area!=='string' || !sharedCeps.has(row.area.slice(0,8))) return false;
          const parent=fine?row.area.slice(0,-2):row.area;
          return (!fine || /:[0-3]$/.test(row.area)) && areaCode(parent,parent.slice(0,8)) &&
            ['municipio','distrito','bairro','evidencia'].every(k=>typeof row[k]==='string') &&
            /^[\p{L} .'-]{2,64}$/u.test(row.municipio) && /^[\p{L}0-9 ./'-]{0,64}$/u.test(row.distrito) &&
            /^[\p{L}0-9 .'-]{0,48}$/u.test(row.bairro) && (row.distrito || row.bairro) &&
            safeLabel(row.bairro) && /^p:([0-9a-f]{8}){1,32}$/.test(row.evidencia);
        });
        if(!ok(data.coarse,false) || !ok(data.fine,true)) throw Error();
        update(data);
        return;
      }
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
        if (file.size>6500000) throw Error();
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
  window.TxfGeo = { point, areaCode, split, train, suggest, norm, mount, ledger, seedRecords, fineGrid, quadrant, separate, predict, observation, canonical };
})();
