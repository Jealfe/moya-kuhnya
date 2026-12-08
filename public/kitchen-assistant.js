import { parseJsonText } from './core.js';
import { nativePlugin } from './native.js';
import { button, h } from './ui.js';

const normalize = text => String(text).toLowerCase().replaceAll('ё','е');
const words = text => normalize(text).match(/[а-яa-z0-9]{3,}/g) || [];
const clip = (text, size) => String(text ?? '').slice(0,size);

export function shortlist(recipes,state,query) {
  const tokens = [...new Set(words(query).map(word=>word.slice(0,5)))];
  const latest = new Map();
  for (const entry of state.history) {
    if (!latest.has(entry.recipeId) || entry.at > latest.get(entry.recipeId).at) latest.set(entry.recipeId,entry);
  }
  return recipes.map(recipe=>{
    const review=latest.get(recipe.id);
    const products=recipe.ingredients.map(item=>item.name);
    const title=normalize(recipe.name);
    const searchable=normalize([recipe.category,...products,review?.good,review?.errors,review?.next].join(' '));
    const favorite=state.favorites.includes(recipe.id);
    const score=tokens.reduce((n,token)=>n+(title.includes(token)?8:0)+(searchable.includes(token)?2:0),0)
      +(review?1:0)+(favorite?1:0);
    return {score,row:[recipe.id,recipe.name,recipe.category,recipe.prep+recipe.cook,clip(products.join(', '),150),review?.rating??null,favorite]};
  }).sort((a,b)=>b.score-a.score).slice(0,80).map(item=>item.row);
}

function details(recipe,history) {
  const reviews=history.filter(entry=>entry.recipeId===recipe.id).sort((a,b)=>b.at-a.at).slice(0,4)
    .map(({at,rating,minutes,good,errors,next})=>({at,rating,minutes,good:clip(good,300),errors:clip(errors,300),next:clip(next,300)}));
  return {id:recipe.id,name:recipe.name,servings:recipe.servings,prep:recipe.prep,cook:recipe.cook,
    ingredients:recipe.ingredients.slice(0,40).map(({name,quantity,unit})=>[clip(name,90),quantity,unit]),
    steps:recipe.steps.slice(0,16).map(step=>clip(step.instruction,300)),reviews};
}

export function kitchenAssistant({showDialog,dialog,recipes,state,schema,validate,save,openRecipe}) {
  const messages=[];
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
    showDialog('Помощник на кухне','<section class="assistant-log" aria-live="polite">'+conversation+'</section>'+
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
      const catalog=shortlist(all,current,question+' '+thread.map(m=>[m.text,m.dish,m.ids].join(' ')).join(' '));
      const selected=await request('select',{question,thread,columns:['id','название','категория','минуты','продукты','оценка','избранное'],catalog});
      const ids=new Set(Array.isArray(selected?.ids)?selected.ids.slice(0,4):[]);
      const items=all.filter(recipe=>ids.has(recipe.id)).map(recipe=>details(recipe,current.history));
      if (selected?.create===true) {
        const previous=messages.slice(0,-1).findLast(msg=>msg.draft)?.draft;
        const value=await request('draft',{question,thread,similar:items.map(item=>item.name),previous:previous?details(previous,[]):undefined,
          categories:[...new Set(all.map(recipe=>recipe.category))],schema:schema()});
        if (!value?.id || value.image) throw Error('Помощник вернул неподходящий черновик. Повторите запрос.');
        const draft=validate(value);
        const existing=all.find(r=>r.id===draft.id || normalize(r.name.trim())===normalize(draft.name.trim()));
        messages.push(existing?{role:'assistant',text:'Такое блюдо уже есть в каталоге.',ids:[existing.id]}:
          {role:'assistant',text:'Проверьте рецепт перед добавлением.',draft});
      } else {
        const answer=await request('answer',{question,thread,recipes:items});
        if (typeof answer?.text!=='string' || !answer.text.trim()) throw Error('Помощник вернул пустой ответ.');
        messages.push({role:'assistant',text:answer.text,ids:[...new Set(Array.isArray(answer.ids)?answer.ids:[])].filter(id=>ids.has(id))});
      }
    } catch (err) { messages.pop(); input=question; error=String(err.message||err); }
    finally { busy=false; if (visible()) draw(); }
  }
  async function action(name,id) {
    if (name==='assistant-open') {draw();return;}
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
