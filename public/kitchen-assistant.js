import { parseJsonText } from './core.js';
import { nativePlugin } from './native.js';
import { button, h } from './ui.js';

const normalize = text => String(text).toLowerCase().replaceAll('ё','е');
const words = text => normalize(text).match(/[а-яa-z0-9]{3,}/g) || [];
const clip = (text, size) => String(text ?? '').slice(0,size);

function inRange(value,min,max) {
  return (min==null && max==null) || (Number.isFinite(value) && (min==null || value>=min) && (max==null || value<=max));
}

function qualifyingHistory(state,filters) {
  const byId=new Map();
  for (const entry of state.history) {
    if (!inRange(entry.rating,filters.minRating,filters.maxRating) ||
        !inRange(entry.minutes,filters.minActual,filters.maxActual)) continue;
    if (!byId.has(entry.recipeId)) byId.set(entry.recipeId,[]);
    byId.get(entry.recipeId).push(entry);
  }
  for (const entries of byId.values()) entries.sort((a,b)=>b.at-a.at);
  return byId;
}

export function shortlist(recipes,state,query,filters={},history=qualifyingHistory(state,filters)) {
  const tokens = [...new Set(words(query).map(word=>word.slice(0,5)))];
  const needsAttempt=filters.cooked===true || [filters.minRating,filters.maxRating,filters.minActual,filters.maxActual].some(v=>v!=null);
  recipes=recipes.filter(r=>(!needsAttempt || history.has(r.id)) && inRange(r.prep+r.cook,filters.minPlanned,filters.maxPlanned));
  return recipes.map(recipe=>{
    const review=history.get(recipe.id)?.[0];
    const products=recipe.ingredients.map(item=>item.name);
    const title=normalize(recipe.name);
    const searchable=normalize([recipe.category,...products,review?.good,review?.errors,review?.next].join(' '));
    const favorite=state.favorites.includes(recipe.id);
    const score=tokens.reduce((n,token)=>n+(title.includes(token)?8:0)+(searchable.includes(token)?2:0),0)
      +(review?1:0)+(favorite?1:0);
    return {score,row:[recipe.id,recipe.name,recipe.category,recipe.prep+recipe.cook,clip(products.join(', '),150),review?.rating||null,review?.minutes??null,favorite]};
  }).sort((a,b)=>b.score-a.score).slice(0,80).map(item=>item.row);
}

function details(recipe,history) {
  const reviews=history.filter(entry=>entry.recipeId===recipe.id).sort((a,b)=>b.at-a.at).slice(0,4)
    .map(({at,rating,minutes,good,errors,next})=>({at,rating,minutes,good:clip(good,300),errors:clip(errors,300),next:clip(next,300)}));
  return {id:recipe.id,name:recipe.name,servings:recipe.servings,prep:recipe.prep,cook:recipe.cook,
    ingredients:recipe.ingredients.map(({name,quantity,unit})=>[name,quantity,unit]),
    steps:[],stepCount:recipe.steps.length,reviews};
}

// Allocate the remaining request space to whole steps. Explicitly selected steps go first.
function includeSteps(payload,recipes,preferred,question) {
  const tokens=words(question).map(word=>word.slice(0,5));
  const candidates=recipes.flatMap((recipe,index)=>recipe.steps.map((step,i)=>{
    const text=normalize([step.title,step.instruction].join(' '));
    const priority=(preferred.includes(i+1)?10000:0)+tokens.filter(word=>text.includes(word)).length;
    const {title,instruction,temperature,ready,parallel,timers}=step;
    return {index,priority,step:{number:i+1,title,instruction,temperature,ready,parallel,timers}};
  })).sort((a,b)=>b.priority-a.priority || a.step.number-b.step.number);
  let remaining=64000-JSON.stringify(payload).length;
  for (const item of candidates) {
    const size=JSON.stringify(item.step).length+1;
    if (size>remaining) continue;
    payload.recipes[item.index].steps.push(item.step);
    remaining-=size;
  }
  for (const item of payload.recipes) item.steps.sort((a,b)=>a.number-b.number);
}

