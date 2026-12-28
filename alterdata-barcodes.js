(()=>{
 'use strict';
 const str=v=>String(v??'').trim();
 const valid=v=>/^\d{12,14}$/.test(v)&&!/^0+$/.test(v);
 const digits=v=>{
   let s=str(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/^(?:codigo(?: de barras)?|ean|gtin|upc)\s*[:\-]?\s*/,'');
   if(/^[\d\s.,-]+$/.test(s))return s.replace(/\D/g,'');
   const dict={zero:'0',um:'1',uma:'1',dois:'2',duas:'2',tres:'3',quatro:'4',cinco:'5',seis:'6',sete:'7',oito:'8',nove:'9'};
   const words=s.split(/[\s,.-]+/).filter(Boolean);
   if(words.length&&words.every(w=>/^\d+$/.test(w)||Object.hasOwn(dict,w)))return words.map(w=>dict[w]??w).join('');
   return '';
 };
 function parse(buffer){
   const raw=new TextDecoder('windows-1252').decode(buffer);
   const rows=new Map(), owners=new Map();
   let invalid=0, count=0;
   for(const line of raw.split(/\r?\n/)){
     if(!line.trim())continue;
     if(line.length!==180)throw Error('Layout diferente de 180 caracteres. Nenhum dado foi alterado.');
     const code=line.slice(0,20).trim(), name=line.slice(20,100).trim();
     if(!code||!name)throw Error('Linha sem código principal ou descrição.');
     count++;
     if(!rows.has(code))rows.set(code,new Set());
     for(const start of [120,140,160]){
       const b=line.slice(start,start+20).trim();
       if(!b)continue;
       if(!valid(b)){invalid++;continue;}
       rows.get(code).add(b);
       if(!owners.has(b))owners.set(b,new Set());
       owners.get(b).add(code);
     }
   }
   if(!rows.size||!owners.size)throw Error('O arquivo não contém códigos de barras válidos.');
   return {rows,owners,invalid,count};
 }
 const aliases=p=>Array.isArray(p?.alterdataBarcodes)?p.alterdataBarcodes.map(str).filter(valid):[];
 // Apenas equivalências de códigos de barras; não remova zeros dos códigos internos.
 const canonicalBarcode=v=>{const s=str(v);if(!/^\d{11,32}$/.test(s))return '';const c=s.replace(/^0+/,'');return c.length>=11&&c.length<=14?c:'';};
 const barcodeLabel=p=>aliases(p).join(' / ')||'Não vinculado';
 const emptyPlaceholder=(database,key,p)=>p?.name==='Produto não cadastrado'&&!str(p.altCode)&&!str(p.alterdataCode)&&p.stock==null&&!Object.hasOwn(database.counts||{},key)&&!(database.history||[]).some(h=>str(h.code)===key);
 function exact(query){
   const q=str(query).toLowerCase(), d=digits(q);
   if(!q)return [];
   const entries=Object.entries(db.products||{}), canonical=canonicalBarcode(d);
   const direct=([key,p])=>[p.code,p.altCode,p.alterdataCode].some(x=>str(x).toLowerCase()===q||(d&&str(x)===d))||aliases(p).includes(d);
   const equivalent=canonical?entries.filter(([key,p])=>aliases(p).some(b=>canonicalBarcode(b)===canonical)):[];
   const eqKeys=new Set(equivalent.map(([key])=>key));
   const hits=entries.filter(e=>direct(e)||eqKeys.has(e[0])||(eqKeys.size&&canonical&&[e[0],e[1].code,e[1].altCode,e[1].alterdataCode].some(x=>canonicalBarcode(x)===canonical)));
   // Se forem dois produtos diferentes, retorne ambos; a câmera não registra automaticamente.
   const real=hits.filter(([key,p])=>!emptyPlaceholder(db,key,p));
   return (real.length?real:hits).map(([key,p])=>p);
 }
 function plan(parsed, database){
   const active=database.products||{}, archived=database.archivedProducts||{};
   const ids=new Map(), occupied=new Map();
   const put=(m,id,key)=>{if(!id)return;if(!m.has(id))m.set(id,new Set());m.get(id).add(key)};
   for(const [key,p] of Object.entries(active)){
     for(const id of [key,p.code,p.alterdataCode])put(ids,str(id),key);
     if(!emptyPlaceholder(database,key,p))for(const b of [key,p.code,p.altCode,p.alterdataCode])put(occupied,str(b),key);
   }
   const proposals=new Map(), pending=new Set(), skipped=new Set(), conflicts=new Set();
   let missing=0, archivedCount=0;
   for(const [id,bs] of parsed.rows){
     const keys=ids.get(id);
     if(!keys?.size){
       if(archived[id]||Object.values(archived).some(p=>str(p.alterdataCode)===id||str(p.code)===id))archivedCount++;
       else missing++;
       continue;
     }
     if(keys.size!==1){skipped.add(id);continue;}
     const key=[...keys][0];
     if(proposals.has(key)){skipped.add(id);pending.add(key);continue;}
     proposals.set(key,bs);
   }
   for(const [key,p] of Object.entries(active))if(!proposals.has(key)||pending.has(key))for(const b of aliases(p))put(occupied,b,key);
   const updates=new Map();
   for(const [key,bs] of proposals){
     if(pending.has(key))continue;
     const good=[];
     for(const b of bs){
       if(parsed.owners.get(b).size!==1||[...(occupied.get(b)||[])].some(k=>k!==key)){conflicts.add(b);continue;}
       good.push(b);
     }
     if(good.length)updates.set(key,good.sort());
   }
   return {updates,missing,archivedCount,skipped:skipped.size,conflicts:conflicts.size,invalid:parsed.invalid,codes:[...updates.values()].reduce((n,v)=>n+v.length,0)};
 }
 const app={parse,plan,exact,digits,barcodeLabel,canonicalBarcode};
 window.AlterdataBarcodes=app;
 const originalFind=findProducts;
 findProducts=function(q){
   const hits=exact(q);
   if(hits.length)return hits.slice(0,12);
   const d=digits(q);
   if(d&&d.length>=11)return [];
   return originalFind(q);
 };
 const originalScan=registerScannedCode;
 registerScannedCode=function(v){
   noteScannerSeen();
   const hits=exact(v);
   if(hits.length>1){toast('Código de barras associado a mais de um produto. Pesquise pelo código interno.');return;}
   const c=str(v);
   if(hits.length===1){
     if(digits(c).length>=11&&emptyPlaceholder(db,str(hits[0].code),hits[0])){toast('Código de barras não vinculado. Pesquise pelo nome ou código interno.');return;}
     acceptScannerReading(c,hits[0]);
     return;
   }
   if(digits(c).length>=11){toast('Código de barras não vinculado. Pesquise pelo nome ou código interno.');return;}
   originalScan(v);
 };
 const card=document.createElement('div');
 card.className='card';
 card.innerHTML='<h2>Vincular códigos de barras do Alterdata</h2><p>Complemente o cadastro com o TXT de 180 caracteres (código, descrição, estoque, EAN13, EAN12 e UPC-A). O estoque e a contagem física não serão alterados.</p><p class="muted">Exporte um backup JSON antes. Se usa sincronização, pare os outros aparelhos e sincronize neste aparelho primeiro.</p><input id="barcodeFile" type="file" accept=".txt,text/plain"><div id="barcodeMsg" class="muted" style="margin-top:10px" aria-live="polite"></div><button id="applyBarcodes" class="primary hidden" style="margin-top:10px">Vincular códigos conferidos</button>';
 const area=document.getElementById('importar');
 area.insertBefore(card,area.children[1]||null);
 const input=card.querySelector('#barcodeFile'), msg=card.querySelector('#barcodeMsg'), btn=card.querySelector('#applyBarcodes');
 let parsed=null;
 const summary=p=>p.updates.size.toLocaleString('pt-BR')+' produtos • '+p.codes.toLocaleString('pt-BR')+' códigos de barras. '+p.missing+' produtos não localizados • '+p.archivedCount+' arquivados • '+p.conflicts+' códigos em conflito • '+(p.skipped+p.invalid)+' registros/códigos não vinculados.';
 input.addEventListener('change',async()=>{
   parsed=null;btn.classList.add('hidden');
   try{
     const file=input.files?.[0];if(!file)return;
     parsed=parse(await file.arrayBuffer());
     const p=plan(parsed,db);
     msg.textContent='Prévia: '+summary(p);
     if(p.updates.size)btn.classList.remove('hidden');
     else msg.textContent+=' Nenhum vínculo disponível nesta base.';
   }catch(e){msg.textContent=e.message;}
 });
 btn.onclick=()=>{
   if(!parsed)return;
   const p=plan(parsed,db);
   if(!p.updates.size){msg.textContent='Nenhum código disponível.';return;}
   if(!confirm('Vincular os códigos sem alterar estoque, nomes, quantidades ou histórico? Confirme que o backup está salvo e que os outros aparelhos não estão contando.'))return;
   const previous=db.products;
   const next={...previous};
   for(const [key,codes] of p.updates)next[key]={...previous[key],alterdataBarcodes:codes};
   try{
     db.products=next;
     save();
     msg.textContent='Vínculos salvos neste aparelho: '+summary(p)+' Quantidades e histórico preservados.';
     btn.classList.add('hidden');parsed=null;input.value='';
   }catch(e){
     db.products=previous;
     msg.textContent='Falha ao salvar. Não prossiga; confira o backup e o espaço de armazenamento.';
   }
 };
})();
