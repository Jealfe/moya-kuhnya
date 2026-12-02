
import { readdir, readFile } from 'node:fs/promises';
import { parseRecipes, parseJsonText } from '../public/core.js';
import { recipeCatalogTsv } from '../public/recipe-catalog.js';

const json = async path => parseJsonText(await readFile(path,'utf8'));

export async function recipeCatalog() {
  const dir='public/data/recipes/';
  const [ids,schema,exchange,files]=await Promise.all([
    json(dir+'index.json'),json('public/data/recipe.schema.json'),json('public/data/exchange.schema.json'),readdir('recipes-inbox')
  ]);
  const groups=await Promise.all([
    ...ids.map(id=>json(dir+id+'.json')),
    ...files.filter(name=>name.endsWith('.json')).sort().map(name=>json('recipes-inbox/'+name))
  ]);
  const catalog=new Map();
  for (const group of groups) {
    for (const recipe of parseRecipes(group,schema,exchange.$defs.bundle)) {
      if (!catalog.has(recipe.id)) catalog.set(recipe.id,recipe);
    }
  }
  return recipeCatalogTsv(catalog.values());
}
