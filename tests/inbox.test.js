import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initialState, parseJsonText, parseBackup } from '../public/core.js';
import { addInboxRecipes, prepareInboxRecipes, readRecipeInbox, resolveInboxConflicts } from '../public/inbox.js';

const read = path => JSON.parse(readFileSync(new URL('../public/data/'+path,import.meta.url),'utf8'));
const recipeSchema=read('recipe.schema.json');
const {bundle,backup,legacyBackup}=read('exchange.schema.json').$defs;
const builtin=read('recipes/pilaf.json');
const fresh={...builtin,id:'test-new-recipe',name:'Новый рецепт'};

function entry(name,text) {
  const bytes = Buffer.from(text);
  const sha = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  return {name,type:'file',size:bytes.length,sha};
}

test('GitHub импортирует JSON и набор, пропускает посторонние файлы и сообщает об ошибках',async ()=>{
  const texts={
    'a.json':JSON.stringify(fresh),
    'b.json':JSON.stringify({format:'moya-kuhnya-recipes',version:1,recipes:[builtin,{...fresh,id:'second-recipe'}]}),
    'invalid.json':'{"version":1}',
    'README.md':'Описание папки',
    'folder.json':'Каталог'
  };
  const listed=Object.entries(texts).map(([name,text])=>entry(name,text));
  listed.at(-1).type='dir';
  const fetched=[];
  const fetchMock=async (url,options)=>{
    if (url.startsWith('https://api.github.com/')) {
      assert.equal(options.cache,'no-store');
      return Response.json(listed);
    }
    const name=decodeURIComponent(new URL(url).pathname.split('/').at(-1));
    fetched.push(name);
    return new Response(texts[name]);
  };
  const result=await readRecipeInbox(recipeSchema,bundle,fetchMock);
  assert.deepEqual(result.recipes.map(recipe=>recipe.id),[fresh.id,builtin.id,'second-recipe']);
  assert.deepEqual(fetched,['a.json','b.json','invalid.json']);
  assert.deepEqual(result.issues.map(issue=>issue.name),['invalid.json']);
  assert.match(result.issues[0].message,/id.*обязательное/);
});

test('неподходящая версия файла не попадает в каталог',async ()=>{
  const listed=entry('race.json',JSON.stringify(fresh));
  const result=await readRecipeInbox(recipeSchema,bundle,async url=>
    url.startsWith('https://api.github.com/') ? Response.json([listed]) : Response.json(builtin));
  assert.deepEqual(result.recipes,[]);
  assert.match(result.issues[0].message,/изменился во время проверки/);
});


