const http = require('http');
const fs = require('fs');
const path = require('path');
const { dataISO, ensureDir } = require('../lib/utils');
const { redigir, classificarRegra } = require('./shadowMonitor');
const { consultarApi, postarApi } = require('./sheets');
const { readMediaMeta } = require('./shadowMedia');
const crypto = require('crypto');

const DECISIONS = new Set(['CONFIRMADO', 'REJEITADO', 'FALTOU_EVIDENCIA']);

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

function reviewableSuggestion(item) {
  if (!item || ['OUTRO', 'NENHUM'].includes(item.evento) || item.estado === 'DERIVADO') return false;
  if (item.evento === 'PEDIDO_ATUALIZACAO' &&
      classificarRegra(item.trecho, { direcao: item.direcao })?.evento !== 'PEDIDO_ATUALIZACAO') return false;
  if (item.metodo === 'regras') {
    const current = classificarRegra(item.trecho, { temImagem: item.temImagem, direcao: item.direcao });
    if (!current || current.evento !== item.evento) return false;
  }
  return true;
}

function approvalKind(item) {
  if (!reviewableSuggestion(item) || item.estado !== 'REVISAR' ||
      !/^PETL\d{1,8}$/.test(String(item.protocolo || '')) || !Number.isInteger(Number(item.etapaDestino)) ||
      Number(item.etapaDestino) < 1 || Number(item.etapaDestino) > 4 || item.direcao !== 'in') return '';
  const stage = Number(item.etapaDestino);
  const status = String(item.statusAtual || '').trim();
  if (item.evento === 'CHEGADA_DESTINO' && new RegExp(`^EM ANDAMENTO D${stage}$`, 'i').test(status)) return 'arrival';
  if (item.evento === 'SAIDA_DESTINO' && new RegExp(`^NO DESTINO ${stage}$`, 'i').test(status)) return 'departure';
  return '';
}

function approvalCandidate(item, expectedKind = '') {
  const kind = approvalKind(item);
  return !!kind && (!expectedKind || kind === expectedKind);
}

