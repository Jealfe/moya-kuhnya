import { parseJsonText, parseRecipes } from './core.js';

const repository = 'Jealfe/moya-kuhnya';
const folder = 'recipes-inbox';
const branch = 'main';
const listing = 'https://api.github.com/repos/'+repository+'/contents/'+folder+'?ref='+branch;
const raw = 'https://raw.githubusercontent.com/'+repository+'/'+branch+'/'+folder+'/';
const maxBytes = 10*1024*1024;

async function gitBlobHash(bytes) {
  const header = new TextEncoder().encode('blob '+bytes.length+'\0');
  const blob = new Uint8Array(header.length+bytes.length);
  blob.set(header);
  blob.set(bytes,header.length);
  const digest = await crypto.subtle.digest('SHA-1',blob);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function statusError(response,description) {
  if (response.status === 403 || response.status === 429) {
    return Error('GitHub временно ограничил количество проверок. Попробуйте позже.');
  }
  return Error(description+' (HTTP '+response.status+').');
}

async function fetchBytes(url,cache,fetchFile) {
  let response;
  try {
    response = await fetchFile(url,{cache,signal:AbortSignal.timeout(15000)});
  } catch {
    throw Error('Файл не загрузился. Проверьте подключение к интернету.');
  }
  if (!response.ok) throw statusError(response,'Файл не загрузился');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length>maxBytes) throw Error('Файл больше 10 МБ.');
  return bytes;
}

async function readRecipeFile(entry,recipeSchema,bundleSchema,fetchFile) {
  if (!Number.isInteger(entry.size) || entry.size<0 || entry.size>maxBytes) throw Error('Файл больше 10 МБ или его размер неизвестен.');
  if (!/^[a-f0-9]{40}$/.test(entry.sha)) throw Error('GitHub не сообщил версию файла.');
  const url = raw+encodeURIComponent(entry.name)+'?v='+entry.sha;
  let bytes = await fetchBytes(url,'force-cache',fetchFile);
  if (await gitBlobHash(bytes)!==entry.sha) {
    bytes = await fetchBytes(url,'reload',fetchFile);
    if (await gitBlobHash(bytes)!==entry.sha) throw Error('Файл изменился во время проверки. Попробуйте ещё раз.');
  }
  return parseRecipes(parseJsonText(new TextDecoder().decode(bytes)),recipeSchema,bundleSchema);
}

export async function readRecipeInbox(recipeSchema,bundleSchema,fetchFile=globalThis.fetch) {
  let response;
  try {
    response = await fetchFile(listing,{cache:'no-store',signal:AbortSignal.timeout(15000)});
  } catch {
    throw Error('Не удалось связаться с GitHub. Проверьте подключение к интернету и повторите проверку.');
  }
  if (!response.ok) throw statusError(response,'Папка рецептов GitHub недоступна');
  const entries = await response.json();
  if (!Array.isArray(entries)) throw Error('GitHub вернул список файлов в неизвестном формате.');
  const files = entries.filter(entry=>entry?.type==='file' && typeof entry.name==='string' &&
    /\.json$/i.test(entry.name) && !/[\\/]/.test(entry.name));
  const recipes = [];
  const issues = [];
  for (let i=0;i<files.length;i+=4) {
    const group=files.slice(i,i+4);
    const result=await Promise.allSettled(group.map(file=>readRecipeFile(file,recipeSchema,bundleSchema,fetchFile)));
    result.forEach((item,index)=>{
      if (item.status==='fulfilled') recipes.push(...item.value);
      else issues.push({name:group[index].name,message:String(item.reason?.message ?? item.reason).split('\n')[0]});
    });
  }
  return {recipes,issues};
}

function comparable(value) {
  if (Array.isArray(value)) return '['+value.map(comparable).join(',')+']';
  if (value && typeof value==='object') return '{'+Object.keys(value).sort()
    .map(key=>JSON.stringify(key)+':'+comparable(value[key])).join(',')+'}';
  return JSON.stringify(value);
}