async function sync(state,recipes,builtins=[builtin]) {
  return addInboxRecipes(state,builtins,await prepareInboxRecipes(state,recipes));
}
const localEdit={...fresh,name:'Моя версия',steps:fresh.steps.map((step,i)=>i===0?{...step,instruction:'Моя инструкция'}:step)};
const remoteEdit={...fresh,name:'Новая версия GitHub'};
test('Добавление, обновление без правок и неизменная версия работают автоматически',async ()=>{
  const state=initialState();
  let r=await sync(state,[fresh,{...builtin,description:'Новое описание'},fresh]);
  assert.equal(r.added,1); assert.equal(r.updated,1); assert.equal(r.conflicts.length,0);
  assert.equal(state.recipes.length,2);
  r=await sync(state,[remoteEdit]);
  assert.equal(r.updated,1);
  assert.equal(state.recipes.find(recipe=>recipe.id===fresh.id).name,remoteEdit.name);
  r=await sync(state,[remoteEdit]);
  assert.equal(r.unchanged,1);
  assert.equal(state.recipes.length,2);
});
test('Первый запуск сохраняет старые локальные правки; тот же GitHub не вызывает конфликт',async ()=>{
  const state=initialState();
  state.recipes=[localEdit];
  assert.equal((await sync(state,[fresh])).protected,1);
  assert.deepEqual(state.recipes,[localEdit]);
  assert.equal((await sync(state,[fresh])).conflicts.length,0);
  const r=await sync(state,[remoteEdit]);
  assert.equal(r.conflicts.length,1);
  assert.deepEqual(state.recipes,[localEdit]);
});
test('После синхронизации правки защищены, а новая версия требует выбор',async ()=>{
  const state=initialState(); await sync(state,[fresh]);
  state.recipes=[localEdit];
  assert.equal((await sync(state,[fresh])).protected,1);
  const r=await sync(state,[remoteEdit]);
  assert.equal(r.conflicts.length,1);
  const result=resolveInboxConflicts(state,[builtin],r.conflicts,new Map([[fresh.id,'keep']]),()=> 'copy-test');
  assert.equal(result.kept,1);
  assert.deepEqual(state.recipes,[localEdit]);
  assert.equal((await sync(state,[remoteEdit])).conflicts.length,0);
  assert.equal((await sync(state,[{...remoteEdit,name:'Будущая версия'}])).conflicts.length,1);
});
test('Замена по выбору пользователя сохраняет ID, затем обновляется автоматически',async ()=>{
  const state=initialState(); await sync(state,[fresh]); state.recipes=[localEdit];
  state.favorites=[fresh.id];
  const r=await sync(state,[remoteEdit]);
  resolveInboxConflicts(state,[builtin],r.conflicts,new Map([[fresh.id,'replace']]),()=> 'copy-test');
  assert.deepEqual(state.recipes,[remoteEdit]); assert.deepEqual(state.favorites,[fresh.id]);
  assert.equal((await sync(state,[{...remoteEdit,name:'Обновлено'}])).updated,1);
});
test('Сохранить обе версии создаёт отдельный ID, не меняет личный рецепт и не повторяет конфликт',async ()=>{
  const state=initialState(); await sync(state,[fresh]); state.recipes=[localEdit];
  state.planned=[fresh.id]; state.favorites=[fresh.id];
  const r=await sync(state,[remoteEdit]);
  resolveInboxConflicts(state,[builtin],r.conflicts,new Map([[fresh.id,'copy']]),()=> 'copy-test');
  assert.deepEqual(state.recipes[0],localEdit);
  assert.equal(state.recipes[1].id,'copy-test'); assert.match(state.recipes[1].name,/GitHub/);
  assert.deepEqual(state.planned,[fresh.id]); assert.deepEqual(state.favorites,[fresh.id]);
  assert.equal((await sync(state,[remoteEdit])).conflicts.length,0);
  assert.equal(state.recipes.length,2);
});
test('Отложенный конфликт остаётся до следующей проверки; изменения после проверки не перезаписываются',async ()=>{
  const state=initialState(); await sync(state,[fresh]); state.recipes=[localEdit];
  let r=await sync(state,[remoteEdit]); assert.equal(r.conflicts.length,1);
  r=await sync(state,[remoteEdit]); assert.equal(r.conflicts.length,1);
  state.recipes=[{...localEdit,name:'Ещё одна правка'}];
  assert.throws(()=>resolveInboxConflicts(state,[builtin],r.conflicts,new Map([[fresh.id,'replace']]),()=> 'copy-test'),/изменился/);
  assert.equal(state.recipes[0].name,'Ещё одна правка');
});
test('Правка во время загрузки хеша не перезаписывается',async ()=>{
  const state=initialState(); await sync(state,[fresh]);
  const prepared=await prepareInboxRecipes(state,[remoteEdit]);
  state.recipes=[localEdit];
  const r=addInboxRecipes(state,[builtin],prepared);
  assert.equal(r.conflicts.length,1); assert.deepEqual(state.recipes,[localEdit]);
});
test('Изменение порядка ключей не создаёт конфликт',async ()=>{
  const state=initialState(); await sync(state,[fresh]); state.recipes=[localEdit];
  const reordered=Object.fromEntries(Object.entries(fresh).reverse());
  assert.equal((await sync(state,[reordered])).conflicts.length,0);
});
test('вставка JSON принимает обычный ответ и кодовый блок из чата',()=>{
  const fence=String.fromCharCode(96).repeat(3);
  assert.deepEqual(parseJsonText(' '+JSON.stringify(fresh)),fresh);
  assert.deepEqual(parseJsonText(fence+'json\r\n'+JSON.stringify(fresh)+'\r\n'+fence),fresh);
  assert.throws(()=>parseJsonText('ответ без JSON'),/синтаксис/);
});

test('История синхронизации сохраняется в резервной копии и проверяется',async ()=>{
  const state=initialState(); await sync(state,[fresh]); state.recipes=[localEdit];
  const copy={format:'moya-kuhnya-backup',version:2,created:Date.now(),data:state};
  const restored=parseBackup(JSON.parse(JSON.stringify(copy)),backup,legacyBackup);
  assert.deepEqual(restored.recipeSync,state.recipeSync);
  assert.equal((await sync(restored,[fresh])).protected,1);
  assert.equal((await sync(restored,[remoteEdit])).conflicts.length,1);
  copy.data.recipeSync.push({...copy.data.recipeSync[0]});
  assert.throws(()=>parseBackup(copy,backup,legacyBackup),/повторяются ID/);
});
