import test from 'node:test';
import assert from 'node:assert/strict';
import { kitchenAssistant } from '../public/kitchen-assistant.js';

test('чат передаёт выбранные отзывы без фото, открывает блюдо и сохраняет черновик один раз после подтверждения', async t=>{
  const recipe={id:'soup',name:'Суп',category:'Супы',ingredients:[{name:'Морковь'}],steps:[{instruction:'Варить'}],image:'private-photo',cook:10,prep:2};
  const draft={...recipe,id:'new-soup',name:'Новый суп',image:''};
  const history=[{recipeId:'soup',good:'Понравилось',image:'private-photo',recipeSnapshot:recipe}];
  let create=false,opened='',screen='',saves=0,fail=false;
  const plugin={async kitchenChat({mode,payload}) {
    assert.ok(!JSON.stringify(payload).includes('private-photo'));
    if (fail) throw Error('Нет связи');
    if (mode==='select') return {content:JSON.stringify({ids:['soup'],create})};
    if (mode==='draft') return {content:JSON.stringify(draft)};
    assert.equal(payload.recipes[0].reviews[0].good,'Понравилось');
    return {content:JSON.stringify({text:'Попробуйте суп',ids:['soup','unknown']})};
  }};

  globalThis.Capacitor={getPlatform:()=>'android',Plugins:{GigaChat:plugin}};
  t.after(()=>{delete globalThis.Capacitor;});
  const assistant=kitchenAssistant({dialog:{open:true,querySelector:()=>({})},showDialog:(_,html)=>{screen=html;},
    recipes:()=>[recipe],state:()=>({favorites:[],history}),schema:()=>({}),validate:value=>value,
    openRecipe:id=>{opened=id;},save:async value=>{assert.equal(value.id,draft.id);saves++;}});
  const ask=value=>assistant.ask({elements:{question:{value}}});
  await ask('Что понравилось?');
  assert.match(screen,/data-id="soup"/);
  assert.doesNotMatch(screen,/unknown/);
  await assistant.action('assistant-recipe','soup');
  assert.equal(opened,'soup');
  create=true;
  await ask('Создай новый суп');
  assert.match(screen,/Добавить в мои рецепты/);
  assert.equal(saves,0);
  await assistant.action('assistant-save','3');
  await assistant.action('assistant-save','3');
  assert.equal(saves,1);
  fail=true;
  await ask('Уточни шаг');
  assert.match(screen,/Нет связи/);
  assert.match(screen,/Уточни шаг<\/textarea>/);
});
