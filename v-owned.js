// 소장도서: 직접 입력 또는 책장 사진 판독, 분야별 책장으로 관리
import * as db from './db.js';
import { S } from './db.js';
import { esc, openModal, toast, confirmBox } from './ui.js';
import { fileToCanvas, recognizeSpine } from './ocr.js';
import { photoEditor } from './cert.js';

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
function cleanTitle(s) { return String(s || '').replace(/[|•·▪■□◆◇★☆]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\d.,:;()\[\]{}]+|[\s\d.,:;()\[\]{}]+$/g, '').trim(); }
function getLines(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(cleanTitle).filter(x => x.length >= 2 && x.length <= 90 && /[가-힣a-zA-Z]/.test(x));
  const seen = new Set();
  return lines.filter(x => { const k = x.replace(/\s/g,'').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 35);
}

async function findBookInfo(q) {
  try { return (await db.api('search', { q, type: 'Title' })).items || []; } catch { return []; }
}
function similarity(a, b) {
  const x = String(a).toLowerCase().replace(/[^가-힣a-z0-9]/g,''), y = String(b).toLowerCase().replace(/[^가-힣a-z0-9]/g,'');
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length > 3 && (y.includes(x) || x.includes(y))) return Math.min(x.length,y.length)/Math.max(x.length,y.length);
  let n=0; for(const ch of x) if(y.includes(ch)) n++;
  return n/Math.max(x.length,y.length);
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
    ${!owned.length ? `<section class="owned-empty card"><div class="owned-empty-icon">▤</div><h2>내 책장을 채워보세요</h2><p class="muted">책장 사진에서 책등을 읽어 등록하거나, 한 권씩 직접 입력할 수 있어요.</p><div class="row center gap wrap"><button class="btn primary" data-scan>책장 사진으로 추가</button><button class="btn" data-manual>직접 추가</button></div></section>` : cats.length ? cats.map((cat, ci) => {
      const books = list.filter(b => (b.category || '미분류') === cat), read = books.filter(b => b.is_read).length;
      return `<section class="owned-category"><div class="owned-cat-head"><span class="owned-dot" style="--cat:${color(cat)}"></span><h2>${esc(cat)}</h2><span class="owned-cat-count">${books.length}</span><span class="owned-read-count">읽음 ${read}</span></div><div class="owned-shelf" style="--cat:${color(cat)}"><div class="owned-spines">${books.map((b,i) => `<article class="owned-spine ${b.is_read?'is-read':''}" style="--spine:${color(b.title)};--h:${150 + hash(b.title)%52}px" title="${esc(b.title)}${b.author ? ' · '+esc(b.author):''}">
        <button class="spine-read" type="button" data-read="${b.id}" aria-label="${b.is_read?'읽음 해제':'읽음 표시'}: ${esc(b.title)}">${b.is_read?'✓':'○'}</button><button class="spine-photo ${b.photo_path?'has-photo':''}" type="button" data-photo="${b.id}" aria-label="${b.photo_path?'사진 보기 또는 변경':'사진 추가'}: ${esc(b.title)}" title="${b.photo_path?'사진 보기/변경':'사진 추가'}">▣</button><span class="spine-title">${esc(b.title)}</span>${b.author?`<span class="spine-author">${esc(b.author)}</span>`:''}<button class="spine-del" type="button" data-del="${b.id}" aria-label="${esc(b.title)} 삭제">×</button>
      </article>`).join('')}</div><div class="owned-rail"></div></div></section>`;
    }).join('') : `<p class="card muted owned-none">검색 결과가 없어요.</p>`}
    ${owned.length ? `<div class="owned-bottom-actions"><button class="btn owned-photo" data-scan>▣ 책장 사진으로 추가</button><button class="btn owned-manual" data-manual>＋ 직접 추가</button></div>` : ''}
    <p class="owned-note muted small">책등 인식은 초안으로 표시돼요. 제목과 정보를 확인한 뒤 직접 저장을 눌러야 책장에 추가됩니다.</p>`;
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
  const m=openModal(`<h3>책 사진 ${book.photo_path?'보기·변경':'추가'}</h3><p class="muted small">${esc(book.title)}</p>
    <div class="owned-photo-preview"><p class="muted small" data-photo-empty>사진을 선택하면 미리보기가 여기에 표시돼요.</p><img class="hidden" data-photo-img alt="${esc(book.title)} 사진 미리보기"></div>
    <label class="btn block owned-file">사진 찍기·고르기<input type="file" accept="image/*" capture="environment" hidden data-photo-file></label>
    <p class="muted small" data-photo-status>사진은 계정의 비공개 저장소에 보관돼요.</p>
    <div class="row end gap mt"><button class="btn danger" type="button" data-photo-remove ${book.photo_path?'':'disabled'}>사진 삭제</button><span class="grow"></span><button class="btn" type="button" data-photo-cancel>닫기</button><button class="btn primary" type="button" data-photo-save disabled>사진 저장</button></div>`,{wide:true});
  const input=m.el.querySelector('[data-photo-file]'),img=m.el.querySelector('[data-photo-img]'),empty=m.el.querySelector('[data-photo-empty]'),status=m.el.querySelector('[data-photo-status]'),save=m.el.querySelector('[data-photo-save]');
  let selected=null,previewUrl=null,busy=false;const initialPhotoPath=book.photo_path||null;
  if(initialPhotoPath){status.textContent='저장된 사진을 불러오는 중…';db.photoUrl(initialPhotoPath).then(url=>{if(!url){if(!selected)status.textContent='저장된 사진을 불러오지 못했어요. 새 사진을 선택할 수 있어요.';return;}if(selected)return;img.src=url;img.classList.remove('hidden');empty.classList.add('hidden');status.textContent='현재 사진이에요. 새 사진을 선택하면 교체할 수 있어요.';}).catch(()=>{status.textContent='저장된 사진을 불러오지 못했어요. 새 사진을 선택할 수 있어요.';});}
  input.onchange=e=>{const file=e.target.files[0];input.value='';if(!file)return;if(!file.type.startsWith('image/')){status.textContent='이미지 파일을 선택해 주세요.';return;}if(file.size>25*1024*1024){status.textContent='사진 파일은 25MB 이하로 선택해 주세요.';return;}selected=file;if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(file);img.src=previewUrl;img.classList.remove('hidden');empty.classList.add('hidden');save.disabled=false;status.textContent='선택한 사진이에요. 저장하면 크기를 줄여 비공개 보관합니다.';};
  m.el.querySelector('[data-photo-cancel]').onclick=()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);m.close();};
  save.onclick=async()=>{if(!selected||busy)return;busy=true;save.disabled=true;status.textContent='사진을 저장하는 중이에요…';let newPath=null,saved=false;const oldPath=initialPhotoPath;try{const blob=await bookPhotoBlob(selected);newPath=await db.uploadPhoto(blob,'owned-book.jpg');await persistOwned(owned.map(b=>b.id===bookId?{...b,photo_path:newPath,updated_at:new Date().toISOString()}:b));saved=true;if(oldPath)await db.removePhoto(oldPath).catch(()=>{});if(previewUrl)URL.revokeObjectURL(previewUrl);m.close();toast('책 사진을 저장했어요');renderShelf(el);}catch(err){if(newPath&&!saved)await db.removePhoto(newPath).catch(()=>{});status.textContent='사진 저장에 실패했어요: '+err.message;busy=false;save.disabled=false;}};
  m.el.querySelector('[data-photo-remove]').onclick=async()=>{if(!initialPhotoPath||busy||!await confirmBox(`‘${book.title}’의 사진을 삭제할까요?`,'사진 삭제'))return;busy=true;try{await persistOwned(owned.map(b=>b.id===bookId?{...b,photo_path:null,updated_at:new Date().toISOString()}:b));await db.removePhoto(initialPhotoPath).catch(()=>{});if(previewUrl)URL.revokeObjectURL(previewUrl);m.close();toast('책 사진을 삭제했어요');renderShelf(el);}catch(err){status.textContent='사진 삭제에 실패했어요: '+err.message;busy=false;}};
}
function scanModal(el) {
  const st={rows:[],busy:false,source:null};
  const m=openModal(`<h3>책장 사진으로 추가</h3><p class="muted small">책장 전체나 책등 전체를 읽으면 제목이 섞일 수 있어요. 사진에서 <b>책등의 제목 글자 부분만 좁게 드래그해 자르고</b> 한 제목씩 판독하세요. 인식률이 낮으면 직접 고친 뒤 저장할 수 있어요.</p>
    <label class="btn primary block file-btn owned-file">사진 찍기·고르기<input type="file" accept="image/*" capture="environment" hidden data-file></label>
    <p class="muted small" data-status>사진은 판독에만 사용하고 저장하지 않아요.</p>
    <div class="row gap wrap hidden" data-crop-actions><button class="btn" type="button" data-read-spine>제목 부분 선택·판독</button><button class="btn small" type="button" data-read-another>다른 제목 추가 판독</button></div>
    <div data-step2 class="hidden"><label>인식한 글자 <span class="muted small">책등 하나씩 읽은 결과예요. 틀린 제목은 직접 고쳐 주세요.</span><textarea class="w100 mt" rows="8" data-raw></textarea></label><div class="row end mt"><button class="btn primary" type="button" data-prepare>제목 후보 만들기</button></div></div>
    <div class="owned-candidates" data-candidates></div>
    <div class="row end gap mt"><button class="btn" type="button" data-close>닫기</button><button class="btn primary" type="button" data-save disabled>확인한 책 저장</button></div>`,{wide:true});
  const status=m.el.querySelector('[data-status]'), input=m.el.querySelector('[data-file]'), raw=m.el.querySelector('[data-raw]');
  const chooseSpine=()=>{
    if(!st.source||st.busy)return;
    st.busy=true; m.el.querySelectorAll('[data-read-spine],[data-read-another]').forEach(b=>b.disabled=true);
    photoEditor(st.source,async crop=>{
      try{
        const sameSize=(crop.width===st.source.width&&crop.height===st.source.height)||(crop.width===st.source.height&&crop.height===st.source.width);
        const areaRatio=(crop.width*crop.height)/(st.source.width*st.source.height);
        if(sameSize||areaRatio>0.8){status.textContent='제목 글자 영역이 충분히 좁혀지지 않았어요. 제목 부분만 좁게 드래그한 뒤 자르기 적용을 눌러 주세요.';return;}
        const result=await recognizeSpine(crop,t=>{status.textContent=t;});
        const text=(result.text||'').trim();
        if(text){m.el.querySelector('[data-step2]').classList.remove('hidden');raw.value=[raw.value.trim(),text].filter(Boolean).join('\n');const confidence=Number.isFinite(result.confidence)?Math.round(result.confidence):null;const quality=confidence!==null&&confidence<60?' · 인식률이 낮아 직접 수정이 필요할 수 있어요.':'';status.textContent=`판독 완료${confidence!==null?` · 신뢰도 ${confidence}%`:''}${quality}. 제목을 확인하고, 필요하면 다른 제목도 추가 판독하세요.`;}
        else status.textContent='글자를 찾지 못했어요. 책등 영역을 더 크게 자르거나 제목을 직접 입력해 주세요.';
      }catch(err){status.textContent='판독에 실패했어요: '+err.message+' · 제목을 직접 입력할 수 있어요.';}
      finally{st.busy=false;m.el.querySelectorAll('[data-read-spine],[data-read-another]').forEach(b=>b.disabled=false);}
    });
  };
  input.onchange=async e=>{const file=e.target.files[0];input.value='';if(!file)return;status.textContent='사진을 준비하는 중이에요…';input.disabled=true;
    try{st.source=await fileToCanvas(file,2600);m.el.querySelector('[data-crop-actions]').classList.remove('hidden');status.textContent='사진을 준비했어요. 제목 부분 선택·판독을 눌러 책등의 제목 글자만 좁게 잘라 주세요.';}
    catch(err){status.textContent='사진을 열지 못했어요: '+err.message;}
    finally{input.disabled=false;}};
  m.el.querySelector('[data-read-spine]').onclick=chooseSpine;
  m.el.querySelector('[data-read-another]').onclick=chooseSpine;
  const searchRow=async row=>{const known=S.books.find(b=>similarity(row.title,b.title)===1);if(known){row.title=known.title;row.author=known.author||row.author;row.publisher=known.publisher||row.publisher;row.isbn13=known.isbn13||'';row.cover_url=known.cover_url||'';row.category=catFrom(known.genre);row.selected={...known};row.results=[];drawRows();return;}row.loading=true;drawRows();const results=await findBookInfo(row.title);row.loading=false;row.results=results.slice(0,5);if(row.results.length){const best=[...row.results].sort((a,b)=>similarity(row.title,b.title)-similarity(row.title,a.title))[0];if(similarity(row.title,best.title)>=.62){row.selected=best;row.title=best.title;row.author=best.author||row.author;row.publisher=best.publisher||row.publisher;row.isbn13=best.isbn13||'';row.cover_url=best.cover_url||'';row.category=catFrom(best.aladin_category);}}drawRows();};
  const drawRows=()=>{const box=m.el.querySelector('[data-candidates]');box.innerHTML=st.rows.map((r,i)=>`<article class="owned-candidate" data-row="${i}"><div class="row gap"><label class="grow">제목<input data-v="title" value="${esc(r.title)}"></label><button type="button" class="btn small ghost" data-search="${i}" ${r.loading?'disabled':''}>${r.loading?'검색 중…':'정보 찾기'}</button><button type="button" class="btn small ghost danger" data-remove="${i}" aria-label="후보 삭제">×</button></div>
      <div class="row gap"><label class="grow">저자<input data-v="author" value="${esc(r.author||'')}" placeholder="저자"></label><label class="grow">출판사<input data-v="publisher" value="${esc(r.publisher||'')}" placeholder="출판사"></label></div>
      <div class="row gap"><label class="grow">분야<select data-v="category">${catOptions(r.category||'미분류')}</select></label><label class="check"><input data-v="is_read" type="checkbox" ${r.is_read?'checked':''}> 읽음</label></div>
      ${r.selected?`<div class="muted small">검색 자동완성: ${esc(r.selected.title)}${r.selected.author?' · '+esc(r.selected.author):''}</div>`:''}
      ${r.results?.length?`<div class="owned-suggestions"><span class="muted small">다른 검색 결과</span>${r.results.map((a,j)=>`<button type="button" class="btn small ${r.selected?.isbn13===a.isbn13?'primary':''}" data-pick="${i}:${j}">${esc(a.title)}${a.author?' · '+esc(a.author):''}</button>`).join('')}</div>`:''}</article>`).join('');
    box.querySelectorAll('[data-v]').forEach(inp=>inp.oninput=()=>{const row=st.rows[+inp.closest('[data-row]').dataset.row];row[inp.dataset.v]=inp.type==='checkbox'?inp.checked:inp.value;});
    box.querySelectorAll('[data-search]').forEach(b=>b.onclick=()=>{const r=st.rows[+b.dataset.search];r.title=m.el.querySelector(`[data-row="${b.dataset.search}"] [data-v="title"]`).value.trim();if(r.title)searchRow(r);});
    box.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>{st.rows.splice(+b.dataset.remove,1);drawRows();});
    box.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>{const [i,j]=b.dataset.pick.split(':').map(Number),r=st.rows[i],a=r.results[j];r.selected=a;r.title=a.title;r.author=a.author||'';r.publisher=a.publisher||'';r.isbn13=a.isbn13||'';r.cover_url=a.cover_url||'';r.category=catFrom(a.aladin_category);drawRows();});
    m.el.querySelector('[data-save]').disabled=!st.rows.length;
  };
  m.el.querySelector('[data-prepare]').onclick=async()=>{st.rows=getLines(m.el.querySelector('[data-raw]').value).map(title=>({title,author:'',publisher:'',category:'미분류',is_read:false,results:[],selected:null,loading:false}));drawRows();if(!st.rows.length){status.textContent='책 제목 후보가 없어요. 글자를 고친 뒤 다시 눌러 주세요.';return;}status.textContent=`${st.rows.length}개 제목 후보를 만들었어요. 앞의 12권은 도서 정보를 자동으로 찾아볼게요.`;for(const r of st.rows.slice(0,12))await searchRow(r);};
  m.el.querySelector('[data-save]').onclick=async()=>{const b=m.el.querySelector('[data-save]');b.disabled=true;try{for(const r of st.rows){if(!r.title.trim())continue;await saveOwned({title:r.title.trim(),author:r.author?.trim()||null,publisher:r.publisher?.trim()||null,category:r.category||'미분류',is_read:!!r.is_read,isbn13:r.isbn13||null,cover_url:r.cover_url||null,source:'scan'});}m.close();toast(`${st.rows.length}권을 소장도서에 추가했어요`);renderShelf(el);}catch(err){toast('일부 저장에 실패했어요: '+err.message);b.disabled=false;}};
  m.el.querySelector('[data-close]').onclick=()=>m.close();
}
export async function renderOwned(el) {
  el.innerHTML='<div class="card muted">소장도서를 불러오는 중…</div>';
  try{await loadOwned();renderShelf(el);}catch(e){el.innerHTML=`<div class="card error">소장도서를 불러오지 못했어요: ${esc(e.message)}<p class="muted small">데이터베이스 테이블 준비가 필요할 수 있어요.</p></div>`;}
}
