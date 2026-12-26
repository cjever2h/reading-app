// 소장도서: 직접 입력 또는 책장 사진 판독, 분야별 책장으로 관리
import * as db from './db.js';
import { S } from './db.js';
import { esc, openModal, toast, confirmBox } from './ui.js';
import { fileToCanvas } from './ocr.js';
import { readShelf, groupBooks, matchBook, titleQueries } from './shelf-ocr.js';

const CATS = ['한국소설','외국소설','시·에세이','인문·교양','경제·경영','자기계발','역사','어린이·청소년','기타','미분류'];
const COLORS = ['#d97e86','#9d70b1','#96a856','#d19a50','#618e9d','#c86e52','#6e7fa9','#8b9b72','#a47b61','#7b817d'];
let owned = [], query = '', onlyUnread = false;
const hash = s => [...String(s)].reduce((a,c) => (a * 31 + c.charCodeAt(0)) | 0, 7) >>> 0;
const color = s => COLORS[hash(s) % COLORS.length];
const catFrom = s => {
  const t = String(s || '').toLowerCase();
  if (/한국소설|국내소설|한국문학/.test(t)) return '한국소설';
  if (/외국소설|해외소설|영미|일본문학|중국문학|세계문학/.test(t)) return '외국소설';
  if (/시\/에세이|시·에세이|시집|에세이|수필/.test(t)) return '시·에세이';
  if (/경제|경영|투자|재테크/.test(t)) return '경제·경영';
  if (/자기계발|성공|습관|처세/.test(t)) return '자기계발';
  if (/역사/.test(t)) return '역사';
  if (/어린이|청소년|아동/.test(t)) return '어린이·청소년';
  if (/인문|철학|교양|사회|과학/.test(t)) return '인문·교양';
  return '미분류';
};
async function loadOwned() {
  const list = S.settings?.data?.owned_books;
  owned = Array.isArray(list) ? [...list] : [];
}
async function persistOwned(next) {
  const data = { ...(S.settings.data || {}), owned_books: next };
  await db.saveSettings({ data });
  owned = next;
}
async function saveOwned(row) {
  const stamp = new Date().toISOString();
  const item = { id: crypto.randomUUID(), ...row, created_at: stamp, updated_at: stamp };
  await persistOwned([...owned, item]);
  return item;
}
async function bookPhotoBlob(file) {
  if(!file?.type?.startsWith('image/')) throw new Error('이미지 파일만 선택해 주세요.');
  const canvas=await fileToCanvas(file,1600);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('사진을 변환하지 못했어요.')),'image/jpeg',0.84));
}
function catOptions(selected = '미분류') { return CATS.map(c => `<option value="${esc(c)}" ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join(''); }
async function findBookInfo(q) {
  try { return (await db.api('search', { q, type: 'Title' })).items || []; } catch { return []; }
}
function renderShelf(el) {
  const list = owned.filter(b => (!onlyUnread || !b.is_read) && (!query || `${b.title} ${b.author || ''} ${b.category}`.toLowerCase().includes(query.toLowerCase())));
  const cats = [...new Set(list.map(b => b.category || '미분류'))].sort((a,b) => CATS.indexOf(a)-CATS.indexOf(b));
  const totalRead = owned.filter(b => b.is_read).length;
  el.innerHTML = `
    <section class="owned-head">
      <div><div class="eyebrow">MY BOOKSHELF</div><h1>소장도서</h1><p class="muted">내 책장을 기록하고 분야별로 모아봐요.</p></div>
      <div class="owned-total"><b>${owned.length}</b><span>보유</span><i></i><b>${totalRead}</b><span>읽음</span></div>
    </section>
    <section class="owned-tools"><label class="owned-search"><span aria-hidden="true">⌕</span><input type="search" value="${esc(query)}" placeholder="제목·저자·분야 검색" data-q></label><button type="button" class="btn small ${onlyUnread?'primary':''}" data-unread>${onlyUnread?'읽지 않은 책':'전체 책'}</button></section>
    ${!owned.length ? `<section class="owned-empty card"><div class="owned-empty-icon">▤</div><h2>내 책장을 채워보세요</h2><p class="muted">책장 사진 한 장으로 여러 권을 등록하거나, 한 권씩 직접 입력할 수 있어요.</p><div class="row center gap wrap"><button class="btn primary" data-scan>책장 사진으로 추가</button><button class="btn" data-manual>직접 추가</button></div></section>` : cats.length ? cats.map((cat, ci) => {
      const books = list.filter(b => (b.category || '미분류') === cat), read = books.filter(b => b.is_read).length;
      return `<section class="owned-category"><div class="owned-cat-head"><span class="owned-dot" style="--cat:${color(cat)}"></span><h2>${esc(cat)}</h2><span class="owned-cat-count">${books.length}</span><span class="owned-read-count">읽음 ${read}</span></div><div class="owned-shelf" style="--cat:${color(cat)}"><div class="owned-spines">${books.map((b,i) => `<article class="owned-spine ${b.is_read?'is-read':''}" style="--spine:${color(b.title)};--h:${150 + hash(b.title)%52}px" title="${esc(b.title)}${b.author ? ' · '+esc(b.author):''}">
        <button class="spine-read" type="button" data-read="${b.id}" aria-label="${b.is_read?'읽음 해제':'읽음 표시'}: ${esc(b.title)}">${b.is_read?'✓':'○'}</button><button class="spine-photo ${b.cover_url?'has-photo':''}" type="button" data-photo="${b.id}" aria-label="${b.cover_url?'온라인 표지 보기 또는 변경':'온라인 서점 표지 찾기'}: ${esc(b.title)}" title="${b.cover_url?'표지 보기/변경':'온라인 표지 찾기'}">▣</button><span class="spine-title">${esc(b.title)}</span>${b.author?`<span class="spine-author">${esc(b.author)}</span>`:''}<button class="spine-del" type="button" data-del="${b.id}" aria-label="${esc(b.title)} 삭제">×</button>
      </article>`).join('')}</div><div class="owned-rail"></div></div></section>`;
    }).join('') : `<p class="card muted owned-none">검색 결과가 없어요.</p>`}
    ${owned.length ? `<div class="owned-bottom-actions"><button class="btn owned-photo" data-scan>▣ 책장 사진으로 추가</button><button class="btn owned-manual" data-manual>＋ 직접 추가</button></div>` : ''}
    <p class="owned-note muted small">사진으로 읽은 책은 제목을 확인하고 등록 버튼을 눌러야 책장에 추가됩니다.</p>`;
  el.querySelector('[data-q]').oninput = e => { query=e.target.value; const pos=e.target.selectionStart; renderShelf(el); const inp=el.querySelector('[data-q]'); inp.focus(); inp.setSelectionRange(pos,pos); };
  el.querySelector('[data-unread]').onclick = () => { onlyUnread=!onlyUnread; renderShelf(el); };
  el.querySelectorAll('[data-manual]').forEach(b=>b.onclick=()=>manualModal(el));
  el.querySelectorAll('[data-scan]').forEach(b=>b.onclick=()=>scanModal(el));
  el.querySelectorAll('[data-read]').forEach(b=>b.onclick=async()=>{const item=owned.find(x=>x.id===b.dataset.read);if(!item)return;try{await persistOwned(owned.map(x=>x.id===item.id?{...x,is_read:!x.is_read,updated_at:new Date().toISOString()}:x));renderShelf(el);}catch(e){toast('변경하지 못했어요: '+e.message);}});
  el.querySelectorAll('[data-photo]').forEach(b=>b.onclick=()=>photoModal(el,b.dataset.photo));
  el.querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{const item=owned.find(x=>x.id===b.dataset.del);if(!item||!await confirmBox(`‘${item.title}’을(를) 소장도서에서 삭제할까요?`,'삭제'))return;try{await persistOwned(owned.filter(x=>x.id!==item.id));if(item.photo_path)await db.removePhoto(item.photo_path).catch(()=>{});renderShelf(el);}catch(e){toast('삭제하지 못했어요: '+e.message);}});
}
function manualModal(el, initial = {}) {
  const m=openModal(`<h3>${initial.title?'책 정보 확인':'소장도서 직접 추가'}</h3><form class="form owned-form" data-form>
    <label>책 제목<input name="title" required maxlength="180" value="${esc(initial.title||'')}" placeholder="책 제목"></label>
    <div class="row gap"><label class="grow">저자<input name="author" value="${esc(initial.author||'')}" placeholder="저자 (선택)"></label><label class="grow">출판사<input name="publisher" value="${esc(initial.publisher||'')}" placeholder="출판사 (선택)"></label></div>
    <label>분야<select name="category">${catOptions(initial.category||'미분류')}</select></label>
    <label class="check"><input type="checkbox" name="is_read" ${initial.is_read?'checked':''}> 이미 읽은 책</label>
    <div class="row end gap"><button type="button" class="btn" data-cancel>취소</button><button class="btn primary">소장도서에 추가</button></div></form>`);
  const f=m.el.querySelector('[data-form]');m.el.querySelector('[data-cancel]').onclick=()=>m.close();
  f.onsubmit=async e=>{e.preventDefault();const fd=new FormData(f);try{await saveOwned({title:String(fd.get('title')).trim(),author:String(fd.get('author')||'').trim()||null,publisher:String(fd.get('publisher')||'').trim()||null,category:fd.get('category'),is_read:fd.get('is_read')==='on',source:'manual'});m.close();toast('소장도서에 추가했어요');renderShelf(el);}catch(err){toast('저장 실패: '+err.message);}};
}
function photoModal(el, bookId) {
  const book=owned.find(b=>b.id===bookId);if(!book)return;
  const m=openModal(`<h3>온라인 서점 표지 ${book.cover_url?'보기·변경':'찾기'}</h3><p class="muted small">${esc(book.title)}${book.author?' · '+esc(book.author):''}</p>
    <div class="owned-photo-preview"><p class="muted small" data-cover-empty>표지 미리보기가 여기에 표시돼요.</p><img class="hidden" data-cover-preview alt="${esc(book.title)} 온라인 서점 표지"></div>
    <div class="row gap"><input class="grow" data-cover-query value="${esc(book.title)}" aria-label="표지 검색어"><button class="btn primary" type="button" data-cover-search>온라인 서점에서 찾기</button></div>
    <p class="muted small" data-cover-status>책 제목으로 온라인 서점 표지를 검색하고, 맞는 판본을 선택하세요.</p><div class="owned-cover-grid" data-cover-results></div>
    <div class="row end gap mt"><button class="btn danger" type="button" data-cover-remove ${book.cover_url?'':'disabled'}>표지 삭제</button><span class="grow"></span><button class="btn" type="button" data-cover-cancel>닫기</button><button class="btn primary" type="button" data-cover-save disabled>선택한 표지 등록</button></div>`,{wide:true});
  const img=m.el.querySelector('[data-cover-preview]'),empty=m.el.querySelector('[data-cover-empty]'),status=m.el.querySelector('[data-cover-status]'),resultsBox=m.el.querySelector('[data-cover-results]'),query=m.el.querySelector('[data-cover-query]'),searchBtn=m.el.querySelector('[data-cover-search]'),save=m.el.querySelector('[data-cover-save]');
  let selected=null,busy=false;
  const preview=url=>{if(url){img.src=url;img.classList.remove('hidden');empty.classList.add('hidden');}else{img.removeAttribute('src');img.classList.add('hidden');empty.classList.remove('hidden');}};
  if(book.cover_url)preview(book.cover_url);
  const search=async()=>{const q=query.value.trim();if(!q)return;searchBtn.disabled=true;status.textContent='온라인 서점에서 표지를 찾는 중이에요…';resultsBox.innerHTML='';try{const items=await findBookInfo(q);const matches=items.filter(x=>x.cover_url).slice(0,12);if(!matches.length){status.textContent='표지 검색 결과가 없어요. 책 제목을 확인하거나 검색어를 고쳐 보세요.';return;}resultsBox.innerHTML=matches.map((x,i)=>`<button type="button" class="owned-cover-result" data-cover-pick="${i}" aria-label="${esc(x.title)} 표지 선택"><img src="${esc(x.cover_url)}" alt="" loading="lazy" referrerpolicy="no-referrer"><span><b>${esc(x.title)}</b><small>${esc([x.author,x.publisher].filter(Boolean).join(' · '))}</small></span></button>`).join('');resultsBox.querySelectorAll('[data-cover-pick]').forEach(b=>b.onclick=()=>{selected=matches[+b.dataset.coverPick];resultsBox.querySelectorAll('.owned-cover-result').forEach(x=>x.classList.toggle('selected',x===b));preview(selected.cover_url);save.disabled=false;status.textContent=`선택한 표지: ${selected.title}${selected.author?' · '+selected.author:''}. 맞는 판본인지 확인한 뒤 등록하세요.`;});resultsBox.querySelectorAll('img').forEach(i=>i.onerror=()=>{i.classList.add('cover-load-error');i.alt='표지 이미지를 불러오지 못했어요';});status.textContent=`${matches.length}개의 표지 후보를 찾았어요. 맞는 판본을 선택하세요.`;}catch(err){status.textContent='표지 검색에 실패했어요: '+err.message;}finally{searchBtn.disabled=false;}};
  searchBtn.onclick=search;query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();search();}};
  m.el.querySelector('[data-cover-cancel]').onclick=()=>m.close();
  save.onclick=async()=>{if(!selected?.cover_url||busy)return;busy=true;save.disabled=true;searchBtn.disabled=true;status.textContent='표지를 등록하는 중이에요…';const oldPath=book.photo_path||null;try{await persistOwned(owned.map(b=>b.id===bookId?{...b,cover_url:selected.cover_url,isbn13:selected.isbn13||b.isbn13||null,photo_path:null,updated_at:new Date().toISOString()}:b));if(oldPath)await db.removePhoto(oldPath).catch(()=>{});m.close();toast('온라인 서점 표지를 등록했어요');renderShelf(el);}catch(err){status.textContent='표지 등록에 실패했어요: '+err.message;busy=false;save.disabled=false;searchBtn.disabled=false;}};
  m.el.querySelector('[data-cover-remove]').onclick=async()=>{if(!book.cover_url||busy||!await confirmBox(`‘${book.title}’의 온라인 서점 표지를 삭제할까요?`,'표지 삭제'))return;busy=true;try{await persistOwned(owned.map(b=>b.id===bookId?{...b,cover_url:null,photo_path:null,updated_at:new Date().toISOString()}:b));if(book.photo_path)await db.removePhoto(book.photo_path).catch(()=>{});m.close();toast('표지를 삭제했어요');renderShelf(el);}catch(err){status.textContent='표지 삭제에 실패했어요: '+err.message;busy=false;}};
  search();
}
const MAX_SCAN = 15;
const sameBook = (row, b) => (row.isbn13 && b.isbn13 === row.isbn13) || String(b.title).replace(/\s/g,'') === row.title.replace(/\s/g,'');
function fillFromBook(row, book) {
  Object.assign(row, { title: book.title, author: book.author || '', publisher: book.publisher || '', isbn13: book.isbn13 || '', cover_url: book.cover_url || '' });
}
function scanModal(el) {
  const st = { rows: [], run: 0, busy: false };
  const m = openModal(`<h3>책장 사진으로 추가</h3>
    <p class="muted small">책등이 보이게 가까이 찍으면 한 번에 여러 권(최대 ${MAX_SCAN}권)을 읽어요. 자르기는 필요 없어요.</p>
    <div class="owned-pick">
      <label class="btn primary owned-file">사진 찍기<input type="file" accept="image/*" capture="environment" hidden data-file></label>
      <label class="btn owned-file">앨범에서 불러오기<input type="file" accept="image/*" hidden data-file></label>
    </div>
    <p class="muted small" data-status role="status">사진은 이 기기 안에서만 판독하고 저장하지 않아요.</p>
    <img class="owned-scan-preview hidden" data-preview alt="선택한 책장 사진">
    <div class="owned-candidates" data-candidates></div>
    <div class="owned-scan-actions"><button class="btn" type="button" data-close>닫기</button><button class="btn primary" type="button" data-save disabled>선택한 책 등록</button></div>`, { wide: true });
  const $ = sel => m.el.querySelector(sel);
  const status = $('[data-status]'), box = $('[data-candidates]'), saveBtn = $('[data-save]'), preview = $('[data-preview]');
  const inputs = [...m.el.querySelectorAll('[data-file]')];
  const updateSave = () => {
    const n = st.rows.filter(r => r.include && r.title.trim()).length;
    saveBtn.disabled = st.busy || !n;
    saveBtn.textContent = n ? `${n}권 한 번에 등록` : '선택한 책 등록';
  };
  const drawRow = (row, node) => {
    node.className = 'owned-candidate owned-scan-row' + (row.include ? '' : ' off');
    node.innerHTML = `<input type="checkbox" class="owned-scan-check" data-v="include" ${row.include?'checked':''} aria-label="등록할 책으로 선택">
      ${row.cover_url ? `<img class="owned-scan-cover" src="${esc(row.cover_url)}" alt="" referrerpolicy="no-referrer">` : '<span class="owned-scan-cover none">표지 없음</span>'}
      <div class="owned-scan-body">
        <input data-v="title" value="${esc(row.title)}" aria-label="제목">
        <div class="muted small">${esc([row.author, row.publisher].filter(Boolean).join(' · ') || '저자 정보 없음')}</div>
        ${row.note ? `<div class="small warn-t">${esc(row.note)}</div>` : ''}
        ${row.results.length ? `<select data-edition aria-label="다른 책·판본 고르기"><option value="">다른 책·판본 고르기</option>${row.results.map((b,i)=>`<option value="${i}">${esc(b.title)} · ${esc(b.publisher||'')}</option>`).join('')}</select>` : ''}
        <div class="row gap wrap"><select data-v="category" aria-label="분야">${catOptions(row.category)}</select><label class="check"><input type="checkbox" data-v="is_read" ${row.is_read?'checked':''}> 읽음</label><button type="button" class="btn small ghost" data-find>제목으로 다시 찾기</button></div>
      </div>`;
    node.querySelectorAll('[data-v]').forEach(inp => inp.oninput = () => {
      row[inp.dataset.v] = inp.type === 'checkbox' ? inp.checked : inp.value;
      if (inp.dataset.v === 'include') node.classList.toggle('off', !row.include);
      updateSave();
    });
    const choose = async book => {
      fillFromBook(row, book); row.include = true; row.note = ''; drawRow(row, node); updateSave();
      row.category = await categoryOf(book); drawRow(row, node);
    };
    const edition = node.querySelector('[data-edition]');
    if (edition) edition.onchange = () => { const b = row.results[+edition.value]; if (edition.value !== '' && b) choose(b); };
    node.querySelector('[data-find]').onclick = async e => {
      if (!row.title.trim()) return;
      e.target.disabled = true; e.target.textContent = '찾는 중…';
      row.results = (await findBookInfo(row.title.trim())).slice(0, 8);
      if (row.results.length) choose(row.results[0]);
      else { row.note = '검색 결과가 없어요. 제목을 고쳐 보세요.'; drawRow(row, node); }
    };
  };
  const categoryOf = async book => {
    if (book.aladin_category) return catFrom(book.aladin_category);
    if (!book.isbn13) return '미분류';
    try { return catFrom((await db.api('lookup', { isbn: book.isbn13 })).item?.aladin_category); } catch { return '미분류'; }
  };
  const addRow = row => {
    st.rows.push(row);
    const node = document.createElement('article');
    box.appendChild(node);
    drawRow(row, node);
    return node;
  };
  const scan = async file => {
    const run = ++st.run;
    const alive = () => run === st.run && box.isConnected;
    const say = t => { if (alive()) status.textContent = t; };
    st.rows = []; st.busy = true; box.innerHTML = ''; updateSave();
    inputs.forEach(i => i.disabled = true);
    try {
      say('사진을 준비하는 중이에요…');
      const source = await fileToCanvas(file, 2600);
      preview.src = source.toDataURL('image/jpeg', 0.7); preview.classList.remove('hidden');
      const shelf = await readShelf(source, say);
      const groups = groupBooks(shelf).filter(g => titleQueries(g).length);
      const search = async (q, type) => (await db.api('search', { q, type })).items || [];
      let count = 0;
      for (let i = 0; i < groups.length && count < MAX_SCAN && alive(); i++) {
        say(`서점에서 책을 찾는 중이에요… ${i + 1}/${groups.length} (찾은 책 ${count}권)`);
        const found = await matchBook(groups[i], search);
        const good = found.best && found.best.score >= 0.7;
        const bigText = Math.max(...groups[i].map(l => l.size)) >= shelf.height * 0.025 && found.query.replace(/[^가-힣a-zA-Z]/g,'').length >= 4;
        if (!good && !bigText) continue;
        const row = { include: false, title: found.query, author: '', publisher: '', isbn13: '', cover_url: '', category: '미분류', is_read: false, results: found.results, note: '' };
        if (good) {
          fillFromBook(row, found.best.book);
          if (st.rows.some(r => r.isbn13 && r.isbn13 === row.isbn13)) continue;
          if (owned.some(b => sameBook(row, b))) row.note = '이미 소장도서에 있어요.';
          else row.include = true;
          row.category = await categoryOf(found.best.book);
        } else row.note = '정확히 찾지 못했어요. 제목을 고쳐 다시 찾거나 목록에서 골라 주세요.';
        if (!alive()) return;
        addRow(row); count++; updateSave();
      }
      const ready = st.rows.filter(r => r.include).length;
      say(st.rows.length ? `${st.rows.length}권을 읽었고 ${ready}권을 선택해 뒀어요. 제목을 확인한 뒤 아래 버튼을 눌러 주세요.` : '책 제목을 읽지 못했어요. 책등이 크게 보이도록 가까이에서 다시 찍어 주세요.');
    } catch (err) {
      say('판독에 실패했어요: ' + err.message);
    } finally {
      if (run === st.run) { st.busy = false; inputs.forEach(i => i.disabled = false); updateSave(); }
    }
  };
  inputs.forEach(input => input.onchange = () => { const file = input.files[0]; input.value = ''; if (file) scan(file); });
  saveBtn.onclick = async () => {
    const picked = st.rows.filter(r => r.include && r.title.trim());
    if (!picked.length) return;
    saveBtn.disabled = true;
    const stamp = new Date().toISOString();
    const items = picked.map(r => ({ id: crypto.randomUUID(), title: r.title.trim(), author: r.author || null, publisher: r.publisher || null, category: r.category || '미분류', is_read: !!r.is_read, isbn13: r.isbn13 || null, cover_url: r.cover_url || null, source: 'scan', created_at: stamp, updated_at: stamp }));
    try { await persistOwned([...owned, ...items]); m.close(); toast(`${items.length}권을 소장도서에 추가했어요`); renderShelf(el); }
    catch (err) { toast('저장 실패: ' + err.message); updateSave(); }
  };
  $('[data-close]').onclick = () => { st.run++; m.close(); };
}
export async function renderOwned(el) {
  el.innerHTML='<div class="card muted">소장도서를 불러오는 중…</div>';
  try{await loadOwned();renderShelf(el);}catch(e){el.innerHTML=`<div class="card error">소장도서를 불러오지 못했어요: ${esc(e.message)}<p class="muted small">데이터베이스 테이블 준비가 필요할 수 있어요.</p></div>`;}
}
