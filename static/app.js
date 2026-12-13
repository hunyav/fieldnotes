"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const main = $("#content");
const modal = $("#modal");
const iconPaths = {
  dashboard:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  scratch:'<path d="M4 4h14v7M4 4v16h8m0-4 7.5-7.5 2 2L14 18l-3 1zM8 8h6M8 12h3"/>',
  journal:'<path d="M3 4c3-1 6-1 9 1 3-2 6-2 9-1v15c-3-1-6-1-9 1-3-2-6-2-9-1zM12 5v15"/>',
  drafts:'<path d="M7 3h9l4 4v14H7zM16 3v5h4M4 6v12M10 12h7m-7 4h5"/>',
  backups:'<path d="M4 4h16v5H4zM6 9v11h12V9m-8 4h4"/>',
  board:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  attach:'<path d="m8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9m-6 12 8-8"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  pencil:'<path d="m4 16 12-12 4 4L8 20l-5 1zM14 6l4 4"/>'
};
function icon(name) { return '<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">'+iconPaths[name]+'</svg></span>'; }
function esc(value = "") { return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c])); }
function linkedText(value) {
  const chunks=value.split(/(https?:\/\/[^\s<>"']+)/ig);
  return chunks.map((chunk,i)=>{
    if (i%2===0) return esc(chunk);
    const link=chunk.replace(/[.,;!?]+$/, "");
    try { new URL(link); } catch { return esc(chunk); }
    return '<a href="'+esc(link)+'" target="_blank" rel="noopener noreferrer">'+esc(link)+'</a>'+esc(chunk.slice(link.length));
  }).join("");
}
function urlFilter(key, value) { return "#journal?"+new URLSearchParams({[key]:value}); }
function noteTitle(n) { return n.title || n.body.split("\n")[0].slice(0,95) || n.source || n.images[0]?.name || n.step || "Untitled note"; }
function dateKey(value = new Date()) {
  const d = new Date(value);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
}
function friendly(value, weekday=false) {
  const d = new Date(value.length === 10 ? value+"T12:00:00" : value);
  return d.toLocaleDateString(undefined, {month:"short",day:"numeric", year:"numeric", ...(weekday ? {weekday:"long"} : {})});
}
function options(values, selected) { return values.map(v=>'<option value="'+esc(v)+'"'+(selected===v?' selected':'')+'>'+esc(v)+'</option>').join(""); }
function unique(values) { return [...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b)); }
function newButton(label="New entry") { return '<button class="btn primary" data-action="new">'+icon("plus")+esc(label)+'</button>'; }
function header(title, label, action="") { return '<header class="mast"><div><p class="kicker">'+esc(label)+'</p><h1>'+esc(title)+'</h1></div>'+action+'</header>'; }
function tags(n) {
  return '<div class="tags">'+(n.project?'<a class="tag" href="'+esc(urlFilter("project",n.project))+'">'+esc(n.project)+'</a>':'')+
    n.subjects.map(s=>'<a class="tag" href="'+esc(urlFilter("subject",s))+'">#'+esc(s)+'</a>').join("")+'</div>';
}
function notify(message) {
  $("#toast").textContent=message;
  clearTimeout(notify.timer);
  notify.timer=setTimeout(()=>$("#toast").textContent="",4000);
}
async function request(path, method="GET", data) {
  const response=await fetch(path, {method, ...(data ? {headers:{"Content-Type":"application/json","X-Fieldnotes-Generation":state.generation || "initial"}, body:JSON.stringify(data)} : {})});
  const result=await response.json();
  if (!response.ok) throw Error(result.error || "The request failed.");
  return result;
}
let state={entries:[],drafts:[]};
let scratchImages=[], editorImages=[], discardImages=[], editorNote=null, modalDirty=false;
let draftDirty=false, lastRoute="", scratchText="";
try { scratchText=localStorage.getItem("fieldnotes.scratch") || ""; } catch {}
function cacheScratch(value) { scratchText=value; try { localStorage.setItem("fieldnotes.scratch",value); } catch {} }
function entryById(id) { return state.entries.find(n=>n.id===id); }
function locationParts() {
  const [path,query=""]=location.hash.slice(1).split("?");
  const [page="dashboard",id=""]=(path || "dashboard").split("/");
  return {page,id,params:new URLSearchParams(query)};
}
function refreshState() { return request("/api/state").then(value=>{state=value;}); }
function nav(page) {
  const items=[["dashboard","Dashboard"],["scratch","Scratch pad"],["journal","Journal"],["drafts","Drafts"],["backups","Backups"]];
  const current=({entry:"journal",draft:"drafts",attention:"dashboard"})[page] || page;
  $("#nav").innerHTML=items.map(([key,label])=>'<a href="#'+key+'"'+(current===key?' aria-current="page"':'')+'>'+icon(key)+esc(label)+'</a>').join("");
  $("#projects").innerHTML=unique(state.entries.map(n=>n.project)).map(p=>'<a href="'+esc(urlFilter("project",p))+'"><span class="project-dot"></span>'+esc(p)+'</a>').join("");
  $('[data-icon="board"]').innerHTML=iconPaths.board?icon("board"):"";
}
function scratchBox(standalone=false) {
  const placeholder=standalone?"A thought, a question, a link…":"What would you like to remember?";
  return '<form class="scratch" id="scratch-form"><div class="scratch-head">'+icon("scratch")+'<h2>'+(standalone?"Quick jot":"Scratch pad")+'</h2></div>'+
    '<div class="paper"><textarea id="jot" aria-label="Scratch pad note" placeholder="'+placeholder+'">'+esc(scratchText)+'</textarea></div>'+
    '<div class="files" id="scratch-files"></div><div class="scratch-foot"><button class="link-btn" type="button" data-action="scratch-attach">'+icon("attach")+'Add image</button>'+
    '<input type="file" id="scratch-picker" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden><button class="btn primary" type="submit">Save jot</button></div>'+
    '<p class="notice" id="scratch-error" role="alert"></p></form>';
}
const groupNames={A:"Hard deadlines",B:"Worth revisiting",C:"Change of pace"};
function byPriority(priority, all) {
  const today=dateKey();
  let items=state.entries.filter(n=>n.priority===priority && !n.done);
  if (priority!=="A" && !all) items=items.filter(n=>!n.target || n.target<=today);
  const bucket=n=>priority==="B" && n.target===today ? 0 : 1;
  return items.sort((a,b)=>bucket(a)-bucket(b) || (a.target||"9999").localeCompare(b.target||"9999") || b.updated.localeCompare(a.updated));
}
function group(priority, all=false) {
  const items=byPriority(priority,all);
  const visible=all?items:items.slice(0,({A:Infinity,B:3,C:1})[priority]);
  const empty={A:"No hard deadlines.",B:"No check-ins ready to revisit.",C:"No break ideas picked yet."};
  return '<section class="attention-group"><div class="group-title"><span class="letter '+priority.toLowerCase()+'">'+priority+'</span><h3>'+groupNames[priority]+'</h3></div>'+
    (visible.length?visible.map(n=>{
      const date=n.target ? (priority==="A"?"Due ":"Revisit ")+(n.target===dateKey()?"today":friendly(n.target)) : "";
      const meta=[n.project,date,n.effort].filter(Boolean).map(esc).join(" · ");
      return '<div class="next-row"><button class="complete" data-action="complete" data-id="'+n.id+'" aria-label="Complete '+esc(n.step)+'" title="Mark complete"></button><div><a class="next-title" href="#entry/'+n.id+'">'+esc(n.step)+'</a><p class="meta">'+meta+'</p></div></div>';
    }).join(""):'<p class="empty">'+empty[priority]+'</p>')+'</section>';
}
function recent(n) {
  return '<a class="note-link" href="#entry/'+n.id+'"><span class="meta">'+esc(n.project || (n.kind==="jot"?"Scratch pad":"Journal"))+'</span><span class="note-title">'+esc(noteTitle(n))+'</span><span class="meta">'+friendly(n.created)+'</span></a>';
}
function dashboard() {
  return header("Dashboard",friendly(new Date().toISOString(),true),newButton())+scratchBox()+
    '<div class="columns"><section><div class="section-head"><h2>On your radar</h2><a class="link-btn" href="#attention">View all</a></div>'+
    ["A","B","C"].map(p=>group(p)).join("")+'</section><section><div class="section-head"><h2>Recent notes</h2></div><div class="recent-list">'+
    (state.entries.slice(0,4).map(recent).join("") || '<p class="empty">Saved notes appear here.</p>')+'<a class="link-btn" href="#journal">Open journal</a></div></section></div>';
}
function card(n) {
  return '<article class="card"><div class="card-head"><h3><a class="title-link" href="#entry/'+n.id+'">'+esc(noteTitle(n))+'</a></h3></div>'+
    (n.title && n.body ? '<p class="summary">'+esc(n.body.length>170?n.body.slice(0,167)+"…":n.body)+'</p>':'')+
    '<p class="meta">'+[n.kind==="jot"?"Scratch pad":"Journal entry", n.images.length?n.images.length+" image"+(n.images.length===1?"":"s"):"",n.priority?(n.done?"Completed step":n.priority+" · "+groupNames[n.priority]):""].filter(Boolean).join(" · ")+'</p>'+tags(n)+'</article>';
}
function cardsByDay(items) {
  if (!items.length) return '<p class="blank">No notes here yet.</p>';
  let last="";
  return items.map(n=>{
    const day=dateKey(n.created);
    const heading=day!==last?'<h2 class="date-label day">'+friendly(n.created,true)+'</h2>':"";
    last=day;
    return heading+'<div class="cards">'+card(n)+'</div>';
  }).join("");
}
function journal(params) {
  const p=params.get("project")||"",s=params.get("subject")||"",q=params.get("q")||"";
  return header(p || s || "Journal",p?"Project timeline":s?"Subject timeline":"Project notebook",newButton())+
    '<form class="tools" id="filters"><label class="search">Search notes<input name="q" type="search" placeholder="Find a thought, topic, or resource" value="'+esc(q)+'"></label>'+
    '<label>Project<select name="project" aria-label="Project"><option value="">All projects</option>'+options(unique([...state.entries.map(n=>n.project),p]),p)+'</select></label>'+
    '<label>Subject<select name="subject" aria-label="Subject"><option value="">All subjects</option>'+options(unique([...state.entries.flatMap(n=>n.subjects),s]),s)+'</select></label></form><div id="results"></div>';
}
function filterNotes() {
  const f=$("#filters");
  if (!f) return;
  const {q,project,subject}=Object.fromEntries(new FormData(f));
  const query=q.trim().toLowerCase();
  const matches=state.entries.filter(n=>(!project||n.project===project)&&(!subject||n.subjects.includes(subject))&&
    [n.title,n.body,n.project,n.source,n.step,...n.subjects,...n.images.map(i=>i.name)].join(" ").toLowerCase().includes(query));
  const pinned=project && !query && !subject && matches.find(n=>n.pinned);
  $("#results").innerHTML=pinned ? '<div class="band"><span class="section-label">Pick up here</span><h3><a class="title-link" href="#entry/'+pinned.id+'">'+esc(noteTitle(pinned))+'</a></h3></div>'+cardsByDay(matches) : cardsByDay(matches);

}
function detail(n) {
  if (!n) return missing();
  const kind=n.kind==="jot"?"Scratch pad":"Journal entry";
  const title=n.title || (n.kind==="jot"?"Scratch note":noteTitle(n));
  const actions='<div class="actions"><button class="btn" data-action="edit" data-id="'+n.id+'">'+icon("pencil")+'Edit</button><button class="btn" data-action="copy-link">Copy link</button></div>';
  return '<article class="detail"><a class="link-btn back" href="'+(n.project?esc(urlFilter("project",n.project)):'#journal')+'">'+esc(n.project || "Journal")+'</a>'+
    header(title,kind+" · "+friendly(n.created),actions)+tags(n)+
    (n.step?'<div class="band"><div class="row-between"><div><span class="section-label">'+(n.done?"Completed step":n.priority+" · "+groupNames[n.priority])+'</span><p>'+esc(n.step)+'</p><span class="meta">'+esc([n.target?friendly(n.target):"",n.effort].filter(Boolean).join(" · "))+'</span></div>'+
    (!n.done?'<button class="btn" data-action="complete" data-id="'+n.id+'">Complete</button>':'')+'</div></div>':'')+
    '<p class="entry-body">'+linkedText(n.body)+'</p>'+(n.source?'<p><a href="'+esc(n.source)+'" rel="noopener noreferrer" target="_blank">Open source link ↗</a></p>':'')+
    '<div class="photos">'+n.images.map(i=>'<figure><a href="/media/'+i.id+'" target="_blank" rel="noopener"><img loading="lazy" src="/media/'+i.id+'" alt="'+esc(i.name)+'"></a><figcaption>'+esc(i.name)+'</figcaption></figure>').join("")+'</div>'+
    '<div class="actions">'+(n.project?'<button class="btn" data-action="bookmark" data-id="'+n.id+'">'+(n.pinned?"Unpin from project":"Pick up here next time")+'</button>':'')+
    '<button class="btn" data-action="collect" data-id="'+n.id+'">'+icon("drafts")+'Collect into a draft</button></div></article>';
}
function drafts() {
  return header("Drafts","Writing desk",'<button class="btn primary" data-action="collect">'+icon("plus")+'New draft</button>')+
    (state.drafts.length?'<div class="cards">'+state.drafts.map(d=>'<article class="card"><span class="section-label">'+esc(d.kind)+'</span><h3><a class="title-link" href="#draft/'+d.id+'">'+esc(d.title)+'</a></h3><p class="meta">Edited '+friendly(d.updated)+'</p></article>').join("")+'</div>':
    '<div class="blank"><h2>Start with your notes</h2><p>Collect entries and images into a case study or a walkthrough.</p></div>');
}
function draftView(id) {
  const d=state.drafts.find(x=>x.id===id);
  if (!d) return missing();
  return '<a class="link-btn back" href="#drafts">All drafts</a>'+header("Edit draft",d.kind)+
    '<form id="draft-form" class="stack draft-form" data-id="'+id+'"><label>Title<input name="title" required maxlength="200" value="'+esc(d.title)+'"></label>'+
    '<label>Manuscript <textarea class="editor long" name="body" maxlength="500000">'+esc(d.body)+'</textarea></label>'+
    '<div class="actions"><button type="submit" class="btn primary">Save draft</button><button type="button" class="btn" data-action="export">Export Markdown + images</button>'+
    '<button class="link-btn danger" type="button" data-action="delete-draft">Delete draft</button></div><p class="notice" role="alert"></p></form>';
}
function missing() { return '<h1>Item not found</h1><a class="link-btn" href="#journal">Open journal</a>'; }
function backups() {
  return header("Backups", "Journal data")+
    '<div class="stack detail"><section class="card stack"><h2>Download your journal</h2>'+
    '<p>Save a copy of all saved notes, images, drafts, bookmarks, and dashboard items to this device.</p>'+
    '<div><a class="btn primary" href="/api/backup" download>Download full backup</a></div></section>'+
    '<form id="restore-form" class="card stack"><h2>Restore from a backup</h2>'+
    '<p>Restoring replaces the entire saved journal. Download the current journal first if you want to keep a copy.</p>'+
    '<label>Fieldnotes backup file<input required type="file" name="backup" accept=".sqlite3,.sqlite,.db,application/octet-stream"></label>'+
    '<div><button type="submit" class="btn">Restore journal</button></div>'+
    '<p class="meta" role="status"></p><p class="notice" role="alert"></p></form></div>';
}
function render() {
  const {page,id,params}=locationParts();
  nav(page);
  if (page==="dashboard") main.innerHTML=dashboard();
  else if (page==="scratch") main.innerHTML=header("Scratch pad","Quick capture")+scratchBox(true)+'<section><h2 class="day">Saved jots</h2>'+cardsByDay(state.entries.filter(n=>n.kind==="jot"))+'</section>';
  else if (page==="journal") main.innerHTML=journal(params);
  else if (page==="entry") main.innerHTML=detail(entryById(id));
  else if (page==="attention") main.innerHTML=header("On your radar","All attention items",newButton())+["A","B","C"].map(p=>group(p,true)).join("");
  else if (page==="drafts") main.innerHTML=drafts();
  else if (page==="draft") main.innerHTML=draftView(id);
  else if (page==="backups") main.innerHTML=backups();
  else main.innerHTML=missing();
  document.title=(main.querySelector("h1")?.textContent || "Project journal")+" · Fieldnotes";
  filterNotes();
  renderFiles("scratch");
}
function fileItem(file, index, scope) {
  return '<span class="file">'+(file.id?'<img src="/media/'+file.id+'" alt="">':'')+esc(file.name)+'<button type="button" aria-label="Remove '+esc(file.name)+'" data-action="remove-file" data-scope="'+scope+'" data-index="'+index+'">×</button></span>';
}
function renderFiles(scope) {
  const box=$("#"+scope+"-files");
  if (!box) return;
  const list=scope==="scratch"?scratchImages:editorImages;
  box.innerHTML=list.map((f,i)=>fileItem(f,i,scope)).join("");
}
function addFiles(scope, files) {
  const list=scope==="scratch"?scratchImages:editorImages;
  const picked=Array.from(files);
  if (picked.some(f=>!["image/png","image/jpeg","image/webp","image/gif"].includes(f.type))) throw Error("Choose PNG, JPEG, GIF, or WebP images.");
  if (picked.some(f=>f.size>8*1024*1024)) throw Error("Each image must be 8 MB or smaller.");
  const total=[...list,...picked];
  if (total.length>12 || total.reduce((sum,f)=>sum+(f.size||0),0)>23*1024*1024) throw Error("Use up to 12 images and 23 MB per save.");
  list.push(...picked);
  if (scope==="editor") modalDirty=true;
  renderFiles(scope);
}
async function encodeFiles(list) {
  return Promise.all(list.filter(f=>!f.id).map(file=>new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({name:file.name,data:reader.result.split(",")[1]});
    reader.onerror=()=>reject(Error("This image could not be read."));
    reader.readAsDataURL(file);
  })));
}
function showModal(title, html) {
  $("#modal-inner").innerHTML='<div class="modal-body"><div class="section-head"><h2 id="modal-title">'+esc(title)+'</h2><button class="icon-btn" data-action="close" aria-label="Close">'+icon("close")+'</button></div>'+html+'</div>';
  modalDirty=false;
  modal.showModal();
}
function closeModal(force=false) {
  if (!force && modalDirty && !confirm("Discard the unsaved changes in this window?")) return;
  modalDirty=false;
  modal.close();
  editorImages=[];
  editorNote=null;
}
function openEditor(n) {
  const {params}=locationParts();
  editorNote=n||null;
  editorImages=[...(n?.images||[])]; discardImages=[];
  const f=n||{title:"",body:"",source:"",project:params.get("project")||"",subjects:params.get("subject")?[params.get("subject")]:[],priority:"",step:"",target:"",effort:"",kind:"entry"};
  showModal(n?"Edit note":"New entry",'<form class="stack" id="entry-form">'+
    '<label>Title <input name="title" maxlength="200" placeholder="Optional title" value="'+esc(f.title)+'"></label>'+
    '<label>Notes<textarea autofocus class="editor" name="body" rows="5" maxlength="100000" placeholder="What did you try, learn, or change?">'+esc(f.body)+'</textarea></label>'+
    '<div class="grid2"><label>Project<input list="known-projects" name="project" maxlength="100" value="'+esc(f.project)+'" placeholder="Optional"></label>'+
    '<datalist id="known-projects">'+options(unique(state.entries.map(e=>e.project)))+'</datalist><label>Subjects<input name="subjects" value="'+esc(f.subjects.join(", "))+'" placeholder="Separate with commas"></label></div>'+
    '<label>Source link<input type="url" name="source" maxlength="2048" placeholder="https://…" value="'+esc(f.source)+'"></label>'+
    '<div><button type="button" class="btn" data-action="editor-attach">'+icon("attach")+'Add images</button><input hidden multiple id="editor-picker" type="file" accept="image/png,image/jpeg,image/webp,image/gif"><div class="files" id="editor-files"></div></div>'+
    '<fieldset class="stack"><legend>Dashboard</legend><label>Attention<select name="priority" aria-label="Attention">'+
    [["","Journal only"],["A","A · Hard deadline"],["B","B · Worth revisiting"],["C","C · Change of pace"]].map(([v,l])=>'<option value="'+v+'"'+(f.priority===v?' selected':'')+'>'+l+'</option>').join("")+'</select></label>'+
    '<div class="stack" id="step-fields"><label>Next step<input name="step" maxlength="200" value="'+esc(f.step)+'"></label><div class="grid2">'+
    '<label><span id="date-title">Revisit date</span><input type="date" name="target" value="'+esc(f.target)+'"></label><label>Time or energy<input name="effort" maxlength="60" placeholder="e.g. 10 minutes" value="'+esc(f.effort)+'"></label></div>'+
    (n?.done?'<label class="checkrow"><input type="checkbox" name="done" checked>Step completed</label>':'')+'</div></fieldset>'+
    (n?.kind==="jot"?'<label class="checkrow"><input type="checkbox" name="promote">Move this jot into the journal</label>':'')+
    '<p class="notice" role="alert"></p><div class="dialog-foot">'+(n?'<button type="button" class="link-btn danger" data-action="delete-entry">Delete note</button>':'')+
    '<button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary" type="submit">Save '+(n?"changes":"entry")+'</button></div></form>');
  syncPriority();
  renderFiles("editor");
}
function syncPriority() {
  const f=$("#entry-form"), p=f.elements.priority.value;
  $("#step-fields").hidden=!p;
  f.elements.step.required=Boolean(p);
  f.elements.target.required=p==="A";
  $("#date-title").textContent=p==="A"?"Hard deadline":"Revisit date (optional)";
}
function openCollector(id) {
  showModal("Collect into a draft",'<form id="collector" class="stack"><label>Draft title<input name="title" maxlength="200" required autofocus></label><label>Format<select name="kind" aria-label="Format">'+options(["Case study","Walkthrough"])+'</select></label>'+
    '<fieldset><legend>Include notes</legend><div class="pick-list">'+(state.entries.map(n=>'<label class="checkrow"><input type="checkbox" name="notes" value="'+n.id+'"'+(n.id===id?' checked':'')+'><span>'+esc(noteTitle(n))+'<br><span class="meta">'+esc(n.project||"Scratch & journal")+' · '+friendly(n.created)+'</span></span></label>').join("")||'<p class="empty">Start with a blank draft.</p>')+'</div></fieldset>'+
    '<p class="notice" role="alert"></p><div class="dialog-foot"><button type="button" class="btn" data-action="close">Cancel</button><button type="submit" class="btn primary">Create draft</button></div></form>');
}
function draftText(kind, ids) {
  const blocks=ids.map(entryById).filter(Boolean).sort((a,b)=>a.created.localeCompare(b.created)).map(n=>{
    const lines=["### "+noteTitle(n),n.body,n.source?'<'+n.source+'>':"",...n.images.map(i=>'!['+i.name.replace(/[\[\]\\]/g,"")+'](/media/'+i.id+')')];
    return lines.filter(Boolean).join("\n\n");
  }).join("\n\n");
  return kind==="Case study"?["## Outcome","## What I tried and why",blocks,"## What changed","## What I learned"].filter(Boolean).join("\n\n"):
    ["## What you’ll build","## Before you start","## Steps",blocks,"## What to watch for"].filter(Boolean).join("\n\n");
}
function showError(where,error) {
  const target=where?.querySelector(".notice");
  if (target) target.textContent=error.message;
  else notify(error.message);
}
async function saveDraft(form) {
  const draft=state.drafts.find(d=>d.id===form.dataset.id);
  await request("/api/drafts/"+draft.id,"PUT",{...draft,...Object.fromEntries(new FormData(form))});
  draftDirty=false;
  await refreshState();
}
async function submit(form) {
  if (form.id==="restore-form") {
    const file=form.elements.backup.files[0];
    if (!file || !confirm("Replace all saved journal data with the contents of "+file.name+"?")) return;
    const status=form.querySelector('[role="status"]');
    status.textContent="Restoring journal…";
    try {
      const response=await fetch("/api/backup", {method:"POST", body:file, headers:{
        "Content-Type":"application/octet-stream", "X-Fieldnotes-Generation":state.generation || "initial"
      }});
      const result=await response.json();
      if (!response.ok) throw Error(result.error || "Restore failed.");
    } catch(error) {
      status.textContent="";
      throw error;
    }
    form.reset();
    status.textContent="Journal restored.";
    await refreshState();
    nav(locationParts().page);
  } else if (form.id==="scratch-form") {
    const body=$("#jot").value;
    if (!body.trim()&&!scratchImages.length) throw Error("Add a thought, link, or image first.");
    const images=await encodeFiles(scratchImages);
    await request("/api/entries","POST",{kind:"jot",body,images});
    cacheScratch(""); scratchImages=[];
    await refreshState(); render(); notify("Jot saved"); $("#jot")?.focus();
  } else if (form.id==="entry-form") {
    const data=Object.fromEntries(new FormData(form));
    data.subjects=data.subjects.split(",").map(s=>s.trim()).filter(Boolean);
    data.kind=(editorNote?.kind==="jot" && !data.promote)?"jot":"entry";
    data.done=Boolean(data.done);
    data.version=editorNote?.version;
    data.images=await encodeFiles(editorImages);
    data.remove_images=discardImages;
    const result=await request("/api/entries"+(editorNote?"/"+editorNote.id:""),editorNote?"PUT":"POST",data);
    closeModal(true); await refreshState(); navigate("#entry/"+result.id); notify("Note saved");
  } else if (form.id==="collector") {
    const data=new FormData(form), kind=data.get("kind");
    const result=await request("/api/drafts","POST",{title:data.get("title"),kind,body:draftText(kind,data.getAll("notes"))});
    closeModal(true); await refreshState(); navigate("#draft/"+result.id); notify("Draft created");
  } else if (form.id==="draft-form") {
    await saveDraft(form); notify("Draft saved");
  }
}
function navigate(hash) { if (location.hash===hash) render(); else location.hash=hash; }
document.addEventListener("submit",async e=>{
  e.preventDefault();
  const form=e.target;
  if (form.id==="filters" || form.dataset.busy) return;
  form.dataset.busy="1"; const notice=form.querySelector(".notice"); if (notice) notice.textContent="";
  const buttons=[...form.querySelectorAll("button")]; buttons.forEach(b=>b.disabled=true);
  form.inert=true;
  try { await submit(form); } catch(err) { showError(form,err); }
  finally { buttons.forEach(b=>b.disabled=false); form.inert=false; delete form.dataset.busy; }
});
async function handleAction(button) {
  const {action,id,scope,index}=button.dataset;
  if (action==="new" || action==="edit") openEditor(entryById(id));
  else if (action==="close") closeModal();
  else if (action==="collect") openCollector(id);
  else if (action.endsWith("-attach")) $("#"+action.replace("-attach","-picker")).click();
  else if (action==="remove-file") {
    const list=scope==="scratch"?scratchImages:editorImages;
    const [removed]=list.splice(Number(index),1);
    if (scope==="editor") { if (removed.id) discardImages.push(removed.id); modalDirty=true; }
    renderFiles(scope);
  } else if (action==="copy-link") {
    await navigator.clipboard.writeText(location.href); notify("Entry link copied");
  } else if (action==="bookmark") {
    const n=entryById(id);
    await request("/api/entries/"+id,"PUT",{...n,images:[],bookmark_action:n.pinned?"unpin":"pin"});
    await refreshState(); render(); notify(n.pinned?"Project bookmark removed":"Pinned to the project timeline");
  } else if (action==="complete") {
    const n=entryById(id);
    await request("/api/entries/"+id,"PUT",{...n,images:[],done:true});
    await refreshState(); render(); notify("Step completed. Note kept in your journal.");
  } else if (action==="delete-entry") {
    if (!confirm("Delete this note and its images? Images used in saved drafts are kept.")) return;
    await request("/api/entries/"+editorNote.id,"DELETE",{version:editorNote.version});
    closeModal(true); await refreshState(); navigate("#journal"); notify("Note deleted");
  } else if (action==="delete-draft") {
    if (!confirm("Delete this draft? Its original journal entries will still be available.")) return;
    const d=state.drafts.find(d=>d.id===locationParts().id);
    await request("/api/drafts/"+d.id,"DELETE",{version:d.version});
    draftDirty=false; await refreshState(); navigate("#drafts"); notify("Draft deleted");
  } else if (action==="export") {
    const form=$("#draft-form");
    if (!form.reportValidity()) return;
    await saveDraft(form);
    const a=document.createElement("a"); a.href="/export/"+form.dataset.id; a.download="fieldnotes-draft.zip"; a.click(); notify("Saved draft for export");
  }
}
document.addEventListener("click",async e=>{
  const button=e.target.closest("[data-action]");
  if (!button || button.disabled) return;
  button.disabled=true;
  try { await handleAction(button); } catch(err) { showError(button.closest("form"),err); }
  finally { button.disabled=false; }
});
document.addEventListener("input",e=>{
  if (modal.contains(e.target)) modalDirty=true;
  if (e.target.closest("#draft-form")) draftDirty=true;
  if (e.target.id==="jot") cacheScratch(e.target.value);
  if (e.target.closest("#filters")) {
    const params=new URLSearchParams(new FormData($("#filters")));
    for (const key of ["project","subject","q"]) if (!params.get(key)) params.delete(key);
    const hash="#journal"+(params.size?"?"+params:"");
    history.replaceState(null,"",hash); lastRoute=hash;
    if (e.target.tagName==="SELECT") render(); else filterNotes();
  }
});
document.addEventListener("change",e=>{
  if (e.target.name==="priority") syncPriority();
  if (e.target.id?.endsWith("-picker")) {
    const scope=e.target.id.split("-")[0];
    try { addFiles(scope,e.target.files); } catch(err) {showError(e.target.closest("form"),err);}
    e.target.value="";
  }
});
for (const eventName of ["dragover","drop"]) {
  document.addEventListener(eventName,e=>{
    const form=e.target.closest("form");
    if (!form || !["entry-form","scratch-form"].includes(form.id) || !Array.from(e.dataTransfer?.types||[]).includes("Files")) return;
    e.preventDefault();
    if (eventName==="drop") {
      try { addFiles(form.id==="entry-form"?"editor":"scratch",e.dataTransfer.files); }
      catch(err) { showError(form,err); }
    }
  });
}
document.addEventListener("paste",e=>{
  const form=e.target.closest("form");
  if (!form || !["entry-form","scratch-form"].includes(form.id)) return;
  const files=Array.from(e.clipboardData?.files||[]);
  if (!files.length) return;
  e.preventDefault(); try {addFiles(form.id==="entry-form"?"editor":"scratch",files);}catch(err){showError(form,err);}
});
document.addEventListener("keydown", e=>{
  if ((e.ctrlKey||e.metaKey) && e.key==="Enter") {
    const form=e.target.closest("form");
    if (form) { e.preventDefault(); form.requestSubmit(); }
  }
});
modal.addEventListener("cancel",e=>{e.preventDefault();closeModal();});
window.addEventListener("beforeunload",e=>{
  if (draftDirty||modalDirty||scratchImages.length) {e.preventDefault(); e.returnValue="";}
});
window.addEventListener("hashchange",()=>{
  if ((draftDirty||modalDirty) && !confirm("Leave and discard unsaved edits?")) { history.replaceState(null,"",lastRoute||"#dashboard"); return; }
  if (modal.open) closeModal(true);
  draftDirty=false; lastRoute=location.hash;
  render(); window.scrollTo(0,0); main.focus({preventScroll:true});
});
async function start() {
  try { await refreshState(); lastRoute=location.hash || "#dashboard"; render(); }
  catch(err) { main.innerHTML='<p class="notice" role="alert">'+esc(err.message)+'</p><button class="btn" id="retry">Try again</button>';$("#retry").onclick=start; }
}
start();