async function fingerprint(recipe) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(comparable(recipe)));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

// Hash the actual recipe, not the containing JSON file; unrelated changes in a bundle
// or changes in JSON key order must never trigger a conflict.
export async function prepareInboxRecipes(state,recipes) {
  const incoming=new Map(recipes.map(recipe=>[recipe.id,recipe]));
  const local=new Map(state.recipes.map(recipe=>[recipe.id,recipe]));
  const prepared=[];
  for (const [id,recipe] of incoming) {
    const old=local.get(id);
    prepared.push({recipe,remote:await fingerprint(recipe),snapshot:old,
      local:old?await fingerprint(old):null});
  }
  return prepared;
}

function putRecipe(state,recipe) {
  state.recipes=state.recipes.filter(item=>item.id!==recipe.id);
  state.recipes.push(recipe);
}

function setBaseline(state,id,fingerprint) {
  state.recipeSync=(state.recipeSync??[]).filter(item=>item.id!==id);
  state.recipeSync.push({id,fingerprint});
}

function sameRecipe(a,b) {
  return a===b || !!a && !!b && comparable(a)===comparable(b);
}

export function addInboxRecipes(state,builtins,prepared) {
  const builtinById=new Map(builtins.map(recipe=>[recipe.id,recipe]));
  const localById=new Map(state.recipes.map(recipe=>[recipe.id,recipe]));
  const baseline=new Map((state.recipeSync??[]).map(item=>[item.id,item.fingerprint]));
  const result={added:0,updated:0,unchanged:0,protected:0,overLimit:0,conflicts:[]};
  for (const {recipe,remote,snapshot,local:localHash} of prepared) {
    const id=recipe.id, local=localById.get(id), current=local??builtinById.get(id), base=baseline.get(id);
    if (sameRecipe(current,recipe)) {
      setBaseline(state,id,remote);
      result.unchanged++;
      continue;
    }
    // A local card without a known baseline may be a personal edit from a prior app
    // version. Register the remote version but preserve that card on the first sync.
    if (local && !base) {
      setBaseline(state,id,remote);
      result.protected++;
      continue;
    }
    const locallyChanged=!!local && (!sameRecipe(local,snapshot) || localHash!==base);
    if (locallyChanged) {
      if (base===remote) result.protected++;
      else result.conflicts.push({id,local,recipe,base,remote});
      continue;
    }
    if (!local && state.recipes.length>=1000) {result.overLimit++;continue;}
    putRecipe(state,recipe);
    setBaseline(state,id,remote);
    if (current) result.updated++; else result.added++;
  }
  return result;
}

// The original ID remains the personal card when keeping both, so diary,
// favourites, planning and notes still point to it. The new copy gets its own ID.
export function resolveInboxConflicts(state,builtins,conflicts,choices,makeId) {
  const used=new Set([...builtins,...state.recipes].map(recipe=>recipe.id));
  let updated=0,kept=0,copied=0;
  for (const conflict of conflicts) {
    const {id,local,recipe,base,remote}=conflict;
    const current=state.recipes.find(item=>item.id===id);
    const baseline=state.recipeSync?.find(item=>item.id===id)?.fingerprint;
    if (baseline!==base || !sameRecipe(current,local)) throw Error('Рецепт изменился после проверки. Проверьте GitHub ещё раз.');
    const choice=choices.get(id);
    if (choice==='replace') {putRecipe(state,recipe);updated++;}
    else if (choice==='copy') {
      if (state.recipes.length>=1000) throw Error('Нет места для копии рецепта. Выберите другое действие.');
      let copyId;
      do {copyId=makeId();} while (used.has(copyId));
      used.add(copyId);
      state.recipes.push({...recipe,id:copyId,name:recipe.name.slice(0,111)+' (GitHub)'});
      copied++;
    } else if (choice==='keep') kept++;
    else throw Error('Выберите действие для каждого рецепта.');
    setBaseline(state,id,remote);
  }
  return {updated,kept,copied};
}
