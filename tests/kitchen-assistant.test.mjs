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
    if (mode==='filters') return {content:'{}'};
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

test('поиск во всём дневнике связывает оценку и время с одной попыткой, карточка передаёт полный нужный шаг', async t=>{
  const step={title:'Запекание',instruction:'Проверяйте корочку. '.repeat(115),temperature:'190 °C',ready:'Сухая шпажка',parallel:'Подготовьте тарелку',timers:[{name:'Запекание',seconds:1800}]};
  const recipes=Array.from({length:100},(_,i)=>({id:'dish-'+i,name:'Блюдо '+i,category:'Выпечка',prep:15,cook:45,ingredients:[],steps:Array.from({length:40},()=>step)}));
  const target=recipes[99];
  const entry=(recipeId,at,minutes,rating)=>({recipeId,at,minutes,rating});
  const history=[entry('dish-1',1,50,5),entry('dish-1',2,25,3),entry(target.id,1,28,5),entry(target.id,2,60,2)];
  let pinned=false,screen='',answers=0;
  globalThis.Capacitor={getPlatform:()=>'android',Plugins:{GigaChat:{async kitchenChat({mode,payload}){
    if(mode==='filters') {assert.equal(pinned,false);return {content:'{"maxActual":30,"minRating":5,"maxRating":5}'};}
    if(mode==='select') {
      assert.deepEqual(payload.catalog.map(row=>row[0]),[target.id]);
      if(!pinned) assert.deepEqual(payload.catalog[0].slice(5,7),[5,28]);
      return {content:JSON.stringify({ids:pinned?['dish-1']:[target.id],stepNumbers:[39]})};
    }
    assert.equal(payload.recipes[0].id,target.id);
    const selected=payload.recipes[0].steps.find(item=>item.number===39);
    assert.deepEqual(selected,{number:39,...step});
    assert.ok(JSON.stringify(payload).length<=64000);
    if (!pinned) assert.deepEqual(payload.recipes[0].reviews.map(r=>r.minutes),[28]);
    answers++;
    return {content:'{"text":"Ответ","ids":[]}'};
  }}}};
  t.after(()=>{delete globalThis.Capacitor;});
  const assistant=kitchenAssistant({dialog:{open:true,querySelector:()=>({})},showDialog:(_,html)=>{screen=html;},recipes:()=>recipes,state:()=>({favorites:[],history})});
  await assistant.ask({elements:{question:{value:'Что я готовил за полчаса и оценил на пять?'}}});
  pinned=true;
  await assistant.action('assistant-open',target.id);
  assert.match(screen,/Рецепт · Блюдо 99/);
  assert.doesNotMatch(screen,/оценил на пять/);
  await assistant.ask({elements:{question:{value:'Как узнать, что готово на шаге 39?'}}});
  assert.equal(answers,2,screen);
});