function localEventAt(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d);
  const p = Object.fromEntries(parts.map(x => [x.type,x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function pageHtml() {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Petlove — Revisão humana</title><style>
body{font:15px system-ui,Arial;margin:0;background:#10151d;color:#edf2f8}main{max-width:1050px;margin:auto;padding:24px}
h1{margin:0 0 6px}p{color:#afbdcc}.bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:20px 0}
button,select,input{background:#263446;border:1px solid #40536b;color:white;border-radius:8px;padding:8px 12px}
button,select{cursor:pointer}input{box-sizing:border-box;max-width:100%;width:340px}button:disabled{opacity:.6;cursor:wait}
button:hover{background:#344b65}article{border:1px solid #34445b;border-radius:12px;background:#192330;padding:16px;margin:12px 0}
article h2{font-size:18px;margin:0 0 8px}.meta{color:#aebdd0;font-size:13px}.tag{display:inline-block;padding:3px 8px;border-radius:7px;background:#33435a;margin-right:6px}
blockquote{margin:12px 0;border-left:3px solid #85aedb;padding:8px 12px;background:#13202f;white-space:pre-wrap;overflow-wrap:anywhere}
.actions{display:flex;gap:8px;flex-wrap:wrap}.feedback{color:#91d4a8;font-weight:600}.empty{padding:24px;border:1px dashed #576b85;border-radius:12px}.note{display:block;margin:10px 0;color:#afbdcc}.note input{display:block;margin-top:5px}.save-status{margin:8px 0;color:#f6b7b7}
.phase{border:1px solid #4677a8;background:#14263a;border-radius:12px;padding:14px 16px;margin:16px 0}.phase b{color:#9fcaff}.ready-zone{border:1px solid #2b7650;background:#12271f;border-radius:14px;padding:14px;margin:18px 0}.ready-zone h2{margin:0 0 4px}.ready-zone>p{margin:4px 0 12px}.ready-card{border-color:#3b9468;background:#172d25}.decision{color:#a8e8c2;font-weight:650}.execute{background:#216844;border-color:#42a974}.execute:hover{background:#2c8258}
</style></head><body><main><h1>Petlove — central de decisões</h1><div class="phase"><b>Etapa atual: operação supervisionada.</b> A IA identifica e prepara a decisão. O dashboard só é alterado depois de você revisar e confirmar a ação.</div><p><b>Avaliar interpretação</b> — Confere, Não confere e Preciso verificar apenas registram sua avaliação local. <b>Executar decisão</b> — Revisar e executar chegada abre a prévia e, depois da sua confirmação, registra o evento no dashboard. Nenhum desses botões envia mensagem diretamente a grupos.</p>
<div class="bar"><label>Exibir <select id="filter"><option value="all">Todas</option><option value="pending">Pendentes</option><option value="review">Com vínculo</option></select></label><button id="refresh">Atualizar</button><span id="count"></span></div>
<section class="ready-zone"><h2>Ações prontas para sua aprovação</h2><p id="ready-count"></p><div id="ready-items"></div></section>
<details id="handoff" open><summary>Rascunho da passagem de turno — conferir antes de usar</summary><div id="handoff-items"></div></details>
<h2>Sugestões para avaliar</h2>
<div id="items"></div>
<details id="scans"><summary>Leituras dos grupos pelo robô</summary><div id="scan-items"></div></details>
<script>
const root=document.getElementById('items'), readyRoot=document.getElementById('ready-items'),readyCount=document.getElementById('ready-count'),count=document.getElementById('count'), filter=document.getElementById('filter'),scanRoot=document.getElementById('scan-items'),handoffRoot=document.getElementById('handoff-items');let data=[],scanData={groups:{}},handoffData={cases:[]},approvalEditing=false;const draftNotes=new Map();
const names={CHEGADA_DESTINO:'Possível chegada ao destino',SAIDA_DESTINO:'Possível saída do destino',DESCARGA_CONCLUIDA:'Possível descarga concluída',POSTO_FISCAL:'Possível parada em posto fiscal',LIBERADO_POSTO_FISCAL:'Possível liberação do posto fiscal',QUEBRA:'Possível quebra do veículo',TRANSBORDO_INICIO:'Possível início de transbordo',TRANSBORDO_FIM:'Possível fim de transbordo',PENDENCIA_FISCAL:'Possível pendência fiscal',DESBLOQUEIO:'Pedido de desbloqueio',CADASTRO_PENDENTE:'Possível pendência de cadastro',MENCAO_OPERADOR:'Você foi mencionado no grupo',PEDIDO_ATUALIZACAO:'Pedido de atualização do veículo',SEM_ATUALIZACAO_CARREGAMENTO:'Motorista sem atualização sobre carregamento',MIDIA_PARA_CONFERIR:'Mídia recebida para conferência'};
const actions={CHEGADA_DESTINO:'Se confirmar mensagem, horário, evidência e posição, registre a chegada na etapa correta do dashboard.',SAIDA_DESTINO:'Se confirmar a saída pela mensagem, evidência e posição, registre o horário da saída na etapa correta.',DESCARGA_CONCLUIDA:'Confirme foto da descarga/baú vazio e que esta é a última base da rota. Então finalize a viagem no dashboard; áudio sozinho não basta.',POSTO_FISCAL:'Confirme o posto e a posição; depois registre a parada e avise o grupo fiscal conforme o procedimento.',LIBERADO_POSTO_FISCAL:'Confirme a liberação e o horário antes de registrar a retomada da viagem.',QUEBRA:'Confirme que é uma quebra real; registre a ocorrência e encaminhe ao grupo de quebras para o Frotas.',TRANSBORDO_INICIO:'Confirme o veículo, a carga e o início efetivo antes de registrar o transbordo.',TRANSBORDO_FIM:'Confirme conclusão e evidências antes de registrar o fim do transbordo.',PENDENCIA_FISCAL:'Confirme documento, posto e imposto; encaminhe ao grupo fiscal se a pendência for da Petlove.',DESBLOQUEIO:'Confira se existe pedido pendente à BRK e se houve resposta. Pedido não confirma desbloqueio.',CADASTRO_PENDENTE:'Confira a pendência com o setor responsável antes de atualizar a viagem.',MENCAO_OPERADOR:'Abra o grupo e confira se a menção pede resposta ou ação sua.',PEDIDO_ATUALIZACAO:'Confira a mensagem citada, a placa e o protocolo. Atualize o cliente com um reporte correto ou solicite posição se faltar dado.',SEM_ATUALIZACAO_CARREGAMENTO:'Peça confirmação ao motorista sobre o carregamento e a saída da doca. O aviso marca falta de atualização, não confirma atraso.'};
const formatTime=s=>{if(!s)return 'horário indisponível';const d=new Date(s);return Number.isNaN(d.getTime())?'horário indisponível':new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}).format(d)};
function el(tag,text,cls){const x=document.createElement(tag);if(text!=null)x.textContent=text;if(cls)x.className=cls;return x}
async function vote(id,decision,note,status,buttons){buttons.forEach(b=>b.disabled=true);status.textContent='Salvando avaliação...';
 try{const res=await fetch('/api/feedback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,decision,note:note.value})});
  if(!res.ok)throw new Error('HTTP '+res.status);draftNotes.delete(id);await load()}
 catch(e){status.textContent='Não foi possível salvar. Tente novamente. ('+e.message+')';buttons.forEach(b=>b.disabled=false)}}
async function prepareApproval(x,box){const kind=x.tipoAprovacao,departure=kind==='departure',label=departure?'saída':'chegada';approvalEditing=true;const area=el('div');area.append(el('p','Consultando a viagem atual...'));box.append(area);try{const r=await fetch('/api/'+kind+'-preview?id='+encodeURIComponent(x.mensagemIdHash),{cache:'no-store'});const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível preparar a '+label+'.');area.replaceChildren();area.append(el('p','Conferir: '+d.trip.protocol+' · '+d.trip.plate+' · '+d.trip.driver+' · '+d.trip.status+' · '+d.trip.base+' (D'+d.trip.stage+')'));
 const operator=el('input');operator.placeholder='Seu nome de operador';operator.maxLength=80;operator.required=true;
 const at=el('input');at.type='datetime-local';at.value=d.eventAt;at.required=true;
 const evidence=el('label');const ev=el('input');ev.type='checkbox';ev.style.width='auto';evidence.append(ev,document.createTextNode(' Conferi a mensagem e a evidência no WhatsApp'));
 const location=el('label');const loc=el('input');loc.type='checkbox';loc.style.width='auto';location.append(loc,document.createTextNode(departure?' Conferi de qual base o veículo saiu':' Conferi a localização e a base correta'));
 const submit=el('button','Confirmar '+label+' no dashboard');const status=el('p',null,'save-status');submit.onclick=async()=>{if(!operator.value.trim()||!at.value||!ev.checked||!loc.checked){status.textContent='Preencha operador e horário; confirme mensagem, evidência e base.';return}if(!confirm('Registrar '+label+' de '+d.trip.protocol+' '+(departure?'da base ':'em ')+d.trip.base+' às '+at.value.replace('T',' ')+'?'))return;submit.disabled=true;status.textContent='Registrando '+label+'...';try{const response=await fetch('/api/'+kind+'-approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:x.mensagemIdHash,nonce:d.nonce,operator:operator.value,eventAt:at.value,evidenceChecked:true,locationChecked:true})});const result=await response.json();if(!response.ok)throw Error(result.error||'Gravação não confirmada.');status.textContent=result.message||(departure?'Saída registrada.':'Chegada registrada.');approvalEditing=false;await load()}catch(err){status.textContent=err.message;submit.disabled=false}};
 area.append(el('p','Horário real da '+label+' (confira na mensagem/evidência):'),at,el('p','Operador responsável:'),operator,evidence,el('br'),location,el('br'),submit,status)
 }catch(e){approvalEditing=false;area.replaceChildren(el('p',e.message,'save-status'))}}
function render(){root.replaceChildren();readyRoot.replaceChildren();let rows=data.filter(x=>filter.value==='all'||(filter.value==='pending'&&!x.feedback)||(filter.value==='review'&&x.protocolo));const ready=rows.filter(x=>x.podeAprovarEvento&&!x.approval);count.textContent=rows.length+' sugestão(ões)';readyCount.textContent=ready.length?ready.length+' decisão(ões) aguardando sua revisão.':'Nenhuma ação executável aguardando agora.';
 if(!ready.length)readyRoot.append(el('div','Quando a IA identificar uma chegada ou saída elegível, ela aparecerá aqui com protocolo, placa e etapa para você revisar.','empty'));
 const reviewRows=rows.filter(x=>!ready.includes(x));if(!reviewRows.length)root.append(el('div','Nenhuma outra sugestão para avaliar agora.','empty'));
 for(const x of rows){const executable=x.podeAprovarEvento&&!x.approval,departure=x.tipoAprovacao==='departure',approvalLabel=departure?'saída':'chegada';const target=executable?readyRoot:root;const box=el('article');if(executable)box.classList.add('ready-card');box.append(el('h2',x.evento==='MENCAO_OPERADOR'?'Você foi mencionado no grupo':(names[x.evento]||'Possível evento')+' · '+(x.protocolo||'sem viagem vinculada')+' · '+(x.placa||'placa desconhecida')));
  const m=el('div',x.grupo+' · '+formatTime(x.horarioMensagem),'meta');box.append(m);
  const tags=el('div');tags.append(el('span',x.estado==='REVISAR'?'A conferir':x.estado,'tag'),el('span',x.metodo,'tag'));box.append(tags);
  box.append(el('blockquote',x.trecho||'[mídia]'));
  for(const media of x.media||[]){
   if(media.error)box.append(el('p',(media.kind==='audio'?'Áudio':'Foto')+' não analisado: '+media.error));
   if(media.kind==='image'&&media.hasFile){const img=el('img');img.src='/api/media?id='+encodeURIComponent(media.id);img.alt='Foto recebida para conferência';img.style.cssText='max-width:100%;max-height:420px;border-radius:8px;margin:6px 0';box.append(img);if(media.width&&media.height)box.append(el('p','Foto analisada: '+media.width+' × '+media.height+' pixels.'))}
   if(media.kind==='audio'&&media.hasFile){const player=el('audio');player.controls=true;player.src='/api/media?id='+encodeURIComponent(media.id);box.append(player)}
   if(media.transcript)box.append(el('p','Transcrição automática: '+media.transcript));
   if(media.analysis){const v=media.analysis;box.append(el('p','Leitura da foto: '+(v.descricao||'')+' · texto visível: '+(v.textoVisivel||'')+' · placa lida: '+(v.placaVisivel||'não legível')+' · horário: '+(v.horarioVisivel||'não legível')))}
  }
  if(x.resumo)box.append(el('p','Leitura: '+x.resumo));
  if(x.eventoIA){const opiniao=x.eventoIA===x.evento?'concorda com a regra':('sugere '+(names[x.eventoIA]||x.eventoIA)+'; confira a divergência');box.append(el('p','IA: '+opiniao+(x.certezaIA?' · certeza declarada '+x.certezaIA.toLowerCase():'')));}
  box.append(el('p','O que conferir: '+(x.revisar||'Compare a mensagem com a viagem e as evidências independentes.')));
  box.append(el('p','Ação se confirmado: '+(actions[x.evento]||'Confira a conversa e a viagem antes de decidir.')));
  const fotos=scanData.groups?.[x.grupo]?.amostras||[];const foto=fotos.find(m=>m.temImagem&&Math.abs(new Date(m.horarioMensagem)-new Date(x.horarioMensagem))<=10*60000);
  if(foto&&!(x.media||[]).some(m=>m.kind==='image'&&m.hasFile))box.append(el('p','Há uma foto no grupo às '+formatTime(foto.horarioMensagem)+'. Abra a conversa para conferi-la.'));
  if(x.posicaoIndependente){const p=x.posicaoIndependente;box.append(el('p','Posição '+p.fonte+' há '+p.idadeMin+' min; distância da próxima base: '+(p.distanciaBaseKm==null?'indisponível':p.distanciaBaseKm+' km')))}
  if(x.feedback){const labels={CONFIRMADO:'Confere',REJEITADO:'Não confere',FALTOU_EVIDENCIA:'Preciso verificar'};box.append(el('p','Sua avaliação: '+(labels[x.feedback.decision]||x.feedback.decision)+(x.feedback.note?' — '+x.feedback.note:''),'feedback'))}
  const noteLabel=el('label','Motivo ou observação (opcional)','note'),note=el('input');note.type='text';note.maxLength=300;note.placeholder='Ex.: mensagem é só uma pergunta';note.value=draftNotes.get(x.mensagemIdHash)||'';note.oninput=()=>draftNotes.set(x.mensagemIdHash,note.value);noteLabel.append(note);box.append(noteLabel);
   const a=el('div',null,'actions'),buttons=[];const status=el('p',null,'save-status');for(const [label,value] of [['Confere','CONFIRMADO'],['Não confere','REJEITADO'],['Preciso verificar','FALTOU_EVIDENCIA']]){const b=el('button',label);b.onclick=()=>vote(x.mensagemIdHash,value,note,status,buttons);buttons.push(b);a.append(b)}if(executable){box.append(el('p','Decisão proposta pela IA: registrar a '+approvalLabel+' de '+x.protocolo+' na etapa D'+x.etapaDestino+'. A prévia consultará a viagem atual antes de permitir a gravação.','decision'));const b=el('button','Revisar e executar '+approvalLabel,'execute');b.onclick=()=>{b.disabled=true;prepareApproval(x,box)};a.append(b)}if(x.approval)box.append(el('p',(x.approval.kind==='departure'?'Saída':'Chegada')+' registrada: '+x.approval.message,'feedback'));box.append(a,status);target.append(box)} }
function renderScans(){scanRoot.replaceChildren();const rows=Object.values(scanData.groups||{}).sort((a,b)=>String(b.verificadoEm).localeCompare(String(a.verificadoEm)));
 if(!rows.length){scanRoot.append(el('p','Ainda não há leituras registradas desde a última inicialização.'));return}
 for(const x of rows){const box=el('article');box.append(el('h2',x.grupo));box.append(el('p','Última verificação: '+formatTime(x.verificadoEm)+' · '+x.mensagensVisiveis+' mensagem(ns) visível(is).'));
  if(x.erro)box.append(el('p','Falha na leitura: '+x.erro));
  else if(!x.amostras?.length)box.append(el('p','Nenhuma mensagem deste turno estava visível nessa leitura.'));
 else for(const m of x.amostras){const label=m.resultado==='SEM_EVENTO_TEXTO'?((m.temImagem||m.temAudio)?'Mídia sem evento claro no texto':'Sem evento reconhecido no texto'):(names[m.resultado]||m.resultado);box.append(el('p',formatTime(m.horarioMensagem)+' · '+label,'meta'),el('blockquote',m.trecho||'[mídia sem legenda]'))}
  scanRoot.append(box)} }
async function voteHandoff(protocol,caseId,decision,note,status){status.textContent='Salvando avaliação...';try{const res=await fetch('/api/handoff-feedback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({protocol,caseId,decision,note:note.value})});if(!res.ok)throw new Error('HTTP '+res.status);await load()}catch(e){status.textContent='Não foi possível salvar: '+e.message}}
function renderHandoff(){handoffRoot.replaceChildren();const rows=handoffData.cases||[];if(!rows.length){handoffRoot.append(el('p','Rascunho ainda não gerado neste turno, ou não há casos prioritários. A geração está programada para 14h35.'));return}
 handoffRoot.append(el('p','Gerado em '+formatTime(handoffData.generatedAt)+'. Marque Confere somente se o resumo e a próxima ação estiverem corretos como escritos. Casos confirmados entram no checklist das 15h se o status da viagem continuar igual; os demais ficam apenas aqui. A observação abaixo registra feedback, mas não altera o texto enviado.'));for(const x of rows){const box=el('article');box.append(el('h2',x.protocol+' · '+x.plate+' · prioridade '+x.priority.toLowerCase()));if(x.aiSummary)box.append(el('p','Resumo sugerido pela IA: '+x.aiSummary));box.append(el('p','Próxima conferência: '+x.nextStep));for(const s of x.sources||[]){box.append(el('p',s.source+' · '+s.certainty+' · '+s.text,'meta'))}if(x.feedback)box.append(el('p','Sua avaliação: '+x.feedback.decision+(x.feedback.note?' — '+x.feedback.note:''),'feedback'));const note=el('input');note.placeholder='Motivo da avaliação (não altera o texto)';note.maxLength=300;const status=el('p',null,'save-status');const buttons=el('div',null,'actions');for(const [label,value] of [['Confere','CONFIRMADO'],['Não confere','REJEITADO'],['Preciso verificar','FALTOU_EVIDENCIA']]){const b=el('button',label);b.onclick=()=>voteHandoff(x.protocol,x.caseId,value,note,status);buttons.append(b)}box.append(note,buttons,status);handoffRoot.append(box)}}
async function load(){try{const [a,b,c]=await Promise.all([fetch('/api/suggestions',{cache:'no-store'}),fetch('/api/status',{cache:'no-store'}),fetch('/api/handoff',{cache:'no-store'})]);if(!a.ok||!b.ok||!c.ok)throw new Error('HTTP '+a.status+'/'+b.status+'/'+c.status);data=await a.json();scanData=await b.json();handoffData=await c.json();render();renderScans();renderHandoff()}catch(e){root.replaceChildren(el('div','Falha ao carregar sugestões: '+e.message,'empty'))}}
document.getElementById('refresh').onclick=()=>{approvalEditing=false;load()};filter.onchange=render;load();setInterval(()=>{if(!approvalEditing)load()},30000);
</script></main></body></html>`;
}

class ShadowReviewServer {
  constructor({ config, dir, log = () => {}, now = () => new Date(), consultApi = consultarApi, postApi = postarApi }) {
    this.config = config; this.dir = dir; this.log = log; this.now = now; this.server = null;
    this.consultApi = consultApi; this.postApi = postApi; this.previews = new Map();
  }

  _paths() {
    const day = dataISO(this.now());
    const handoffDir = path.join(path.dirname(this.dir), 'handoff');
    return { day, suggestions: path.join(this.dir, `${day}.ndjson`), feedback: path.join(this.dir, `${day}.feedback.ndjson`),
      approvals: path.join(this.dir, `${day}.approvals.ndjson`),
      handoff: path.join(handoffDir, `${day}.json`), handoffFeedback: path.join(handoffDir, `${day}.feedback.ndjson`) };
  }

  _respond(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, {
      'Content-Type': type, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self'; object-src 'none'; base-uri 'none'"
    });
    res.end(body);
  }

  async _handle(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const { suggestions, feedback, approvals, handoff, handoffFeedback } = this._paths();
    if (req.method === 'GET' && url.pathname === '/') return this._respond(res, 200, pageHtml(), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/suggestions') {
      const votes = new Map(readLines(feedback).map(x => [x.id, x]));
      const approved = new Map(readLines(approvals).map(x => [x.id, x]));
      const rows = readLines(suggestions).filter(reviewableSuggestion).slice(-500).reverse().map(x => ({ ...x, feedback: votes.get(x.mensagemIdHash) || null,
        media:(x.media||[]).map(ref => {
          const meta=readMediaMeta(this.dir,dataISO(this.now()),ref.id);
          if (!meta || meta.id!==ref.id || meta.kind!==ref.kind) return {kind:ref.kind,error:ref.error||'Mídia indisponível.'};
          return {kind:meta.kind,id:meta.id,hasFile:fs.existsSync(path.join(this.dir,'media',meta.day,meta.file)),
            width:meta.width||0,height:meta.height||0,transcript:meta.transcript||'',analysis:meta.analysis||null,error:meta.error||''};
        }),podeAprovarChegada:approvalCandidate(x,'arrival'),podeAprovarEvento:approvalCandidate(x),
          tipoAprovacao:approvalKind(x),approval:approved.get(x.mensagemIdHash)||null }));
      return this._respond(res, 200, JSON.stringify(rows));
    }
    if (req.method === 'GET' && url.pathname === '/api/media') {
      const id=String(url.searchParams.get('id')||'');
      if(!/^[a-f0-9]{64}$/.test(id))return this._respond(res,400,'{}');
      const referenced=readLines(suggestions).some(x=>(x.media||[]).some(m=>m.id===id));
      const meta=referenced?readMediaMeta(this.dir,dataISO(this.now()),id):null;
      if(!meta || meta.day!==dataISO(this.now()) ||
          !['image/jpeg','image/png','image/webp','audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/x-wav'].includes(meta.mime) ||
          !new RegExp('^'+id+'\\.[a-z0-9]+$').test(String(meta.file||'')))return this._respond(res,404,'{}');
      const file=path.join(this.dir,'media',meta.day,meta.file);
      try {return this._respond(res,200,fs.readFileSync(file),meta.mime)}
      catch {return this._respond(res,404,'{}')}
    }
    if (req.method === 'GET' && ['/api/arrival-preview','/api/departure-preview'].includes(url.pathname)) {
      const kind=url.pathname.includes('departure')?'departure':'arrival';
      const id = String(url.searchParams.get('id') || '');
      const item = readLines(suggestions).find(x => x.mensagemIdHash === id);
      if (!item || !approvalCandidate(item,kind) || readLines(approvals).some(x => x.id === id)) return this._respond(res, 400, JSON.stringify({error:'Sugestão não disponível para aprovação.'}));
      const current = (await this.consultApi(this.config,'shadow_trip',this.log,{protocol:item.protocolo})).trip;
      if (!current || current.protocol !== item.protocolo || current.plate !== item.placa ||
          current.status !== item.statusAtual || Number(current.stage) !== Number(item.etapaDestino) || !current.base) {
        return this._respond(res, 409, JSON.stringify({error:'A viagem mudou desde a sugestão. Atualize o painel e confira no dashboard.'}));
      }
      if(kind==='departure'&&Number(current.stage)>=Number(current.destinationCount||0))
        return this._respond(res,409,JSON.stringify({error:'A saída da última base não é executada por este botão. Confira a descarga e finalize a viagem pelo procedimento da base final.'}));
      const nonce = crypto.randomBytes(24).toString('hex');
      this.previews.set(nonce,{id,kind,trip:current,expires:Date.now()+5*60000});
      return this._respond(res, 200, JSON.stringify({nonce,trip:current,eventAt:localEventAt(item.horarioMensagem)}));
    }
    if (req.method === 'POST' && ['/api/arrival-approve','/api/departure-approve'].includes(url.pathname)) {
      const kind=url.pathname.includes('departure')?'departure':'arrival',label=kind==='departure'?'saída':'chegada';
      const origin = String(req.headers.origin || '');
      if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return this._respond(res,403,'{}');
      let raw = '';
      for await (const chunk of req) {raw += chunk;if(raw.length>4096)return this._respond(res,413,'{}');}
      let p;try{p=JSON.parse(raw)}catch{return this._respond(res,400,'{}')}
      const id=String(p.id||''),nonce=String(p.nonce||''),preview=this.previews.get(nonce);
      if(!preview||preview.id!==id||preview.kind!==kind||preview.expires<Date.now()||!p.evidenceChecked||!p.locationChecked||
          !String(p.operator||'').trim()||String(p.operator).length>80||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(p.eventAt||'')))
        return this._respond(res,400,JSON.stringify({error:'Prévia vencida ou conferência incompleta. Prepare novamente.'}));
      const occurrence = Date.parse(String(p.eventAt)+'-03:00');
      const messageAt = Date.parse(readLines(suggestions).find(x=>x.mensagemIdHash===id)?.horarioMensagem||'');
      if(!Number.isFinite(occurrence)||!Number.isFinite(messageAt)||Math.abs(occurrence-messageAt)>24*3600000||
          occurrence>this.now().getTime()+5*60000)
        return this._respond(res,400,JSON.stringify({error:'Horário fora da janela da mensagem. Confira a ocorrência.'}));
      const item=readLines(suggestions).find(x=>x.mensagemIdHash===id);
      if(!item||!approvalCandidate(item,kind))return this._respond(res,409,JSON.stringify({error:'Sugestão não está mais elegível.'}));
      const current=(await this.consultApi(this.config,'shadow_trip',this.log,{protocol:item.protocolo})).trip;
      const t=preview.trip;
      if(!current||current.revision!==t.revision||current.plate!==t.plate||current.status!==t.status||current.base!==t.base||Number(current.stage)!==Number(t.stage))
        return this._respond(res,409,JSON.stringify({error:'A viagem mudou. Prepare a '+label+' novamente.'}));
      let result;
      const payload={approvalId:id,protocol:t.protocol,
        expectedRevision:t.revision,expectedPlate:t.plate,expectedStatus:t.status,expectedBase:t.base,stage:t.stage,
        eventAt:p.eventAt,operator:String(p.operator).trim(),notes:(kind==='departure'?'Saída':'Chegada')+' aprovada por '+String(p.operator).trim()+' após conferência humana de mensagem, evidência e base. Referência: '+id.slice(0,16)};
      try {result=await this.postApi(this.config,kind==='departure'?'shadow-departure':'shadow-arrival',{[kind]:payload})}
      catch (e) {return this._respond(res,409,JSON.stringify({error:'Gravação não confirmada. Confira o histórico da viagem no dashboard antes de tentar novamente. '+String(e.message||e).slice(0,220)}))}
      this.previews.delete(nonce);
      ensureDir(this.dir);
      fs.appendFileSync(approvals,JSON.stringify({id,kind,eventId:result.eventId,protocol:t.protocol,operator:String(p.operator).trim(),
        eventAt:p.eventAt,at:new Date().toISOString(),message:result.message})+'\n','utf8');
      return this._respond(res,200,JSON.stringify({ok:true,message:result.message,eventId:result.eventId}));
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const file = path.join(this.dir, `${dataISO(this.now())}.scans.json`);
      let status = { updatedAt: '', groups: {} };
      try { status = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* Ainda sem leituras. */ }
      return this._respond(res, 200, JSON.stringify(status));
    }
    if (req.method === 'GET' && url.pathname === '/api/handoff') {
      let draft = { status: 'AGUARDANDO', cases: [] };
      try { draft = JSON.parse(fs.readFileSync(handoff, 'utf8')); } catch { /* Ainda sem rascunho. */ }
      const votes = new Map(readLines(handoffFeedback).map(x => [x.caseId, x]));
      draft.cases = (draft.cases || []).map(x => ({ ...x, feedback: votes.get(x.caseId) || null }));
      return this._respond(res, 200, JSON.stringify(draft));
    }
    if (req.method === 'POST' && url.pathname === '/api/handoff-feedback') {
      const origin = String(req.headers.origin || '');
      if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return this._respond(res, 403, '{}');
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return this._respond(res, 413, '{}');
      }
      let payload;
      try { payload = JSON.parse(body); } catch { return this._respond(res, 400, '{}'); }
      let draft;
      try { draft = JSON.parse(fs.readFileSync(handoff, 'utf8')); } catch { return this._respond(res, 404, '{}'); }
      const protocol = String(payload.protocol || '').trim().toUpperCase();
      const caseId = String(payload.caseId || '');
      const decision = String(payload.decision || '');
      if (!/^[A-Z0-9-]{4,24}$/.test(protocol) || !/^[a-f0-9]{64}$/.test(caseId) || !DECISIONS.has(decision) ||
          !(draft.cases || []).some(x => x.protocol === protocol && x.caseId === caseId)) return this._respond(res, 400, '{}');
      ensureDir(path.dirname(handoffFeedback));
      fs.appendFileSync(handoffFeedback, JSON.stringify({ protocol, caseId, decision,
        note: redigir(payload.note).slice(0, 300), at: new Date().toISOString() }) + '\n', 'utf8');
      return this._respond(res, 200, '{"ok":true}');
    }
    if (req.method === 'POST' && url.pathname === '/api/feedback') {
      const origin = String(req.headers.origin || '');
      if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return this._respond(res, 403, '{}');
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return this._respond(res, 413, '{}');
      }
      let payload;
      try { payload = JSON.parse(body); } catch { return this._respond(res, 400, '{}'); }
      const id = String(payload.id || '');
      const decision = String(payload.decision || '');
      if (!/^[a-f0-9]{64}$/.test(id) || !DECISIONS.has(decision) || !readLines(suggestions).some(x => x.mensagemIdHash === id)) {
        return this._respond(res, 400, '{}');
      }
      ensureDir(this.dir);
      fs.appendFileSync(feedback, JSON.stringify({ id, decision, note: redigir(payload.note).slice(0, 300), at: new Date().toISOString() }) + '\n', 'utf8');
      return this._respond(res, 200, '{"ok":true}');
    }
    this._respond(res, 404, '{}');
  }

  async start() {
    if (this.server) return;
    const configured = this.config.shadow?.reviewPort;
    const port = configured === 0 ? 0 : Number(configured || 3737);
    this.server = http.createServer((req, res) => { void this._handle(req, res).catch(e => {
      this.log(`🌑 Revisão sombra: ${e.message || e}`);
      if (!res.headersSent) this._respond(res, 500, '{}'); else res.end();
    }); });
    try {
      await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(port, '127.0.0.1', resolve); });
      this.log(`🌑 Revisão do modo sombra: http://127.0.0.1:${this.server.address().port}/`);
    } catch (e) { this.server = null; this.log(`🌑 Revisão no navegador indisponível: ${e.message || e}. Arquivos locais continuam ativos.`); }
  }

  async stop() {
    if (!this.server) return;
    const server = this.server; this.server = null;
    await new Promise(resolve => server.close(resolve));
  }
}

module.exports = { ShadowReviewServer, readLines, reviewableSuggestion };
