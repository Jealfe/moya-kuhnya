import { readdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function generateCatalog(root = '.') {
  const recipes = [];
  const ids = new Map();
  async function scan(folder) {
    for (const entry of await readdir(root + '/' + folder, { withFileTypes: true })) {
      const source = folder + '/' + entry.name;
      if (entry.isDirectory()) { await scan(source); continue; }
      if (!entry.name.endsWith('.json') || /^(index|manifest|.*schema)\.json$/.test(entry.name)) continue;
      let data;
      try { data = JSON.parse((await readFile(root + '/' + source, 'utf8')).replace(/^\uFEFF/, '')); }
      catch (error) { throw new Error(source + ': ' + error.message); }
      const items = Array.isArray(data) ? data : Array.isArray(data.recipes) ? data.recipes : data.id ? [data] : [];
      if (!items.length) throw new Error(source + ': неизвестная структура файла рецептов');
      for (const item of items) {
        if (!item.id || !item.name || !item.category || !Array.isArray(item.ingredients)) throw new Error(source + ': отсутствуют обязательные поля рецепта');
        if (ids.has(item.id)) throw new Error(source + ': повтор ID ' + item.id + ' (также ' + ids.get(item.id) + ')');
        ids.set(item.id, source);
        const ingredients = [...new Set(item.ingredients.map(x => typeof x === 'string' ? x : x.name))];
        if (ingredients.some(x => typeof x !== 'string' || !x.trim())) throw new Error(source + ': неверное название ингредиента в ' + item.id);
        recipes.push({ id: item.id, name: item.name, category: item.category, ingredients, source });
      }
    }
  }
  await scan('public/data/recipes');
  await scan('recipes-inbox');
  recipes.sort((a,b) => a.category.localeCompare(b.category,'ru') || a.name.localeCompare(b.name,'ru') || a.id.localeCompare(b.id));
  const normalize = value => value.toLowerCase().replaceAll('ё','е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const warnings = [];
  for (let i=0; i<recipes.length; i++) for (let j=i+1; j<recipes.length; j++) {
    const a=recipes[i], b=recipes[j];
    const left=new Set(a.ingredients.map(normalize)), right=new Set(b.ingredients.map(normalize));
    const common=[...left].filter(x=>right.has(x)).length;
    if (normalize(a.name)===normalize(b.name) || (Math.min(left.size,right.size)>=3 && common / new Set([...left,...right]).size >= 0.8)) warnings.push(a.id+' / '+b.id+' ('+a.source+' / '+b.source+')');
  }
  const categories = {};
  for (const recipe of recipes) categories[recipe.category]=(categories[recipe.category] || 0)+1;
  const catalog={total:recipes.length,categories,recipes};
  await writeFile(root+'/recipes-catalog.json',JSON.stringify(catalog)+'\n','utf8');
  console.log(JSON.stringify({total:catalog.total,categories,bytes:Buffer.byteLength(JSON.stringify(catalog)+'\n'),potentialDuplicates:warnings},null,2));
  return catalog;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  generateCatalog(process.argv[2] || '.').catch(error=>{ console.error(error.message); process.exitCode=1; });
}