export function kitchenAssistant({showDialog,dialog,recipes,state,schema,validate,save,openRecipe}) {
  const sessions=new Map();
  let scope='', messages=[];
  sessions.set(scope,messages);
  let busy=false, error='', input='';
  const visible=()=>dialog.open && dialog.querySelector('#assistant-form');
  const recipeButton=recipe=>button(recipe.name,'assistant-recipe',{id:recipe.id,kind:'inline-action',symbol:'arrow'});
  function draw() {
    const byId=new Map(recipes().map(recipe=>[recipe.id,recipe]));
    const conversation=messages.map((msg,index)=>{
      const draft=msg.draft;
      const preview=draft?'<details open><summary>'+h(draft.name)+'</summary><p>'+h(draft.description)+'</p><p>'+
        h(draft.category)+' · '+(draft.prep+draft.cook)+' мин · Порций: '+draft.servings+'</p><ul>'+
        draft.ingredients.map(item=>'<li>'+h([item.name,item.quantity,item.unit].join(' '))+'</li>').join('')+
        '</ul><ol>'+draft.steps.map(step=>'<li>'+h(step.instruction)+'</li>').join('')+'</ol></details>'+
        (msg.saved?recipeButton(draft):button('Добавить в мои рецепты','assistant-save',{id:String(index),kind:'primary',disabled:busy})):'';
      return '<article class="assistant-message '+msg.role+'"><strong>'+(msg.role==='user'?'Вы':'Помощник')+'</strong><p>'+h(msg.text)+'</p>'+
        (msg.ids||[]).map(id=>byId.get(id)).filter(Boolean).map(recipeButton).join('')+preview+'</article>';
    }).join('');
    showDialog('Помощник на кухне',(scope?'<p class="muted">Рецепт · '+h(byId.get(scope)?.name??scope)+'</p>':'')+'<section class="assistant-log" aria-live="polite">'+conversation+'</section>'+
      (!messages.length?'<p>Спросите о блюде из каталога, о прошлой готовке или попросите составить новый рецепт.</p>':'')+
      '<form id="assistant-form" class="form-stack"><label>Ваш вопрос<textarea name="question" required maxlength="1500" rows="2" '+(busy?'disabled':'')+'>'+h(input)+'</textarea></label>'+
      '<small class="muted">GigaChat получит вопрос и подходящие данные из рецептов и дневника.</small>'+
      (error?'<p role="alert">'+h(error)+'</p>':'')+'<button class="primary" '+(busy?'disabled':'')+'>'+(busy?'Помощник отвечает…':'Отправить')+'</button></form>');
    const log=dialog.querySelector('.assistant-log');
    log.scrollTop=log.scrollHeight;
  }
  async function ask(form) {
    if (busy) return;
    const question=form.elements.question.value.trim();
    if (!question) return;
    const thread=messages.slice(-6).map(({role,text,draft,ids})=>({role,text:clip(text,900),dish:draft?.name,ids}));
    messages.push({role:'user',text:question});
    busy=true; input=''; error=''; draw();
    try {
      const plugin=nativePlugin('GigaChat');
      const request=async(mode,payload)=>parseJsonText((await plugin.kitchenChat({mode,payload})).content);
      const all=recipes(), current=state();
      const pinned=scope?all.find(r=>r.id===scope):null;
      if (scope && !pinned) throw Error('Блюдо больше не доступно в каталоге.');
      const filters=pinned?{}:await request('filters',{question,thread});
      if (!filters || typeof filters!=='object' || Array.isArray(filters)) throw Error('Не удалось понять условия поиска. Уточните вопрос.');
      for (const key of ['minRating','maxRating','minActual','maxActual','minPlanned','maxPlanned']) {
        if (filters[key]!=null && (!Number.isFinite(filters[key]) || filters[key]<0)) throw Error('Не удалось разобрать оценку или время. Уточните вопрос.');
      }
      const history=qualifyingHistory(current,filters);
      const catalog=shortlist(pinned?[pinned]:all,current,[question,filters.keywords].join(' '),filters,history);
      const selected=await request('select',{question,thread,filters,columns:['id','название','категория','минуты по рецепту','продукты','оценка попытки','фактические минуты той же попытки','избранное'],catalog,
        stepTitles:pinned?.steps.map((s,i)=>[i+1,s.title])});
      const candidates=new Set(catalog.map(row=>row[0]));
      const ids=new Set(pinned?[pinned.id]:(Array.isArray(selected?.ids)?selected.ids:[]).filter(id=>candidates.has(id)).slice(0,4));
      const chosen=all.filter(recipe=>ids.has(recipe.id));
      const items=chosen.map(recipe=>details(recipe,history.get(recipe.id)??[]));
      if (selected?.create===true) {
        const previous=messages.slice(0,-1).findLast(msg=>msg.draft)?.draft;
        const payload={question,thread,similar:items.map(item=>item.name),categories:[...new Set(all.map(recipe=>recipe.category))],schema:schema(),
          recipes:previous?[details(previous,[])]:[]};
        if (previous) includeSteps(payload,[previous],[],question);
        if (pinned && !previous) {
          payload.recipes=items;
          includeSteps(payload,chosen,Array.isArray(selected.stepNumbers)?selected.stepNumbers:[],question);
        }
        const value=await request('draft',payload);
        if (!value?.id || value.image) throw Error('Помощник вернул неподходящий черновик. Повторите запрос.');
        const draft=validate(value);
        const existing=all.find(r=>r.id===draft.id || normalize(r.name.trim())===normalize(draft.name.trim()));
        messages.push(existing?{role:'assistant',text:'Такое блюдо уже есть в каталоге.',ids:[existing.id]}:
          {role:'assistant',text:'Проверьте рецепт перед добавлением.',draft});
      } else {
        const payload={question,thread,filters,recipes:items};
        includeSteps(payload,chosen,Array.isArray(selected?.stepNumbers)?selected.stepNumbers:[],question);
        const answer=await request('answer',payload);
        if (typeof answer?.text!=='string' || !answer.text.trim()) throw Error('Помощник вернул пустой ответ.');
        messages.push({role:'assistant',text:answer.text,ids:[...new Set(Array.isArray(answer.ids)?answer.ids:[])].filter(id=>ids.has(id))});
      }
    } catch (err) { messages.pop(); input=question; error=String(err.message||err); }
    finally { busy=false; if (visible()) draw(); }
  }
  async function action(name,id) {
    if (name==='assistant-open') {
      const next=id||'';
      if (scope!==next) {
        if (busy) throw Error('Дождитесь ответа на текущий вопрос.');
        scope=next;input='';error='';
        if (!sessions.has(scope)) sessions.set(scope,[]);
        messages=sessions.get(scope);
      }
      draw();return;
    }
    if (name==='assistant-recipe') {openRecipe(id);return;}
    const msg=messages[Number(id)];
    if (name!=='assistant-save' || busy || !msg?.draft || msg.saved) return;
    busy=true;error='';draw();
    try {await save(msg.draft);msg.saved=true;}
    catch (err) {error=String(err.message||err);}
    finally {busy=false;if (visible()) draw();}
  }
  return {action,ask};
}
